'use strict';
/**
 * Envios do LIRAa no DynamoDB (ADR-0014; spec F-API-001 a F-API-003 no liraa-docs).
 *
 * Itens da tabela, pela organização (ADR-0018) e pelo código de território (`BR1302603`, `HN0801`;
 * região `BR13`, `HN08`):
 * - envio: PK `ORG#<org>#MUN#<municipio>`, SK `ENVIO#<periodo_inicio>#<uuid>`;
 *   índice `por-uf` (GSI1PK `ORG#<org>#REG#<regiao>`, GSI1SK `<periodo_inicio>#<municipio>`) e
 *   índice `por-ano` (GSI2PK `ORG#<org>#ANO#<pais>#<ano>`, GSI2SK `<periodo_inicio>#<municipio>`);
 * - resumo atual do ciclo: PK `ORG#<org>#MAPA#<pais>#<ano>`, SK `<municipio>` (o envio mais recente
 *   do município no ano).
 * Organizações, membros e convites: organizacoes-adapter.js.
 *
 * O `_id` de um envio é `<org>.<municipio>.<periodo_inicio>.<uuid>`: dá para chegar às chaves sem
 * consultar.
 */
const {randomUUID} = require('crypto');
const {DynamoDBClient} = require('@aws-sdk/client-dynamodb');
const {
    DynamoDBDocumentClient,
    DeleteCommand,
    GetCommand,
    PutCommand,
    QueryCommand,
    ScanCommand,
    UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const log = require('../registro');

const FIM = '￿';
const LIMITE_MAXIMO = 100;
const ATRIBUTOS_DE_CHAVE = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK'];

const {ErroRequisicao} = require('../erros');
const {territorioDoRegistro} = require('../territorio');

function buildCliente() {
    // DYNAMODB_ENDPOINT só em desenvolvimento local (DynamoDB Local no docker-compose).
    const config = process.env.DYNAMODB_ENDPOINT ? {endpoint: process.env.DYNAMODB_ENDPOINT} : {};
    return DynamoDBDocumentClient.from(new DynamoDBClient(config), {
        marshallOptions: {removeUndefinedValues: true},
    });
}

function tabela() {
    return process.env.TABELA_LEVANTAMENTOS || 'liraa-levantamentos';
}

const dia = (valor) => String(valor ?? '').substring(0, 10);

// Maior período de uma consulta de envios, em anos do calendário (F-API-002)
const MAX_ANOS = 5;

function chavesDoId(id) {
    const formato = /^([a-z0-9]{8})\.([A-Z]{2}[0-9A-Z]*)\.(\d{4}-\d{2}-\d{2})\.([0-9a-f-]{36})$/;
    const partes = formato.exec(String(id ?? ''));
    if (!partes) {
        throw new ErroRequisicao('Id de levantamento inválido');
    }
    const [, org, municipio, periodo, uuid] = partes;
    return {
        org,
        municipio,
        pais: municipio.substring(0, 2),
        periodo,
        ano: periodo.substring(0, 4),
        PK: `ORG#${org}#MUN#${municipio}`,
        SK: `ENVIO#${periodo}#${uuid}`,
    };
}

function semChaves(item) {
    const copia = {...item};
    ATRIBUTOS_DE_CHAVE.forEach((a) => delete copia[a]);
    return copia;
}

// Território gravado no envio pelo validador; envios antigos na fila não têm, e são do Brasil.
const territorioDoEnvio = (envio) => envio.territorio ?? territorioDoRegistro(envio.registro);

function itemDoMapa(envio) {
    const {registro} = envio;
    const territorio = territorioDoEnvio(envio);
    return {
        PK: `ORG#${envio.organizacao}#MAPA#${territorio.pais}#${dia(registro.periodo_inicio).substring(0, 4)}`,
        SK: territorio.municipio,
        _id: envio._id,
        territorio,
        periodo_inicio: dia(registro.periodo_inicio),
        municipio_ibge: registro.municipio_ibge,
        municipio_uf: registro.municipio_uf,
        municipio_nome: registro.municipio_nome,
        resumo: envio.resumo,
    };
}

// Grava o resumo do ciclo só se o envio for o mais recente do município no ano (F-API-001):
// um envio antigo que chegue depois não substitui um mais novo.
async function atualizarMapa(cliente, envio) {
    const item = itemDoMapa(envio);
    try {
        await cliente.send(new PutCommand({
            TableName: tabela(),
            Item: item,
            ConditionExpression: 'attribute_not_exists(PK) OR periodo_inicio <= :periodo',
            ExpressionAttributeValues: {':periodo': item.periodo_inicio},
        }));
    } catch (err) {
        if (err.name !== 'ConditionalCheckFailedException') {
            throw err;
        }
        log.info('mapa.mantido', {municipio: item.SK, periodo: item.periodo_inicio});
    }
}

// Grava um envio validado e o resumo do ciclo do município (F-API-001); devolve o id, ou null se
// o envio já estava gravado.
async function inserirDocumento(documento) {
    const cliente = buildCliente();
    const {registro} = documento;
    const periodo = dia(registro.periodo_inicio);
    const org = documento.organizacao;
    if (!/^[a-z0-9]{8}$/.test(String(org ?? ''))) {
        throw new ErroRequisicao('Envio sem organização');
    }
    const territorio = territorioDoEnvio(documento);
    const {municipio} = territorio;
    // O id vem da validação (idLote): se a fila entregar a mesma mensagem de novo, o envio não se repete.
    const idLote = String(documento.dados_recebimento?.idLote ?? '');
    const uuid = /^[0-9a-f-]{36}$/.test(idLote) ? idLote : randomUUID();
    const envio = {
        ...documento,
        territorio,
        _id: `${org}.${municipio}.${periodo}.${uuid}`,
        PK: `ORG#${org}#MUN#${municipio}`,
        SK: `ENVIO#${periodo}#${uuid}`,
        GSI1PK: `ORG#${org}#REG#${territorio.regiao}`,
        GSI1SK: `${periodo}#${municipio}`,
        GSI2PK: `ORG#${org}#ANO#${territorio.pais}#${periodo.substring(0, 4)}`,
        GSI2SK: `${periodo}#${municipio}`,
    };

    try {
        await cliente.send(new PutCommand({
            TableName: tabela(), Item: envio, ConditionExpression: 'attribute_not_exists(PK)',
        }));
    } catch (err) {
        if (err.name !== 'ConditionalCheckFailedException') {
            throw err;
        }
        log.info('envio.repetido', {id: envio._id});
        return null;
    }
    log.info('envio.gravado', {id: envio._id});
    await atualizarMapa(cliente, envio);
    return envio._id;
}

// As consultas (partições) que cobrem o filtro, na ordem pedida (F-API-002). O filtro traz a
// organização e códigos de território: `municipio`, `regiao` ou `pais` (vale o mais específico).
function consultasDoFiltro(filtro, crescente) {
    if (!/^[a-z0-9]{8}$/.test(String(filtro.org ?? ''))) {
        throw new ErroRequisicao('Informe a organização');
    }
    const org = `ORG#${filtro.org}#`;
    const ano = String(new Date().getFullYear());
    const inicio = dia(filtro.periodo_inicio) || `${ano}-01-01`;
    const fim = dia(filtro.periodo_fim) || `${ano}-12-31`;
    const data = /^\d{4}-\d{2}-\d{2}$/;
    if (!data.test(inicio) || !data.test(fim) || inicio > fim) {
        throw new ErroRequisicao('Período inválido (AAAA-MM-DD, início até o fim)');
    }
    if (Number(fim.substring(0, 4)) - Number(inicio.substring(0, 4)) >= MAX_ANOS) {
        throw new ErroRequisicao(`Período de até ${MAX_ANOS} anos`);
    }

    if (filtro.municipio) {
        return [{
            chave: 'PK', ordem: 'SK', valor: `${org}MUN#${filtro.municipio}`,
            de: `ENVIO#${inicio}`, ate: `ENVIO#${fim}#${FIM}`,
        }];
    }
    if (filtro.regiao) {
        return [{
            indice: 'por-uf', chave: 'GSI1PK', ordem: 'GSI1SK', valor: `${org}REG#${filtro.regiao}`,
            de: inicio, ate: `${fim}#${FIM}`,
        }];
    }
    if (!filtro.pais) {
        throw new ErroRequisicao('Informe pais, regiao ou municipio');
    }
    const anos = [];
    for (let a = Number(inicio.substring(0, 4)); a <= Number(fim.substring(0, 4)); a++) {
        anos.push(a);
    }
    if (!crescente) {
        anos.reverse();
    }
    return anos.map((a) => ({
        indice: 'por-ano', chave: 'GSI2PK', ordem: 'GSI2SK', valor: `${org}ANO#${filtro.pais}#${a}`,
        de: inicio, ate: `${fim}#${FIM}`,
    }));
}

function lerCursor(cursor) {
    if (!cursor) {
        return {p: 0};
    }
    try {
        const valor = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
        if (!Number.isInteger(valor.p) || valor.p < 0 || (valor.k && typeof valor.k !== 'object')) {
            throw new Error('formato');
        }
        return valor;
    } catch (err) {
        throw new ErroRequisicao('Cursor inválido');
    }
}

function escreverCursor(valor) {
    return Buffer.from(JSON.stringify(valor), 'utf8').toString('base64url');
}

function chaveDoItem(item, consulta) {
    const chave = {PK: item.PK, SK: item.SK};
    if (consulta.indice) {
        chave[consulta.chave] = item[consulta.chave];
        chave[consulta.ordem] = item[consulta.ordem];
    }
    return chave;
}

// O cursor tem só as chaves da consulta em que parou, todas texto, e na partição dela.
function cursorDaConsulta(k, consulta) {
    const esperadas = consulta.indice ? ['PK', 'SK', consulta.chave, consulta.ordem] : ['PK', 'SK'];
    const nomes = Object.keys(k);
    return nomes.length === esperadas.length && esperadas.every((n) => typeof k[n] === 'string') &&
        k[consulta.chave] === consulta.valor;
}

// Lista envios com filtro, ordem e cursor (F-API-002). Busca um item além do limite para saber
// se há mais páginas sem devolver uma página vazia no fim.
async function listarLevantamentos(filtro = {}, opcoes = {}) {
    const cliente = buildCliente();
    const limite = Math.min(Math.max(Number(opcoes.limit) || 10, 1), LIMITE_MAXIMO);
    const crescente = !!opcoes.crescente;
    const consultas = consultasDoFiltro(filtro, crescente);
    const inicio = lerCursor(opcoes.cursor);
    if (inicio.p >= consultas.length && consultas.length) {
        throw new ErroRequisicao('Cursor inválido');
    }
    if (inicio.k && !cursorDaConsulta(inicio.k, consultas[inicio.p])) {
        throw new ErroRequisicao('Cursor inválido');
    }

    const achados = [];
    for (let p = inicio.p; p < consultas.length && achados.length <= limite; p++) {
        const consulta = consultas[p];
        let exclusivo = p === inicio.p ? inicio.k : undefined;
        do {
            const resposta = await cliente.send(new QueryCommand({
                TableName: tabela(),
                IndexName: consulta.indice,
                KeyConditionExpression: '#chave = :valor AND #ordem BETWEEN :de AND :ate',
                ExpressionAttributeNames: {'#chave': consulta.chave, '#ordem': consulta.ordem},
                ExpressionAttributeValues: {':valor': consulta.valor, ':de': consulta.de, ':ate': consulta.ate},
                ScanIndexForward: crescente,
                Limit: limite + 1 - achados.length,
                ExclusiveStartKey: exclusivo,
            }));
            (resposta.Items ?? []).forEach((item) => achados.push({item, p}));
            exclusivo = resposta.LastEvaluatedKey;
        } while (exclusivo && achados.length <= limite);
    }

    const pagina = achados.slice(0, limite);
    let cursor = null;
    if (achados.length > limite) {
        const ultimo = pagina[pagina.length - 1];
        cursor = escreverCursor({p: ultimo.p, k: chaveDoItem(ultimo.item, consultas[ultimo.p])});
    }
    log.info('envios.listados', {quantidade: pagina.length});
    return {data: pagina.map(({item}) => semChaves(item)), cursor};
}

// Apaga um envio. Se ele era o resumo do ciclo do município, o resumo passa a ser o do envio
// mais recente que sobrou no ano, ou some (F-API-003).
async function deletarLevantamento(id) {
    const cliente = buildCliente();
    const {org, municipio, pais, ano, PK, SK} = chavesDoId(id);

    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK, SK}}));

    const chaveMapa = {PK: `ORG#${org}#MAPA#${pais}#${ano}`, SK: municipio};
    const {Item: mapa} = await cliente.send(new GetCommand({TableName: tabela(), Key: chaveMapa}));
    if (!mapa || mapa._id !== id) {
        return;
    }
    const {Items: restantes} = await cliente.send(new QueryCommand({
        TableName: tabela(),
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :de AND :ate',
        ExpressionAttributeValues: {':pk': PK, ':de': `ENVIO#${ano}-01-01`, ':ate': `ENVIO#${ano}-12-31#${FIM}`},
        ScanIndexForward: false,
        Limit: 1,
    }));
    if (restantes && restantes.length) {
        await cliente.send(new PutCommand({TableName: tabela(), Item: itemDoMapa(restantes[0])}));
    } else {
        await cliente.send(new DeleteCommand({TableName: tabela(), Key: chaveMapa}));
    }
}

/**
 * Exclusão de conta (spec F-CONTA-001): tira id, nome e e-mail de quem enviou de todos os envios
 * dessa pessoa e mantém os índices do município (dado de saúde pública, não pessoal). Percorre a
 * tabela inteira (Scan): a exclusão é rara e a tabela é pequena; um índice por usuário só valeria a
 * pena com muitos envios.
 * @param {string} idUsuario sub do Cognito de quem pediu a exclusão
 * @return {Promise<number>} quantos envios foram anonimizados
 */
async function anonimizarEnviosDoUsuario(idUsuario) {
    if (!idUsuario) {
        throw new ErroRequisicao('Usuário sem identificador');
    }
    const cliente = buildCliente();
    let anonimizados = 0;
    let inicio;
    do {
        const pagina = await cliente.send(new ScanCommand({
            TableName: tabela(),
            FilterExpression: 'dados_recebimento.usuario.id = :id',
            ExpressionAttributeValues: {':id': idUsuario},
            ProjectionExpression: 'PK, SK',
            ExclusiveStartKey: inicio,
        }));
        for (const {PK, SK} of pagina.Items ?? []) {
            await cliente.send(new UpdateCommand({
                TableName: tabela(),
                Key: {PK, SK},
                UpdateExpression: 'SET dados_recebimento.usuario = :anonimo',
                ExpressionAttributeValues: {':anonimo': {anonimizado: true, anonimizadoEm: new Date().toISOString()}},
            }));
            anonimizados++;
        }
        inicio = pagina.LastEvaluatedKey;
    } while (inicio);
    log.info('envios.anonimizados', {quantidade: anonimizados});
    return anonimizados;
}

module.exports = {
    inserirDocumento,
    listarLevantamentos,
    deletarLevantamento,
    anonimizarEnviosDoUsuario,
    ErroRequisicao,
    chavesDoId,
    itemDoMapa,
    buildCliente,
    tabela,
};
