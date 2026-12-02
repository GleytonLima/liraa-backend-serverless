'use strict';
/**
 * Envios do LIRAa no DynamoDB (ADR-0014; spec F-API-001 a F-API-003 no liraa-docs).
 *
 * Itens da tabela:
 * - envio: PK `MUN#<ibge>`, SK `ENVIO#<periodo_inicio>#<uuid>`;
 *   índice `por-uf` (GSI1PK `UF#<uf>`, GSI1SK `<periodo_inicio>#<ibge>`) e
 *   índice `por-ano` (GSI2PK `ANO#<ano>`, GSI2SK `<periodo_inicio>#<ibge>`);
 * - resumo atual do ciclo: PK `MAPA#<ano>`, SK `<ibge>` (o envio mais recente do município no ano).
 *
 * O `_id` de um envio é `<ibge>.<periodo_inicio>.<uuid>`: dá para chegar às chaves sem consultar.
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

const FIM = '￿';
const LIMITE_MAXIMO = 100;
const ATRIBUTOS_DE_CHAVE = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK'];

/** Erro causado pela requisição (cursor ou id inválido): a API responde 400. */
class ErroRequisicao extends Error {
    constructor(mensagem) {
        super(mensagem);
        this.name = 'ErroRequisicao';
        this.statusCode = 400;
    }
}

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

function chavesDoId(id) {
    const partes = /^(\d+)\.(\d{4}-\d{2}-\d{2})\.([0-9a-f-]{36})$/.exec(String(id ?? ''));
    if (!partes) {
        throw new ErroRequisicao('Id de levantamento inválido');
    }
    const [, ibge, periodo, uuid] = partes;
    return {ibge, periodo, ano: periodo.substring(0, 4), PK: `MUN#${ibge}`, SK: `ENVIO#${periodo}#${uuid}`};
}

function semChaves(item) {
    const copia = {...item};
    ATRIBUTOS_DE_CHAVE.forEach((a) => delete copia[a]);
    return copia;
}

function itemDoMapa(envio) {
    const {registro} = envio;
    return {
        PK: `MAPA#${dia(registro.periodo_inicio).substring(0, 4)}`,
        SK: String(registro.municipio_ibge),
        _id: envio._id,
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
        console.log(`Mapa de ${item.SK} mantém um envio mais recente que ${item.periodo_inicio}`);
    }
}

// Grava um envio validado e o resumo do ciclo do município (F-API-001).
async function inserirDocumento(documento) {
    const cliente = buildCliente();
    const {registro} = documento;
    const periodo = dia(registro.periodo_inicio);
    const ibge = String(registro.municipio_ibge);
    const uuid = randomUUID();
    const envio = {
        ...documento,
        _id: `${ibge}.${periodo}.${uuid}`,
        PK: `MUN#${ibge}`,
        SK: `ENVIO#${periodo}#${uuid}`,
        GSI1PK: `UF#${registro.municipio_uf}`,
        GSI1SK: `${periodo}#${ibge}`,
        GSI2PK: `ANO#${periodo.substring(0, 4)}`,
        GSI2SK: `${periodo}#${ibge}`,
    };

    await cliente.send(new PutCommand({TableName: tabela(), Item: envio}));
    console.log(`Envio ${envio._id} gravado`);
    await atualizarMapa(cliente, envio);
    return envio._id;
}

// As consultas (partições) que cobrem o filtro, na ordem pedida (F-API-002).
function consultasDoFiltro(filtro, crescente) {
    const ano = String(new Date().getFullYear());
    const inicio = dia(filtro.periodo_inicio) || `${ano}-01-01`;
    const fim = dia(filtro.periodo_fim) || `${ano}-12-31`;

    if (filtro.municipio_ibge) {
        return [{
            chave: 'PK', ordem: 'SK', valor: `MUN#${filtro.municipio_ibge}`,
            de: `ENVIO#${inicio}`, ate: `ENVIO#${fim}#${FIM}`,
        }];
    }
    if (filtro.municipio_uf) {
        return [{
            indice: 'por-uf', chave: 'GSI1PK', ordem: 'GSI1SK', valor: `UF#${filtro.municipio_uf}`,
            de: inicio, ate: `${fim}#${FIM}`,
        }];
    }
    const anos = [];
    for (let a = Number(inicio.substring(0, 4)); a <= Number(fim.substring(0, 4)); a++) {
        anos.push(a);
    }
    if (!crescente) {
        anos.reverse();
    }
    return anos.map((a) => ({
        indice: 'por-ano', chave: 'GSI2PK', ordem: 'GSI2SK', valor: `ANO#${a}`,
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
    console.log(`${pagina.length} envios recuperados`);
    return {data: pagina.map(({item}) => semChaves(item)), cursor};
}

// Apaga um envio. Se ele era o resumo do ciclo do município, o resumo passa a ser o do envio
// mais recente que sobrou no ano, ou some (F-API-003).
async function deletarLevantamento(id) {
    const cliente = buildCliente();
    const {ibge, ano, PK, SK} = chavesDoId(id);

    await cliente.send(new DeleteCommand({TableName: tabela(), Key: {PK, SK}}));

    const chaveMapa = {PK: `MAPA#${ano}`, SK: ibge};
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
    console.log(`Envios anonimizados: ${anonimizados}`);
    return anonimizados;
}

module.exports = {
    inserirDocumento,
    listarLevantamentos,
    deletarLevantamento,
    anonimizarEnviosDoUsuario,
    ErroRequisicao,
    chavesDoId,
};
