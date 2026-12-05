'use strict';
/**
 * API de gestão (ADR-0018): organizações, membros, convites, painel de envios e exclusão de conta.
 * Uma Lambda para todas as rotas; a rota vem de `event.resource` e `event.httpMethod`.
 * Permissões por papel na organização: spec organizacoes (F-ORG-001 a F-ORG-006) no liraa-docs.
 */
const {
    listarLevantamentos,
    deletarLevantamento,
    anonimizarEnviosDoUsuario,
    chavesDoId,
} = require('./adapters/database-adapter');
const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');
const {excluirUsuario} = require('./adapters/cognito-adapter');
const {randomBytes} = require('crypto');
const {ErroHttp, ErroProibido, ErroRequisicao, ErroConflito} = require('./erros');
const {regiaoDaUF, municipioDoIBGE} = require('./territorio');
const registro = require('./registro');

// Filtro e opções da listagem (F-API-002, F-ORG-005): organização, território (país, região ou
// município; `municipio_uf` e `municipio_ibge` como atalhos do Brasil), período, ordem pela data
// de início (decrescente por padrão), limite e cursor da página anterior.
const extrairFilterOptions = (event) => {
    const q = event.queryStringParameters || {};
    const filter = {};
    if (q.org) {
        filter.org = String(q.org);
    }
    if (q.pais) {
        filter.pais = String(q.pais).toUpperCase();
    }
    if (q.regiao) {
        filter.regiao = String(q.regiao).toUpperCase();
    } else if (q.municipio_uf) {
        filter.regiao = regiaoDaUF(q.municipio_uf);
    }
    if (q.municipio) {
        filter.municipio = String(q.municipio).toUpperCase();
    } else if (q.municipio_ibge) {
        filter.municipio = municipioDoIBGE(q.municipio_ibge);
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

const corpo = (event) => {
    try {
        return JSON.parse(event.body || '{}');
    } catch (e) {
        throw new ErroRequisicao('Corpo da requisição não é JSON');
    }
};

/**
 * Quem está logado, pelas claims do Cognito.
 * @param {object} claims claims do autorizador
 * @return {{id: string, nome: string, email: string, username: string}} usuário
 */
function usuarioDoToken(claims) {
    const email = claims.email ?? '';
    return {
        id: claims.sub,
        nome: claims.name || email.split('@')[0] || claims['cognito:username'],
        email,
        username: claims['cognito:username'],
    };
}

/**
 * O membro, se tiver um dos papéis; senão, 403.
 * @param {string} org id da organização
 * @param {string} sub quem pede
 * @param {string[]} papeis papéis aceitos
 * @return {Promise<object>} o membro
 */
async function exigirPapel(org, sub, papeis) {
    const membro = await orgs.obterMembro(org, sub);
    if (!membro || !papeis.includes(membro.papel)) {
        throw new ErroProibido('Você não tem permissão para isso nesta organização');
    }
    return membro;
}

const DONO = ['dono'];
const GESTAO = ['dono', 'gestor'];

const rotas = {
    // F-ORG-001 e F-ORG-002
    'GET /organizacoes': async ({usuario}) => resposta(200, {organizacoes: await orgs.listarDoUsuario(usuario.id)}),
    'POST /organizacoes': async ({usuario, event}) => resposta(201, await orgs.criarOrganizacao(corpo(event), usuario)),
    'GET /organizacoes/{org}': async ({usuario, p}) => {
        const membro = await exigirPapel(p.org, usuario.id, orgs.PAPEIS);
        const organizacao = await orgs.obterOrganizacao(p.org);
        const gestao = GESTAO.includes(membro.papel);
        return resposta(200, {
            ...organizacao,
            papel: membro.papel,
            membros: gestao ? await orgs.listarMembros(p.org) : undefined,
            convites: gestao ? await orgs.listarConvites(p.org) : undefined,
        });
    },
    'PATCH /organizacoes/{org}': async ({usuario, p, event}) => {
        await exigirPapel(p.org, usuario.id, DONO);
        return resposta(200, await orgs.renomearOrganizacao(p.org, corpo(event).nome));
    },
    'DELETE /organizacoes/{org}': async ({usuario, p}) => {
        await exigirPapel(p.org, usuario.id, DONO);
        await avisosAdapter.apagarAvisosDaOrganizacao(p.org);
        return resposta(200, {apagados: await orgs.apagarOrganizacao(p.org)});
    },
    // F-ORG-004: só o dono muda papéis
    'PUT /organizacoes/{org}/membros/{sub}': async ({usuario, p, event}) => {
        await exigirPapel(p.org, usuario.id, DONO);
        return resposta(200, await orgs.definirPapel(p.org, p.sub, corpo(event).papel));
    },
    // F-ORG-004: o dono remove qualquer um; o gestor, agentes; qualquer um sai
    'DELETE /organizacoes/{org}/membros/{sub}': async ({usuario, p}) => {
        if (p.sub !== usuario.id) {
            const quem = await exigirPapel(p.org, usuario.id, GESTAO);
            const alvo = await orgs.obterMembro(p.org, p.sub);
            if (quem.papel === 'gestor' && alvo && alvo.papel !== 'agente') {
                throw new ErroProibido('Gestores só removem agentes');
            }
        }
        await orgs.removerMembro(p.org, p.sub);
        return resposta(204, {});
    },
    // F-ORG-003
    'GET /organizacoes/{org}/convites': async ({usuario, p}) => {
        await exigirPapel(p.org, usuario.id, GESTAO);
        return resposta(200, {convites: await orgs.listarConvites(p.org)});
    },
    'POST /organizacoes/{org}/convites': async ({usuario, p, event}) => {
        const quem = await exigirPapel(p.org, usuario.id, GESTAO);
        const {papel} = corpo(event);
        if (quem.papel === 'gestor' && papel === 'dono') {
            throw new ErroRequisicao('Gestores convidam só gestores e agentes');
        }
        return resposta(201, await orgs.criarConvite(p.org, papel, usuario.id));
    },
    'DELETE /organizacoes/{org}/convites/{codigo}': async ({usuario, p}) => {
        await exigirPapel(p.org, usuario.id, GESTAO);
        await orgs.revogarConvite(p.org, p.codigo);
        return resposta(204, {});
    },
    'GET /convites/{codigo}': async ({p}) => resposta(200, await orgs.obterConvite(p.codigo)),
    // F-ORG-003 e F-NOT-002: quem entra gera o aviso para donos e gestores
    'POST /convites/{codigo}': async ({usuario, p}) => {
        const {entrou, ...organizacao} = await orgs.aceitarConvite(p.codigo, usuario);
        if (entrou) {
            await avisos.semFalhar('entrada', () => avisos.entrada(organizacao, usuario, organizacao.papel));
        }
        return resposta(200, organizacao);
    },
    // F-NOT-004: avisos da organização (dono e gestor), na hora ou agendados
    'GET /organizacoes/{org}/avisos': async ({usuario, p}) => {
        await exigirPapel(p.org, usuario.id, GESTAO);
        return resposta(200, {avisos: await avisosAdapter.listarAvisos(p.org)});
    },
    'POST /organizacoes/{org}/avisos': async ({usuario, p, event}) => {
        await exigirPapel(p.org, usuario.id, GESTAO);
        const aviso = avisosAdapter.validarAviso(corpo(event));
        if (aviso.quando) {
            return resposta(201, await avisosAdapter.agendarAviso(p.org, aviso, usuario));
        }
        await avisosAdapter.reservarEnvioAgora(p.org);
        const {enviados} = await avisos.daOrganizacao(p.org, {...aviso, id: randomBytes(6).toString('hex')});
        return resposta(200, {enviados});
    },
    'DELETE /organizacoes/{org}/avisos/{aviso}': async ({usuario, p}) => {
        await exigirPapel(p.org, usuario.id, GESTAO);
        await avisosAdapter.cancelarAviso(p.org, p.aviso);
        return resposta(204, {});
    },
    // F-NOT-001: avisos neste aparelho
    'PUT /avisos': async ({usuario, event}) =>
        resposta(200, await avisosAdapter.salvarInscricao(usuario.id, corpo(event))),
    'DELETE /avisos': async ({usuario, event}) => {
        await avisosAdapter.apagarInscricao(usuario.id, corpo(event).endpoint);
        return resposta(204, {});
    },

    // F-API-002 e F-ORG-005: painel de envios da organização (dono e gestor)
    'GET /liraa': async ({usuario, event}) => {
        const {filter, options} = extrairFilterOptions(event);
        orgs.validarIdOrganizacao(filter.org);
        await exigirPapel(filter.org, usuario.id, GESTAO);
        if (!filter.pais && !filter.regiao && !filter.municipio) {
            throw new ErroRequisicao('Informe pais, regiao ou municipio');
        }
        const levantamentos = await listarLevantamentos(filter, options);
        return resposta(200, {results: levantamentos.data, limit: options.limit, cursor: levantamentos.cursor});
    },
    'DELETE /liraa/{id}': async ({usuario, p}) => {
        const {org} = chavesDoId(p.id);
        await exigirPapel(org, usuario.id, GESTAO);
        await deletarLevantamento(p.id);
        return resposta(204, {});
    },

    // Exclusão da própria conta (F-CONTA-001, F-ORG-006): o id vem do token, nunca do pedido. Quem
    // é o único dono de alguma organização precisa resolver isso antes. Depois: sai das
    // organizações, anonimiza os envios e, por último, apaga o login (uma falha no meio pode ser
    // repetida sem deixar dado pessoal para trás).
    'DELETE /conta': async ({usuario}) => {
        const unicas = await orgs.organizacoesComoUnicoDono(usuario.id);
        if (unicas.length) {
            throw new ErroConflito('Você é o único dono destas organizações', {organizacoes: unicas});
        }
        for (const o of await orgs.listarDoUsuario(usuario.id)) {
            await avisosAdapter.anonimizarAutor(o.id, usuario.id);
        }
        await orgs.sairDeTodas(usuario.id);
        const anonimizados = await anonimizarEnviosDoUsuario(usuario.id);
        await avisosAdapter.apagarInscricoesDoUsuario(usuario.id);
        await excluirUsuario(usuario.username);
        return resposta(200, {anonimizados});
    },
};

const handler = async (event, context) => {
    try {
        const usuario = usuarioDoToken(event.requestContext.authorizer.claims);
        const rota = `${event.httpMethod} ${event.resource}`;
        const acao = rotas[rota];
        registro.info('rota', {rota});
        if (!acao) {
            return resposta(404, {type: 'https://httpstatuses.com/404', title: 'Rota não encontrada', status: 404});
        }
        return await acao({usuario, event, p: event.pathParameters || {}});
    } catch (error) {
        if (error instanceof ErroHttp) {
            registro.info('rota.recusada', {status: error.statusCode, motivo: error.message});
            return resposta(error.statusCode, {
                type: `https://httpstatuses.com/${error.statusCode}`,
                title: error.titulo,
                status: error.statusCode,
                detail: error.message,
                ...error.extra,
            });
        }
        // O texto do erro fica só no registro; o app recebe o código para informar ao suporte.
        const codigo = context?.awsRequestId;
        registro.erro('rota.falha', error, {codigo, rota: `${event?.httpMethod} ${event?.resource}`});
        return resposta(500, {
            type: 'https://httpstatuses.com/500',
            title: 'Erro interno',
            status: 500,
            detail: `Não foi possível concluir agora. Tente de novo mais tarde. Código: ${codigo}`,
            codigo,
        });
    }
};

module.exports = {handler, extrairFilterOptions, usuarioDoToken};
