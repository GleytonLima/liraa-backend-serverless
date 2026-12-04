'use strict';
/**
 * Inscrições de avisos (Web Push) e meses de ciclo das organizações no DynamoDB (ADR-0020; spec
 * notificacoes, F-NOT-001, F-NOT-004 e F-NOT-005).
 *
 * Itens, na mesma tabela dos envios:
 * - inscrição de um aparelho: PK `USUARIO#<sub>`, SK `PUSH#<hash do endpoint>`
 *   ({endpoint, chaves: {p256dh, auth}, idioma, entradas, envios, lembretes, criadaEm});
 * - organizações com ciclo num mês: PK `CICLO#<mês>`, SK `ORG#<org>` (o mês também fica no META da
 *   organização, campo `ciclos`).
 */
const {createHash} = require('crypto');
const {DeleteCommand, GetCommand, PutCommand, QueryCommand} = require('@aws-sdk/lib-dynamodb');
const {buildCliente, tabela} = require('./database-adapter');
const {ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const TIPOS = ['entradas', 'envios', 'lembretes'];
const IDIOMAS = ['pt', 'es', 'en'];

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

/**
 * Confere o endpoint do serviço de push: https e de tamanho razoável.
 * @param {string} endpoint endereço da inscrição
 * @return {string} o endpoint
 */
function validarEndpoint(endpoint) {
    const texto = String(endpoint ?? '');
    if (!/^https:\/\/[^\s]+$/.test(texto) || texto.length > 1000) {
        throw new ErroRequisicao('Inscrição de avisos inválida');
    }
    return texto;
}

/**
 * Cria ou atualiza a inscrição deste aparelho (F-NOT-001). Com as três opções desligadas, apaga.
 * @param {string} sub sub do Cognito
 * @param {object} dados {inscricao: {endpoint, keys: {p256dh, auth}}, idioma, entradas, envios, lembretes}
 * @return {Promise<object>} {entradas, envios, lembretes, idioma}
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
    await buildCliente().send(new PutCommand({
        TableName: tabela(),
        Item: {
            PK: `USUARIO#${sub}`,
            SK: `PUSH#${idDoEndpoint(endpoint)}`,
            endpoint,
            chaves: {p256dh, auth},
            idioma,
            ...opcoes,
            criadaEm: new Date().toISOString(),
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
 * @return {Promise<object[]>} [{endpoint, chaves, idioma, entradas, envios, lembretes}]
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

/**
 * Meses de ciclo válidos: números de 1 a 12, sem repetição, em ordem.
 * @param {any} meses lista recebida
 * @return {number[]} meses
 */
function validarMeses(meses) {
    if (!Array.isArray(meses) || meses.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) {
        throw new ErroRequisicao('Meses de ciclo inválidos (de 1 a 12)');
    }
    return [...new Set(meses)].sort((a, b) => a - b);
}

/**
 * Grava os meses de ciclo da organização (F-NOT-004) no META e nos itens `CICLO#<mês>`.
 * @param {string} org id da organização
 * @param {number[]} meses de 1 a 12
 * @return {Promise<number[]>} os meses gravados
 */
async function definirCiclos(org, meses) {
    const novos = validarMeses(meses);
    const cliente = buildCliente();
    const {Item} = await cliente.send(new GetCommand({TableName: tabela(), Key: {PK: `ORG#${org}`, SK: 'META'}}));
    if (!Item) {
        throw new ErroNaoEncontrado('Organização não encontrada');
    }
    const antigos = Item.ciclos ?? [];
    for (const m of antigos.filter((x) => !novos.includes(x))) {
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `CICLO#${m}`, SK: `ORG#${org}`}}));
    }
    for (const m of novos.filter((x) => !antigos.includes(x))) {
        await cliente.send(new PutCommand({TableName: tabela(), Item: {PK: `CICLO#${m}`, SK: `ORG#${org}`}}));
    }
    await cliente.send(new PutCommand({TableName: tabela(), Item: {...Item, ciclos: novos}}));
    return novos;
}

/**
 * Apaga os itens de ciclo da organização (exclusão da organização).
 * @param {string} org id da organização
 * @param {number[]} meses os meses que ela tinha
 * @return {Promise<void>}
 */
async function apagarCiclos(org, meses = []) {
    const cliente = buildCliente();
    for (const m of meses) {
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK: `CICLO#${m}`, SK: `ORG#${org}`}}));
    }
}

/**
 * Organizações com ciclo no mês.
 * @param {number} mes de 1 a 12
 * @return {Promise<string[]>} ids
 */
async function organizacoesDoCiclo(mes) {
    const itens = await doPrefixo(buildCliente(), `CICLO#${mes}`, 'ORG#');
    return itens.map((i) => i.SK.substring(4));
}

module.exports = {
    TIPOS,
    salvarInscricao,
    apagarInscricao,
    inscricoesDe,
    apagarInscricoesDoUsuario,
    definirCiclos,
    apagarCiclos,
    organizacoesDoCiclo,
};
