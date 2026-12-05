'use strict';
/**
 * Inscrições de avisos (Web Push) e avisos agendados das organizações no DynamoDB (ADR-0020; spec
 * notificacoes, F-NOT-001, F-NOT-004 e F-NOT-005).
 *
 * Itens, na mesma tabela dos envios:
 * - inscrição de um aparelho: PK `USUARIO#<sub>`, SK `PUSH#<hash do endpoint>`
 *   ({endpoint, chaves: {p256dh, auth}, idioma, entradas, envios, organizacao, criadaEm});
 * - aviso agendado: PK `ORG#<org>`, SK `AVISO#<id>`
 *   ({id, titulo, mensagem, papeis, repeticao, proximo, dia, criadoPor, criadoEm});
 * - índice por horário: PK `AGENDA#<horário UTC de 15 em 15 min>`, SK `ORG#<org>#AVISO#<id>`;
 * - limite do "Enviar agora" (F-NOT-007): PK `ORG#<org>`, SK `LIMITE#AGORA` ({envios, versao}).
 */
const {createHash, randomBytes} = require('crypto');
const {DeleteCommand, GetCommand, PutCommand, QueryCommand} = require('@aws-sdk/lib-dynamodb');
const {buildCliente, tabela} = require('./database-adapter');
const {ErroLimite, ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const TIPOS = ['entradas', 'envios', 'organizacao'];
const IDIOMAS = ['pt', 'es', 'en'];

// F-NOT-007: limites contra abuso
const MAX_APARELHOS = 10;
const MAX_AGORA = 5;
const JANELA_AGORA_MS = 24 * 60 * 60 * 1000;

const idDoEndpoint = (endpoint) => createHash('sha256').update(endpoint).digest('hex').substring(0, 32);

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

// Serviços de push dos navegadores (Chrome/Android, Firefox, Edge, Safari).
const SERVICOS_DE_PUSH = [/^fcm\.googleapis\.com$/, /^[a-z0-9.-]+\.push\.services\.mozilla\.com$/,
    /^[a-z0-9.-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];

/**
 * Confere o endpoint: https, de tamanho razoável e de um serviço de push dos navegadores.
 * @param {string} endpoint endereço da inscrição
 * @return {string} o endpoint
 */
function validarEndpoint(endpoint) {
    const texto = String(endpoint ?? '');
    let host = '';
    try {
        const url = new URL(texto);
        host = url.protocol === 'https:' && !url.port && !url.username ? url.hostname : '';
    } catch (e) {
        host = '';
    }
    if (!/^https:\/\/[^\s]+$/.test(texto) || texto.length > 1000 || !SERVICOS_DE_PUSH.some((s) => s.test(host))) {
        throw new ErroRequisicao('Inscrição de avisos inválida');
    }
    return texto;
}

/**
 * Cria ou atualiza a inscrição deste aparelho (F-NOT-001). Com as três opções desligadas, apaga.
 * @param {string} sub sub do Cognito
 * @param {object} dados {inscricao: {endpoint, keys: {p256dh, auth}}, idioma, entradas, envios, organizacao}
 * @return {Promise<object>} {entradas, envios, organizacao, idioma}
 */
async function salvarInscricao(sub, dados) {
    const endpoint = validarEndpoint(dados?.inscricao?.endpoint);
    const {p256dh, auth} = dados.inscricao.keys ?? {};
    if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) {
        throw new ErroRequisicao('Inscrição de avisos inválida');
    }
    const opcoes = Object.fromEntries(TIPOS.map((t) => [t, dados[t] === true]));
    const idioma = IDIOMAS.includes(dados.idioma) ? dados.idioma : 'pt';
    if (!TIPOS.some((t) => opcoes[t])) {
        await apagarInscricao(sub, endpoint);
        return {...opcoes, idioma};
    }
    const cliente = buildCliente();
    const sk = `PUSH#${idDoEndpoint(endpoint)}`;
    const existentes = await doPrefixo(cliente, `USUARIO#${sub}`, 'PUSH#');
    const atual = existentes.find((i) => i.SK === sk);
    if (!atual) {
        // F-NOT-007: no máximo 10 aparelhos; o novo toma o lugar dos mais antigos
        const antigas = existentes.sort((a, b) => String(a.criadaEm).localeCompare(String(b.criadaEm)));
        for (const {PK, SK} of antigas.slice(0, Math.max(0, antigas.length - MAX_APARELHOS + 1))) {
            await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK, SK}}));
        }
    }
    await cliente.send(new PutCommand({
        TableName: tabela(),
        Item: {
            PK: `USUARIO#${sub}`,
            SK: sk,
            endpoint,
            chaves: {p256dh, auth},
            idioma,
            ...opcoes,
            criadaEm: atual?.criadaEm ?? new Date().toISOString(),
        },
    }));
    return {...opcoes, idioma};
}

/**
 * Apaga a inscrição de um aparelho (desligar tudo, sair da conta, inscrição vencida).
 * @param {string} sub sub do Cognito
 * @param {string} endpoint endereço da inscrição
 * @return {Promise<void>}
 */
async function apagarInscricao(sub, endpoint) {
    await buildCliente().send(new DeleteCommand({
        TableName: tabela(), Key: {PK: `USUARIO#${sub}`, SK: `PUSH#${idDoEndpoint(validarEndpoint(endpoint))}`},
    }));
}

/**
 * Inscrições da pessoa (todos os aparelhos).
 * @param {string} sub sub do Cognito
 * @return {Promise<object[]>} [{endpoint, chaves, idioma, entradas, envios, organizacao}]
 */
async function inscricoesDe(sub) {
    const itens = await doPrefixo(buildCliente(), `USUARIO#${sub}`, 'PUSH#');
    return itens.map(({PK, SK, ...resto}) => resto);
}

/**
 * Apaga todas as inscrições da pessoa (exclusão de conta, F-NOT-005).
 * @param {string} sub sub do Cognito
 * @return {Promise<number>} quantas apagou
 */
async function apagarInscricoesDoUsuario(sub) {
    const cliente = buildCliente();
    const itens = await doPrefixo(cliente, `USUARIO#${sub}`, 'PUSH#');
    for (const {PK, SK} of itens) {
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK, SK}}));
    }
    return itens.length;
}

const PAPEIS_AVISO = ['dono', 'gestor', 'agente'];
const REPETICOES = ['nao', 'semanal', 'mensal'];
const MAX_AGENDADOS = 20;
const PASSO_MINUTOS = 15;
const UM_ANO_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Horário de agendamento (de 15 em 15 minutos, UTC), como fica na chave: "2026-12-05T13:15Z".
 * @param {Date} data instante qualquer; vale o intervalo de 15 minutos em que ele cai
 * @return {string} horário
 */
function horario(data) {
    const d = new Date(data);
    d.setUTCSeconds(0, 0);
    d.setUTCMinutes(d.getUTCMinutes() - (d.getUTCMinutes() % PASSO_MINUTOS));
    return `${d.toISOString().substring(0, 16)}Z`;
}

/**
 * Confere um aviso da organização (F-NOT-004).
 * @param {object} dados {titulo, mensagem, papeis, quando (ISO ou vazio = agora), repeticao}
 * @param {Date} [agora] instante atual
 * @return {object} {titulo, mensagem, papeis, quando (Date ou null = agora), repeticao}
 */
function validarAviso(dados, agora = new Date()) {
    const titulo = String(dados?.titulo ?? '').trim();
    const mensagem = String(dados?.mensagem ?? '').trim();
    if (!titulo || titulo.length > 60 || !mensagem || mensagem.length > 200) {
        throw new ErroRequisicao('Título (até 60 caracteres) e mensagem (até 200) são obrigatórios');
    }
    const papeis = dados.papeis;
    if (!Array.isArray(papeis) || !papeis.length || papeis.some((p) => !PAPEIS_AVISO.includes(p))) {
        throw new ErroRequisicao('Escolha pelo menos um papel: dono, gestor ou agente');
    }
    const repeticao = dados.repeticao ?? 'nao';
    if (!REPETICOES.includes(repeticao)) {
        throw new ErroRequisicao('Repetição inválida');
    }
    if (dados.quando === undefined || dados.quando === null || dados.quando === '') {
        if (repeticao !== 'nao') {
            throw new ErroRequisicao('Aviso que repete precisa de data e hora');
        }
        return {titulo, mensagem, papeis: [...new Set(papeis)], quando: null, repeticao};
    }
    const quando = new Date(dados.quando);
    if (Number.isNaN(quando.getTime()) || horario(quando) !== `${quando.toISOString().substring(0, 16)}Z` ||
        quando.getUTCSeconds() || quando.getUTCMilliseconds()) {
        throw new ErroRequisicao('Horário inválido (de 15 em 15 minutos)');
    }
    if (quando <= agora || quando.getTime() - agora.getTime() > UM_ANO_MS) {
        throw new ErroRequisicao('A data tem de estar entre agora e daqui a um ano');
    }
    return {titulo, mensagem, papeis: [...new Set(papeis)], quando, repeticao};
}

/**
 * Próximo envio de um aviso que repete; null se não repete.
 * @param {Date} data envio de agora
 * @param {string} repeticao nao, semanal ou mensal
 * @param {number} dia dia do mês original (o mensal volta a ele quando o mês tem esse dia)
 * @return {Date|null} próximo envio
 */
function proximaData(data, repeticao, dia) {
    if (repeticao === 'semanal') {
        return new Date(data.getTime() + 7 * 24 * 60 * 60 * 1000);
    }
    if (repeticao === 'mensal') {
        const ano = data.getUTCFullYear();
        const mes = data.getUTCMonth() + 1;
        const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
        return new Date(Date.UTC(ano, mes, Math.min(dia, ultimo), data.getUTCHours(), data.getUTCMinutes()));
    }
    return null;
}

const chaveAgenda = (quando, org, id) => ({PK: `AGENDA#${horario(quando)}`, SK: `ORG#${org}#AVISO#${id}`});
const semChaves = ({PK, SK, ...resto}) => resto;

/**
 * Avisos agendados da organização, do próximo ao mais distante.
 * @param {string} org id da organização
 * @return {Promise<object[]>} avisos
 */
async function listarAvisos(org) {
    const itens = await doPrefixo(buildCliente(), `ORG#${org}`, 'AVISO#');
    return itens.map(semChaves).sort((a, b) => a.proximo.localeCompare(b.proximo));
}

/**
 * Agenda um aviso já conferido por `validarAviso` (com data).
 * @param {string} org id da organização
 * @param {object} aviso {titulo, mensagem, papeis, quando, repeticao}
 * @param {object} autor {id, nome}
 * @return {Promise<object>} o aviso gravado
 */
async function agendarAviso(org, aviso, autor) {
    const cliente = buildCliente();
    if ((await doPrefixo(cliente, `ORG#${org}`, 'AVISO#')).length >= MAX_AGENDADOS) {
        throw new ErroRequisicao(`Limite de ${MAX_AGENDADOS} avisos agendados na organização`);
    }
    const id = randomBytes(6).toString('hex');
    const item = {
        id,
        titulo: aviso.titulo,
        mensagem: aviso.mensagem,
        papeis: aviso.papeis,
        repeticao: aviso.repeticao,
        proximo: aviso.quando.toISOString(),
        dia: aviso.quando.getUTCDate(),
        criadoPor: {sub: autor.id, nome: autor.nome},
        criadoEm: new Date().toISOString(),
    };
    await cliente.send(new PutCommand({TableName: tabela(), Item: {PK: `ORG#${org}`, SK: `AVISO#${id}`, ...item}}));
    await cliente.send(new PutCommand({
        TableName: tabela(), Item: {...chaveAgenda(aviso.quando, org, id), org, aviso: id},
    }));
    return item;
}

/**
 * Tira o nome de quem criou os avisos agendados da organização (exclusão da conta, F-CONTA-001);
 * os avisos continuam valendo.
 * @param {string} org id da organização
 * @param {string} sub quem excluiu a conta
 * @return {Promise<number>} avisos alterados
 */
async function anonimizarAutor(org, sub) {
    const cliente = buildCliente();
    const avisos = (await doPrefixo(cliente, `ORG#${org}`, 'AVISO#')).filter((a) => a.criadoPor?.sub === sub);
    for (const aviso of avisos) {
        await cliente.send(new PutCommand({TableName: tabela(), Item: {...aviso, criadoPor: {anonimizado: true}}}));
    }
    return avisos.length;
}

/**
 * Cancela um aviso agendado.
 * @param {string} org id da organização
 * @param {string} id id do aviso
 * @return {Promise<void>}
 */
async function cancelarAviso(org, id) {
    const cliente = buildCliente();
    const chave = {PK: `ORG#${org}`, SK: `AVISO#${id}`};
    const {Item} = await cliente.send(new GetCommand({TableName: tabela(), Key: chave}));
    if (!Item) {
        throw new ErroNaoEncontrado('Aviso não encontrado');
    }
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: chaveAgenda(new Date(Item.proximo), org, id)}));
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `AVISO#${id}`}}));
}

const chaveLimiteAgora = (org) => ({PK: `ORG#${org}`, SK: 'LIMITE#AGORA'});

/**
 * Reserva um "Enviar agora" da organização (F-NOT-007): no máximo 5 em 24 horas, em janela que
 * corre. A gravação é condicionada à versão lida, para dois envios ao mesmo tempo não passarem do
 * limite; se outro gravou antes, lê de novo.
 * @param {string} org id da organização
 * @param {Date} [agora] instante atual
 * @return {Promise<void>}
 * @throws {ErroLimite} com `liberaEm` (ISO), quando o mais antigo dos 5 completa 24 horas
 */
async function reservarEnvioAgora(org, agora = new Date()) {
    const cliente = buildCliente();
    for (let tentativa = 0; tentativa < 3; tentativa++) {
        const {Item} = await cliente.send(new GetCommand({TableName: tabela(), Key: chaveLimiteAgora(org)}));
        const recentes = (Item?.envios ?? [])
            .filter((h) => agora.getTime() - new Date(h).getTime() < JANELA_AGORA_MS)
            .sort();
        if (recentes.length >= MAX_AGORA) {
            const liberaEm = new Date(new Date(recentes[0]).getTime() + JANELA_AGORA_MS).toISOString();
            throw new ErroLimite(`Limite de ${MAX_AGORA} avisos em 24 horas`, {liberaEm});
        }
        const versao = Item?.versao ?? 0;
        try {
            await cliente.send(new PutCommand({
                TableName: tabela(),
                Item: {...chaveLimiteAgora(org), envios: [...recentes, agora.toISOString()], versao: versao + 1},
                ...(Item ?
                    {ConditionExpression: 'versao = :versao', ExpressionAttributeValues: {':versao': versao}} :
                    {ConditionExpression: 'attribute_not_exists(PK)'}),
            }));
            return;
        } catch (erro) {
            if (erro?.name !== 'ConditionalCheckFailedException') {
                throw erro;
            }
        }
    }
    throw new Error('Não foi possível reservar o envio do aviso');
}

/**
 * Apaga os avisos agendados e o limite do "Enviar agora" da organização (exclusão da organização).
 * @param {string} org id da organização
 * @return {Promise<number>} quantos avisos agendados apagou
 */
async function apagarAvisosDaOrganizacao(org) {
    const avisos = await listarAvisos(org);
    for (const aviso of avisos) {
        await cancelarAviso(org, aviso.id);
    }
    await buildCliente().send(new DeleteCommand({TableName: tabela(), Key: chaveLimiteAgora(org)}));
    return avisos.length;
}

/**
 * Avisos marcados para o horário (a Lambda dos agendados, a cada 15 minutos).
 * @param {string} quando horário, como `horario()` devolve
 * @return {Promise<object[]>} [{org, ...aviso}]
 */
async function avisosDoHorario(quando) {
    const cliente = buildCliente();
    const agenda = await doPrefixo(cliente, `AGENDA#${quando}`, 'ORG#');
    const avisos = [];
    for (const {org, aviso} of agenda) {
        const chave = {PK: `ORG#${org}`, SK: `AVISO#${aviso}`};
        const {Item} = await cliente.send(new GetCommand({TableName: tabela(), Key: chave}));
        if (Item) {
            avisos.push({org, ...semChaves(Item)});
        } else {
            const agendaVelha = {PK: `AGENDA#${quando}`, SK: `ORG#${org}#AVISO#${aviso}`};
            await cliente.send(new DeleteCommand({TableName: tabela(), Key: agendaVelha}));
        }
    }
    return avisos;
}

/**
 * Depois de enviado: o que repete vai para o próximo horário; o que não repete sai da lista.
 * @param {object} aviso {org, id, proximo, repeticao, dia, ...}
 * @return {Promise<string|null>} o próximo envio (ISO) ou null
 */
async function avancarAviso(aviso) {
    const {org, id} = aviso;
    const cliente = buildCliente();
    const atual = new Date(aviso.proximo);
    await cliente.send(new DeleteCommand({TableName: tabela(), Key: chaveAgenda(atual, org, id)}));
    const proximo = proximaData(atual, aviso.repeticao, aviso.dia);
    if (!proximo) {
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: `AVISO#${id}`}}));
        return null;
    }
    const item = {...aviso, PK: `ORG#${org}`, SK: `AVISO#${id}`, proximo: proximo.toISOString()};
    delete item.org;
    await cliente.send(new PutCommand({TableName: tabela(), Item: item}));
    await cliente.send(new PutCommand({TableName: tabela(), Item: {...chaveAgenda(proximo, org, id), org, aviso: id}}));
    return proximo.toISOString();
}

module.exports = {
    anonimizarAutor,
    TIPOS,
    MAX_AGENDADOS,
    MAX_APARELHOS,
    MAX_AGORA,
    salvarInscricao,
    apagarInscricao,
    inscricoesDe,
    apagarInscricoesDoUsuario,
    horario,
    validarAviso,
    proximaData,
    listarAvisos,
    agendarAviso,
    cancelarAviso,
    apagarAvisosDaOrganizacao,
    reservarEnvioAgora,
    avisosDoHorario,
    avancarAviso,
};
