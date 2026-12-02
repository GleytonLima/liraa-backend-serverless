'use strict';
const {
    listarLevantamentos,
    deletarLevantamento,
    anonimizarEnviosDoUsuario,
    ErroRequisicao,
} = require('./adapters/database-adapter');
const {excluirUsuario} = require('./adapters/cognito-adapter');

// Filtro e opções da listagem (F-API-002): UF, município, período, ordem pela data de início
// (decrescente por padrão), limite e cursor da página anterior.
const extrairFilterOptions = (event) => {
    const q = event.queryStringParameters || {};
    const filter = {};
    if (q.municipio_uf) {
        filter.municipio_uf = q.municipio_uf;
    }
    if (q.municipio_ibge) {
        filter.municipio_ibge = parseInt(q.municipio_ibge);
    }
    if (q.periodo_inicio) {
        filter.periodo_inicio = q.periodo_inicio;
    }
    if (q.periodo_fim) {
        filter.periodo_fim = q.periodo_fim;
    }
    const options = {
        limit: q.limit !== undefined ? parseInt(q.limit) : 10,
        crescente: q.sort === 'periodo_inicio',
    };
    if (q.cursor) {
        options.cursor = q.cursor;
    }
    return {filter, options};
};

const resposta = (statusCode, corpo) => ({
    statusCode,
    isBase64Encoded: false,
    headers: {'content-type': 'application/json', 'Access-Control-Allow-Origin': '*'},
    body: JSON.stringify(corpo),
});

const handler = async (event, context) => {
    try {
        console.log('Evento recebido: ', event);
        const {sub} = event.requestContext.authorizer.claims;
        const name = event.requestContext.authorizer.claims['cognito:username'];
        console.log(`Usuário: ${sub} (${name})`);
        const groups = event.requestContext.authorizer.claims['cognito:groups'];
        console.log(`Grupos: ${groups}`);

        // Exclusão da própria conta (F-CONTA-001): qualquer usuário logado, só sobre si mesmo (o id
        // vem do token, nunca do pedido). Primeiro anonimiza os envios; depois apaga o login, para
        // uma falha no meio poder ser repetida sem deixar dado pessoal para trás.
        if (event.resource === '/conta' && event.httpMethod === 'DELETE') {
            const anonimizados = await anonimizarEnviosDoUsuario(sub);
            await excluirUsuario(name);
            return resposta(200, {anonimizados});
        }

        if (!groups || !groups.includes('admin-group')) {
            return resposta(403, {
                type: 'https://httpstatuses.com/403',
                title: 'Acesso negado',
                status: 403,
                detail: 'Usuário não autorizado',
            });
        }

        if (event.httpMethod === 'DELETE') {
            await deletarLevantamento(event.pathParameters.id);
            return resposta(204, {});
        }

        const {filter, options} = extrairFilterOptions(event);
        const levantamentos = await listarLevantamentos(filter, options);

        return resposta(200, {
            results: levantamentos.data,
            limit: options.limit,
            cursor: levantamentos.cursor,
        });
    } catch (error) {
        console.error(`error: ${error}`);
        if (error instanceof ErroRequisicao) {
            return resposta(400, {
                type: 'https://httpstatuses.com/400',
                title: 'Requisição inválida',
                status: 400,
                detail: error.message,
            });
        }
        return resposta(500, {
            type: 'https://httpstatuses.com/500',
            title: 'Erro interno',
            status: 500,
            detail: String(error),
        });
    }
};

module.exports = {handler, extrairFilterOptions};
