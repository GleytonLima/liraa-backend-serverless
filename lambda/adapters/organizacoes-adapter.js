'use strict';
/**
 * Organizações, membros e convites no DynamoDB (ADR-0018; spec organizacoes, F-ORG-001 a F-ORG-006).
 *
 * Itens, na mesma tabela dos envios:
 * - organização: PK `ORG#<org>`, SK `META` ({nome, pais, treinamento, criadaEm, criadaPor});
 * - membro: PK `ORG#<org>`, SK `MEMBRO#<sub>` ({papel, nome, email, entrouEm});
 * - organizações de uma pessoa: PK `USUARIO#<sub>`, SK `ORG#<org>` ({papel});
 * - convite: PK `CONVITE#<código>`, SK `META` ({org, papel, expiraEm}) e, para listar,
 *   PK `ORG#<org>`, SK `CONVITE#<código>`.
 *
 * Os envios da organização ficam em partições que começam com `ORG#<org>#` (database-adapter.js).
 */
const {randomBytes} = require('crypto');
const {
    DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand, TransactWriteCommand,
} = require('@aws-sdk/lib-dynamodb');
const {buildCliente, tabela} = require('./database-adapter');
const {ErroConflito, ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const PAPEIS = ['dono', 'gestor', 'agente'];
const LIMITE_ORGANIZACOES_COMO_DONO = 10;
const VALIDADE_CONVITE_DIAS = 7;
const ID_ORGANIZACAO = /^[a-z0-9]{8}$/;

/**
 * Id curto e aleatório da organização (8 letras minúsculas e números).
 * @return {string} id
 */
function novoIdOrganizacao() {
    const letras = 'abcdefghijklmnopqrstuvwxyz0123456789';
    return [...randomBytes(8)].map((b) => letras[b % letras.length]).join('');
}

/**
 * Confere o formato do id (evita consultas com texto qualquer).
 * @param {string} id id da organização
 * @return {string} o id
 */
function validarIdOrganizacao(id) {
    if (!ID_ORGANIZACAO.test(String(id ?? ''))) {
        throw new ErroRequisicao('Organização inválida');
    }
    return id;
}

/**
 * Confere o papel.
 * @param {string} papel dono, gestor ou agente
 * @return {string} o papel
 */
function validarPapel(papel) {
    if (!PAPEIS.includes(papel)) {
        throw new ErroRequisicao('Papel inválido (dono, gestor ou agente)');
    }
    return papel;
}

/**
 * Nome da organização, sem espaços nas pontas, de 3 a 80 caracteres.
 * @param {string} nome nome digitado
 * @return {string} nome limpo
 */
function validarNome(nome) {
    const limpo = String(nome ?? '').trim().replace(/\s+/g, ' ');
    if (limpo.length < 3 || limpo.length > 80) {
        throw new ErroRequisicao('O nome da organização precisa ter de 3 a 80 caracteres');
    }
    return limpo;
}

async function consultarTudo(cliente, entrada) {
    const itens = [];
    let inicio;
    do {
        const resposta = await cliente.send(new QueryCommand({...entrada, ExclusiveStartKey: inicio}));
        itens.push(...(resposta.Items ?? []));
        inicio = resposta.LastEvaluatedKey;
    } while (inicio);
    return itens;
}

const doPrefixo = (cliente, pk, prefixo) => consultarTudo(cliente, {
    TableName: tabela(),
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefixo)',
    ExpressionAttributeValues: {':pk': pk, ':prefixo': prefixo},
});

const semChaves = ({PK, SK, ...resto}) => resto;

/**
 * A organização, ou null.
 * @param {string} org id
 * @return {Promise<object|null>} {id, nome, pais, treinamento, criadaEm}
 */
async function obterOrganizacao(org) {
    validarIdOrganizacao(org);
    const {Item} = await buildCliente().send(new GetCommand({
        TableName: tabela(), Key: {PK: `ORG#${org}`, SK: 'META'},
    }));
    return Item ? {id: org, ...semChaves(Item)} : null;
}

/**
 * O membro da organização, ou null se a pessoa não é membro.
 * @param {string} org id
 * @param {string} sub sub do Cognito
 * @return {Promise<object|null>} {sub, papel, nome, email, entrouEm}
 */
async function obterMembro(org, sub) {
    validarIdOrganizacao(org);
    const {Item} = await buildCliente().send(new GetCommand({
        TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `MEMBRO#${sub}`},
    }));
    return Item ? {sub, ...semChaves(Item)} : null;
}

const itemDoMembro = (org, usuario, papel, entrouEm) =>
    ({PK: `ORG#${org}`, SK: `MEMBRO#${usuario.id}`, papel, nome: usuario.nome, email: usuario.email, entrouEm});

async function gravarMembro(cliente, org, usuario, papel, entrouEm = new Date().toISOString()) {
    await cliente.send(new PutCommand({TableName: tabela(), Item: itemDoMembro(org, usuario, papel, entrouEm)}));
    await cliente.send(new PutCommand({
        TableName: tabela(), Item: {PK: `USUARIO#${usuario.id}`, SK: `ORG#${org}`, papel},
    }));
}

/**
 * Papéis que cada papel pode convidar (F-ORG-003): o dono, todos; o gestor, gestores e agentes.
 * @param {string} papel papel de quem convida
 * @return {string[]} papéis permitidos no convite
 */
function papeisQuePodeConvidar(papel) {
    if (papel === 'dono') {
        return PAPEIS;
    }
    return papel === 'gestor' ? ['gestor', 'agente'] : [];
}

/**
 * Revoga os convites criados por `sub` que o papel atual dele não permite mais criar
 * (sem papel = saiu da organização: revoga todos).
 * @param {object} cliente DynamoDB
 * @param {string} org id
 * @param {string} sub quem criou
 * @param {string|null} papel papel atual, ou null
 * @return {Promise<number>} convites revogados
 */
async function revogarConvitesDe(cliente, org, sub, papel) {
    const permitidos = papeisQuePodeConvidar(papel);
    const convites = (await doPrefixo(cliente, `ORG#${org}`, 'CONVITE#'))
        .filter((c) => c.criadoPor === sub && !permitidos.includes(c.papel));
    for (const c of convites) {
        const codigo = c.SK.substring(8);
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `CONVITE#${codigo}`, SK: 'META'}}));
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: c.SK}}));
    }
    return convites.length;
}

async function apagarMembro(cliente, org, sub) {
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `MEMBRO#${sub}`}}));
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `USUARIO#${sub}`, SK: `ORG#${org}`}}));
    await revogarConvitesDe(cliente, org, sub, null);
}

/**
 * Organizações de que a pessoa é membro, com o papel dela (F-ORG-002).
 * @param {string} sub sub do Cognito
 * @return {Promise<object[]>} [{id, nome, pais, treinamento, papel}]
 */
async function listarDoUsuario(sub) {
    const cliente = buildCliente();
    const filiacoes = await doPrefixo(cliente, `USUARIO#${sub}`, 'ORG#');
    const organizacoes = [];
    for (const f of filiacoes) {
        const org = f.SK.substring(4);
        const {Item} = await cliente.send(new GetCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: 'META'}}));
        if (Item) {
            organizacoes.push({id: org, ...semChaves(Item), papel: f.papel});
        }
    }
    return organizacoes.sort((a, b) => a.nome.localeCompare(b.nome));
}

/**
 * Cria a organização; quem cria vira dona (F-ORG-001).
 * @param {object} dados {nome, pais, treinamento}
 * @param {object} usuario {id, nome, email}
 * @return {Promise<object>} a organização, com o papel `dono`
 */
async function criarOrganizacao(dados, usuario) {
    const nome = validarNome(dados?.nome);
    const pais = String(dados?.pais ?? 'BR').toUpperCase();
    if (!/^[A-Z]{2}$/.test(pais)) {
        throw new ErroRequisicao('País inválido');
    }
    const comoDono = (await listarDoUsuario(usuario.id)).filter((o) => o.papel === 'dono');
    if (comoDono.length >= LIMITE_ORGANIZACOES_COMO_DONO) {
        throw new ErroConflito(`Cada conta pode ser dona de até ${LIMITE_ORGANIZACOES_COMO_DONO} organizações`);
    }
    const cliente = buildCliente();
    const id = novoIdOrganizacao();
    const meta = {
        nome, pais, treinamento: !!dados?.treinamento, criadaEm: new Date().toISOString(), criadaPor: usuario.id,
    };
    await cliente.send(new PutCommand({
        TableName: tabela(),
        Item: {PK: `ORG#${id}`, SK: 'META', ...meta},
        ConditionExpression: 'attribute_not_exists(PK)',
    }));
    await gravarMembro(cliente, id, usuario, 'dono', meta.criadaEm);
    return {id, ...meta, papel: 'dono'};
}

/**
 * Renomeia (só o nome muda).
 * @param {string} org id
 * @param {string} nome nome novo
 * @return {Promise<object>} a organização
 */
async function renomearOrganizacao(org, nome) {
    const atual = await obterOrganizacao(org);
    if (!atual) {
        throw new ErroNaoEncontrado('Organização não encontrada');
    }
    const {id, ...meta} = {...atual, nome: validarNome(nome)};
    await buildCliente().send(new PutCommand({TableName: tabela(), Item: {PK: `ORG#${id}`, SK: 'META', ...meta}}));
    return {id, ...meta};
}

/**
 * Membros da organização.
 * @param {string} org id
 * @return {Promise<object[]>} [{sub, papel, nome, email, entrouEm}]
 */
async function listarMembros(org) {
    validarIdOrganizacao(org);
    const itens = await doPrefixo(buildCliente(), `ORG#${org}`, 'MEMBRO#');
    return itens.map((i) => ({sub: i.SK.substring(7), ...semChaves(i)}));
}

const MSG_ULTIMO_DONO = 'A organização precisa de pelo menos um dono. Torne outro membro dono antes.';

/**
 * Grava (ou apaga) o vínculo de um dono que deixa de ser dono, numa transação que confere que outro
 * membro continua dono: dois donos saindo ao mesmo tempo não deixam a organização sem dono.
 * @param {object} cliente DynamoDB
 * @param {string} org id
 * @param {string} sub quem deixa de ser dono
 * @param {object|null} item o novo item do membro, ou null para tirar da organização
 */
async function deixarDeSerDono(cliente, org, sub, item) {
    const outros = (await listarMembros(org)).filter((m) => m.papel === 'dono' && m.sub !== sub);
    if (!outros.length) {
        throw new ErroConflito(MSG_ULTIMO_DONO);
    }
    const acao = item ?
        {Put: {TableName: tabela(), Item: item}} :
        {Delete: {TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `MEMBRO#${sub}`}}};
    try {
        await cliente.send(new TransactWriteCommand({TransactItems: [
            {ConditionCheck: {
                TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `MEMBRO#${outros[0].sub}`},
                ConditionExpression: 'papel = :dono', ExpressionAttributeValues: {':dono': 'dono'},
            }},
            acao,
        ]}));
    } catch (err) {
        if (err.name === 'TransactionCanceledException') {
            throw new ErroConflito(MSG_ULTIMO_DONO);
        }
        throw err;
    }
}

/**
 * Muda o papel de um membro; o último dono não pode deixar de ser dono (F-ORG-004).
 * Convites que o papel novo não poderia criar deixam de valer (F-ORG-003).
 * @param {string} org id
 * @param {string} sub membro
 * @param {string} papel papel novo
 * @return {Promise<object>} o membro atualizado
 */
async function definirPapel(org, sub, papel) {
    validarPapel(papel);
    const membro = await obterMembro(org, sub);
    if (!membro) {
        throw new ErroNaoEncontrado('Membro não encontrado');
    }
    const cliente = buildCliente();
    const usuario = {id: sub, nome: membro.nome, email: membro.email};
    if (membro.papel === 'dono' && papel !== 'dono') {
        await deixarDeSerDono(cliente, org, sub, itemDoMembro(org, usuario, papel, membro.entrouEm));
    }
    await gravarMembro(cliente, org, usuario, papel, membro.entrouEm);
    await revogarConvitesDe(cliente, org, sub, papel);
    return {...membro, papel};
}

/**
 * Tira alguém da organização (ou a própria pessoa sai); o último dono não sai.
 * Os convites que a pessoa criou deixam de valer (F-ORG-003).
 * @param {string} org id
 * @param {string} sub membro
 */
async function removerMembro(org, sub) {
    const membro = await obterMembro(org, sub);
    if (!membro) {
        throw new ErroNaoEncontrado('Membro não encontrado');
    }
    const cliente = buildCliente();
    if (membro.papel === 'dono') {
        await deixarDeSerDono(cliente, org, sub, null);
    }
    await apagarMembro(cliente, org, sub);
}

/**
 * Cria um link de convite com papel e validade de 7 dias (F-ORG-003).
 * @param {string} org id
 * @param {string} papel papel de quem entrar
 * @param {string} criadoPor sub de quem criou
 * @return {Promise<object>} {codigo, papel, expiraEm}
 */
async function criarConvite(org, papel, criadoPor) {
    validarIdOrganizacao(org);
    validarPapel(papel);
    const codigo = randomBytes(16).toString('base64url');
    const expiraEm = new Date(Date.now() + VALIDADE_CONVITE_DIAS * 24 * 3600 * 1000).toISOString();
    const cliente = buildCliente();
    await cliente.send(new PutCommand({
        TableName: tabela(), Item: {PK: `CONVITE#${codigo}`, SK: 'META', org, papel, expiraEm, criadoPor},
    }));
    await cliente.send(new PutCommand({
        TableName: tabela(), Item: {PK: `ORG#${org}`, SK: `CONVITE#${codigo}`, papel, expiraEm, criadoPor},
    }));
    return {codigo, papel, expiraEm};
}

/**
 * Convites ainda válidos da organização.
 * @param {string} org id
 * @return {Promise<object[]>} [{codigo, papel, expiraEm}]
 */
async function listarConvites(org) {
    validarIdOrganizacao(org);
    const agora = new Date().toISOString();
    const itens = await doPrefixo(buildCliente(), `ORG#${org}`, 'CONVITE#');
    return itens
        .filter((i) => i.expiraEm > agora)
        .map((i) => ({codigo: i.SK.substring(8), papel: i.papel, expiraEm: i.expiraEm}));
}

/**
 * Revoga um convite da organização.
 * @param {string} org id
 * @param {string} codigo código do convite
 */
async function revogarConvite(org, codigo) {
    validarIdOrganizacao(org);
    const cliente = buildCliente();
    const {Item} = await cliente.send(new GetCommand({
        TableName: tabela(), Key: {PK: `CONVITE#${codigo}`, SK: 'META'},
    }));
    if (!Item || Item.org !== org) {
        throw new ErroNaoEncontrado('Convite não encontrado');
    }
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `CONVITE#${codigo}`, SK: 'META'}}));
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `CONVITE#${codigo}`}}));
}

/**
 * Convite válido, com o nome da organização; vencido, revogado ou de organização apagada: 404.
 * @param {string} codigo código do convite
 * @return {Promise<object>} {codigo, org, nome, papel, expiraEm}
 */
async function obterConvite(codigo) {
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(String(codigo ?? ''))) {
        throw new ErroNaoEncontrado('Convite inválido ou vencido');
    }
    const {Item} = await buildCliente().send(new GetCommand({
        TableName: tabela(), Key: {PK: `CONVITE#${codigo}`, SK: 'META'},
    }));
    const organizacao = Item && Item.expiraEm > new Date().toISOString() ? await obterOrganizacao(Item.org) : null;
    if (!organizacao) {
        throw new ErroNaoEncontrado('Convite inválido ou vencido');
    }
    return {codigo, org: Item.org, nome: organizacao.nome, papel: Item.papel, expiraEm: Item.expiraEm};
}

/**
 * Aceita o convite: vira membro com o papel do convite; quem já é membro fica como está.
 * @param {string} codigo código do convite
 * @param {object} usuario {id, nome, email}
 * @return {Promise<object>} a organização com o papel da pessoa e `entrou` (se virou membro agora)
 */
async function aceitarConvite(codigo, usuario) {
    const convite = await obterConvite(codigo);
    const atual = await obterMembro(convite.org, usuario.id);
    let papel = atual?.papel;
    if (!atual) {
        papel = convite.papel;
        await gravarMembro(buildCliente(), convite.org, usuario, papel);
    }
    return {...(await obterOrganizacao(convite.org)), papel, entrou: !atual};
}

/**
 * Apaga a organização inteira: envios, resumos, membros e convites (F-ORG-005).
 * @param {string} org id
 * @return {Promise<number>} itens apagados
 */
async function apagarOrganizacao(org) {
    validarIdOrganizacao(org);
    const cliente = buildCliente();
    const chaves = [];
    let inicio;
    do {
        const pagina = await cliente.send(new ScanCommand({
            TableName: tabela(),
            FilterExpression: 'PK = :org OR begins_with(PK, :envios)',
            ExpressionAttributeValues: {':org': `ORG#${org}`, ':envios': `ORG#${org}#`},
            ProjectionExpression: 'PK, SK',
            ExclusiveStartKey: inicio,
        }));
        chaves.push(...(pagina.Items ?? []));
        inicio = pagina.LastEvaluatedKey;
    } while (inicio);
    // Membros e o registro da organização saem por último: se a exclusão parar no meio, quem pediu
    // continua dono e pode pedir de novo.
    const ordem = (k) => (k.SK === 'META' ? 2 : k.PK === `ORG#${org}` && k.SK.startsWith('MEMBRO#') ? 1 : 0);
    chaves.sort((a, b) => ordem(a) - ordem(b));
    let apagados = 0;
    for (const {PK, SK} of chaves) {
        if (PK === `ORG#${org}` && SK.startsWith('CONVITE#')) {
            await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: SK, SK: 'META'}}));
        }
        if (PK === `ORG#${org}` && SK.startsWith('MEMBRO#')) {
            await cliente.send(new DeleteCommand({
                TableName: tabela(), Key: {PK: `USUARIO#${SK.substring(7)}`, SK: `ORG#${org}`},
            }));
        }
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK, SK}}));
        apagados++;
    }
    return apagados;
}

/**
 * Organizações em que a pessoa é a única dona (bloqueiam a exclusão da conta, F-ORG-006).
 * @param {string} sub sub do Cognito
 * @return {Promise<object[]>} [{id, nome}]
 */
async function organizacoesComoUnicoDono(sub) {
    const unicas = [];
    for (const o of (await listarDoUsuario(sub)).filter((x) => x.papel === 'dono')) {
        const donos = (await listarMembros(o.id)).filter((m) => m.papel === 'dono');
        if (donos.length === 1) {
            unicas.push({id: o.id, nome: o.nome});
        }
    }
    return unicas;
}

/**
 * Tira a pessoa de todas as organizações (exclusão de conta).
 * @param {string} sub sub do Cognito
 * @return {Promise<number>} de quantas saiu
 */
async function sairDeTodas(sub) {
    const cliente = buildCliente();
    const filiacoes = await doPrefixo(cliente, `USUARIO#${sub}`, 'ORG#');
    for (const f of filiacoes) {
        await apagarMembro(cliente, f.SK.substring(4), sub);
    }
    return filiacoes.length;
}

module.exports = {
    PAPEIS,
    LIMITE_ORGANIZACOES_COMO_DONO,
    validarIdOrganizacao,
    obterOrganizacao,
    obterMembro,
    listarDoUsuario,
    criarOrganizacao,
    renomearOrganizacao,
    listarMembros,
    definirPapel,
    removerMembro,
    criarConvite,
    listarConvites,
    revogarConvite,
    obterConvite,
    aceitarConvite,
    apagarOrganizacao,
    organizacoesComoUnicoDono,
    sairDeTodas,
};
