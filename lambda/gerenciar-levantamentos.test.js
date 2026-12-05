/* eslint-disable max-len */
const {handler, extrairFilterOptions, usuarioDoToken} = require('./gerenciar-levantamentos');
const db = require('./adapters/database-adapter');
const orgs = require('./adapters/organizacoes-adapter');
const {excluirUsuario} = require('./adapters/cognito-adapter');
const {ErroConflito, ErroRequisicao} = require('./erros');

jest.mock('./adapters/database-adapter', () => ({
    listarLevantamentos: jest.fn(),
    deletarLevantamento: jest.fn(),
    anonimizarEnviosDoUsuario: jest.fn(),
    chavesDoId: jest.requireActual('./adapters/database-adapter').chavesDoId,
}));
jest.mock('./adapters/organizacoes-adapter', () => {
    const real = jest.requireActual('./adapters/organizacoes-adapter');
    const mock = {PAPEIS: real.PAPEIS, validarIdOrganizacao: real.validarIdOrganizacao};
    Object.keys(real).filter((k) => typeof real[k] === 'function' && k !== 'validarIdOrganizacao')
        .forEach((k) => (mock[k] = jest.fn()));
    return mock;
});
jest.mock('./adapters/cognito-adapter', () => ({excluirUsuario: jest.fn()}));
jest.mock('./adapters/avisos-adapter', () => ({
    salvarInscricao: jest.fn(),
    apagarInscricao: jest.fn(),
    apagarInscricoesDoUsuario: jest.fn(),
    anonimizarAutor: jest.fn(),
    validarAviso: jest.requireActual('./adapters/avisos-adapter').validarAviso,
    listarAvisos: jest.fn(),
    agendarAviso: jest.fn(),
    cancelarAviso: jest.fn(),
    apagarAvisosDaOrganizacao: jest.fn(),
    reservarEnvioAgora: jest.fn(),
}));
jest.mock('./avisos', () => ({entrada: jest.fn(), daOrganizacao: jest.fn(), semFalhar: (evento, acao) => acao()}));
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');

const ORG = 'orgaaaa1';
const UUID = '123e4567-e89b-12d3-a456-426614174000';

const evento = (metodo, recurso, extra = {}) => ({
    httpMethod: metodo,
    resource: recurso,
    requestContext: {
        authorizer: {claims: {'sub': 'sub-ana', 'email': 'ana@saude.co', 'name': 'Ana', 'cognito:username': 'Google_1'}},
    },
    queryStringParameters: null,
    pathParameters: null,
    ...extra,
});
const corpoDe = (r) => JSON.parse(r.body);
/**
 * Papel da Ana em qualquer organização.
 * @param {string|null} papel null = não é membro
 * @return {jest.Mock} o mock
 */
const comoPapel = (papel) => orgs.obterMembro.mockResolvedValue(papel ? {sub: 'sub-ana', papel} : null);

describe('gerenciar-levantamentos.js', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        db.listarLevantamentos.mockResolvedValue({data: ['d1'], cursor: 'abc'});
    });

    test('usuário vem do token; nome do Google ou a parte do e-mail', () => {
        expect(usuarioDoToken({'sub': 's', 'email': 'x@y.z', 'cognito:username': 'u'})).toEqual({id: 's', nome: 'x', email: 'x@y.z', username: 'u'});
    });

    test('rota desconhecida: 404', async () => {
        expect((await handler(evento('PUT', '/nada'))).statusCode).toBe(404);
    });

    describe('F-ORG-001 e F-ORG-002', () => {
        test('qualquer pessoa logada, sem grupo nenhum, cria organização', async () => {
            orgs.criarOrganizacao.mockResolvedValue({id: ORG, papel: 'dono'});
            const r = await handler(evento('POST', '/organizacoes', {body: JSON.stringify({nome: 'SES Colômbia', pais: 'CO'})}));
            expect(r.statusCode).toBe(201);
            expect(orgs.criarOrganizacao).toHaveBeenCalledWith({nome: 'SES Colômbia', pais: 'CO'}, expect.objectContaining({id: 'sub-ana', nome: 'Ana'}));
        });

        test('lista as organizações da pessoa', async () => {
            orgs.listarDoUsuario.mockResolvedValue([{id: ORG}]);
            expect(corpoDe(await handler(evento('GET', '/organizacoes')))).toEqual({organizacoes: [{id: ORG}]});
        });

        test('corpo que não é JSON: 400', async () => {
            expect((await handler(evento('POST', '/organizacoes', {body: '{'}))).statusCode).toBe(400);
        });

        test('detalhe: membros e convites só para dono e gestor', async () => {
            orgs.obterOrganizacao.mockResolvedValue({id: ORG, nome: 'SES'});
            orgs.listarMembros.mockResolvedValue([{sub: 'x'}]);
            orgs.listarConvites.mockResolvedValue([]);
            const p = {pathParameters: {org: ORG}};

            comoPapel('agente');
            expect(corpoDe(await handler(evento('GET', '/organizacoes/{org}', p)))).toEqual({id: ORG, nome: 'SES', papel: 'agente'});
            comoPapel('gestor');
            expect(corpoDe(await handler(evento('GET', '/organizacoes/{org}', p))).membros).toEqual([{sub: 'x'}]);
            comoPapel(null);
            expect((await handler(evento('GET', '/organizacoes/{org}', p))).statusCode).toBe(403);
        });

        test('renomear e apagar: só dono', async () => {
            const p = {pathParameters: {org: ORG}, body: '{"nome":"Novo"}'};
            comoPapel('gestor');
            expect((await handler(evento('PATCH', '/organizacoes/{org}', p))).statusCode).toBe(403);
            expect((await handler(evento('DELETE', '/organizacoes/{org}', p))).statusCode).toBe(403);
            comoPapel('dono');
            orgs.renomearOrganizacao.mockResolvedValue({id: ORG, nome: 'Novo'});
            orgs.apagarOrganizacao.mockResolvedValue(7);
            expect((await handler(evento('PATCH', '/organizacoes/{org}', p))).statusCode).toBe(200);
            expect(corpoDe(await handler(evento('DELETE', '/organizacoes/{org}', p)))).toEqual({apagados: 7});
            expect(avisosAdapter.apagarAvisosDaOrganizacao).toHaveBeenCalledWith(ORG);
        });
    });

    describe('F-ORG-003: convites', () => {
        const p = (papel) => ({pathParameters: {org: ORG}, body: JSON.stringify({papel})});

        test('gestor convida gestor e agente, mas não dono; agente não convida', async () => {
            orgs.criarConvite.mockResolvedValue({codigo: 'c'});
            comoPapel('gestor');
            expect((await handler(evento('POST', '/organizacoes/{org}/convites', p('agente')))).statusCode).toBe(201);
            expect((await handler(evento('POST', '/organizacoes/{org}/convites', p('dono')))).statusCode).toBe(400);
            comoPapel('dono');
            expect((await handler(evento('POST', '/organizacoes/{org}/convites', p('dono')))).statusCode).toBe(201);
            comoPapel('agente');
            expect((await handler(evento('POST', '/organizacoes/{org}/convites', p('agente')))).statusCode).toBe(403);
        });

        test('listar e revogar: dono e gestor', async () => {
            orgs.listarConvites.mockResolvedValue([{codigo: 'c'}]);
            comoPapel('gestor');
            expect(corpoDe(await handler(evento('GET', '/organizacoes/{org}/convites', {pathParameters: {org: ORG}})))).toEqual({convites: [{codigo: 'c'}]});
            expect((await handler(evento('DELETE', '/organizacoes/{org}/convites/{codigo}', {pathParameters: {org: ORG, codigo: 'c'}}))).statusCode).toBe(204);
            expect(orgs.revogarConvite).toHaveBeenCalledWith(ORG, 'c');
        });

        test('ver e aceitar convite: qualquer pessoa logada', async () => {
            orgs.obterConvite.mockResolvedValue({nome: 'SES'});
            orgs.aceitarConvite.mockResolvedValue({id: ORG, nome: 'SES', papel: 'agente', entrou: true});
            const p = {pathParameters: {codigo: 'abc'}};
            expect(corpoDe(await handler(evento('GET', '/convites/{codigo}', p)))).toEqual({nome: 'SES'});
            expect(corpoDe(await handler(evento('POST', '/convites/{codigo}', p)))).toEqual({id: ORG, nome: 'SES', papel: 'agente'});
            expect(orgs.aceitarConvite).toHaveBeenCalledWith('abc', expect.objectContaining({id: 'sub-ana'}));
            // F-NOT-002: quem entrou gera o aviso
            expect(avisos.entrada).toHaveBeenCalledWith({id: ORG, nome: 'SES', papel: 'agente'}, expect.objectContaining({id: 'sub-ana', nome: 'Ana'}), 'agente');
        });

        test('F-NOT-002: quem já era membro não gera aviso; falha no aviso não impede a entrada', async () => {
            const p = {pathParameters: {codigo: 'abc'}};
            orgs.aceitarConvite.mockResolvedValue({id: ORG, papel: 'gestor', entrou: false});
            expect((await handler(evento('POST', '/convites/{codigo}', p))).statusCode).toBe(200);
            expect(avisos.entrada).not.toHaveBeenCalled();
        });
    });

    describe('F-NOT-001 e F-NOT-004: avisos', () => {
        test('qualquer pessoa logada grava e apaga a inscrição do próprio aparelho', async () => {
            avisosAdapter.salvarInscricao.mockResolvedValue({envios: true});
            const corpo = {inscricao: {endpoint: 'https://push/1', keys: {}}, envios: true};
            expect(corpoDe(await handler(evento('PUT', '/avisos', {body: JSON.stringify(corpo)})))).toEqual({envios: true});
            expect(avisosAdapter.salvarInscricao).toHaveBeenCalledWith('sub-ana', corpo);
            expect((await handler(evento('DELETE', '/avisos', {body: '{"endpoint":"https://push/1"}'}))).statusCode).toBe(204);
            expect(avisosAdapter.apagarInscricao).toHaveBeenCalledWith('sub-ana', 'https://push/1');
        });

        describe('avisos da organização (F-NOT-004)', () => {
            const aviso = {titulo: 'Reunião', mensagem: 'Sexta, 9h, na sede.', papeis: ['agente', 'gestor']};
            const p = (corpo, extra = {}) => ({pathParameters: {org: ORG, ...extra}, body: JSON.stringify(corpo)});

            test('só dono e gestor: agente recebe 403 em listar, mandar e cancelar', async () => {
                comoPapel('agente');
                expect((await handler(evento('GET', '/organizacoes/{org}/avisos', p({})))).statusCode).toBe(403);
                expect((await handler(evento('POST', '/organizacoes/{org}/avisos', p(aviso)))).statusCode).toBe(403);
                expect((await handler(evento('DELETE', '/organizacoes/{org}/avisos/{aviso}', p({}, {aviso: 'a1'})))).statusCode).toBe(403);
                expect(avisos.daOrganizacao).not.toHaveBeenCalled();
            });

            test('enviar agora: manda e diz a quantos aparelhos chegou; nada fica guardado', async () => {
                comoPapel('gestor');
                avisos.daOrganizacao.mockResolvedValue({enviados: 3, falhas: 0, vencidas: 0});
                const r = await handler(evento('POST', '/organizacoes/{org}/avisos', p(aviso)));
                expect(r.statusCode).toBe(200);
                expect(corpoDe(r)).toEqual({enviados: 3});
                expect(avisos.daOrganizacao).toHaveBeenCalledWith(ORG, expect.objectContaining({titulo: 'Reunião', papeis: ['agente', 'gestor'], id: expect.any(String)}));
                expect(avisosAdapter.agendarAviso).not.toHaveBeenCalled();
                expect(avisosAdapter.reservarEnvioAgora).toHaveBeenCalledWith(ORG);
            });

            test('F-NOT-007: passou de 5 "Enviar agora" em 24 horas: 429 com liberaEm, e nada sai', async () => {
                comoPapel('gestor');
                const {ErroLimite} = jest.requireActual('./erros');
                avisosAdapter.reservarEnvioAgora.mockRejectedValueOnce(new ErroLimite('Limite de 5 avisos em 24 horas', {liberaEm: '2026-12-05T08:00:00.000Z'}));
                const r = await handler(evento('POST', '/organizacoes/{org}/avisos', p(aviso)));
                expect(r.statusCode).toBe(429);
                expect(corpoDe(r)).toEqual(expect.objectContaining({status: 429, liberaEm: '2026-12-05T08:00:00.000Z'}));
                expect(avisos.daOrganizacao).not.toHaveBeenCalled();
            });

            test('agendar grava com a data; lista e cancela', async () => {
                comoPapel('dono');
                const quando = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
                quando.setUTCMinutes(30, 0, 0);
                avisosAdapter.agendarAviso.mockResolvedValue({id: 'a1'});
                avisosAdapter.listarAvisos.mockResolvedValue([{id: 'a1'}]);
                const r = await handler(evento('POST', '/organizacoes/{org}/avisos', p({...aviso, quando: quando.toISOString(), repeticao: 'semanal'})));
                expect(r.statusCode).toBe(201);
                expect(avisosAdapter.agendarAviso).toHaveBeenCalledWith(ORG, expect.objectContaining({quando, repeticao: 'semanal'}), expect.objectContaining({id: 'sub-ana'}));
                expect(avisosAdapter.reservarEnvioAgora).not.toHaveBeenCalled();
                expect(corpoDe(await handler(evento('GET', '/organizacoes/{org}/avisos', p({}))))).toEqual({avisos: [{id: 'a1'}]});
                expect((await handler(evento('DELETE', '/organizacoes/{org}/avisos/{aviso}', p({}, {aviso: 'a1'})))).statusCode).toBe(204);
                expect(avisosAdapter.cancelarAviso).toHaveBeenCalledWith(ORG, 'a1');
                expect(avisos.daOrganizacao).not.toHaveBeenCalled();
            });

            test('sem título ou sem papel: 400', async () => {
                comoPapel('dono');
                expect((await handler(evento('POST', '/organizacoes/{org}/avisos', p({...aviso, titulo: ' '})))).statusCode).toBe(400);
                expect((await handler(evento('POST', '/organizacoes/{org}/avisos', p({...aviso, papeis: []})))).statusCode).toBe(400);
            });
        });
    });

    describe('F-ORG-004: membros', () => {
        const membro = (sub, extra = {}) => ({pathParameters: {org: ORG, sub}, ...extra});

        test('só o dono muda papel', async () => {
            orgs.definirPapel.mockResolvedValue({papel: 'dono'});
            comoPapel('gestor');
            expect((await handler(evento('PUT', '/organizacoes/{org}/membros/{sub}', membro('b', {body: '{"papel":"dono"}'})))).statusCode).toBe(403);
            comoPapel('dono');
            expect((await handler(evento('PUT', '/organizacoes/{org}/membros/{sub}', membro('b', {body: '{"papel":"dono"}'})))).statusCode).toBe(200);
            expect(orgs.definirPapel).toHaveBeenCalledWith(ORG, 'b', 'dono');
        });

        test('último dono: o 409 do adaptador chega ao app', async () => {
            comoPapel('dono');
            orgs.definirPapel.mockRejectedValue(new ErroConflito('A organização precisa de pelo menos um dono.'));
            const r = await handler(evento('PUT', '/organizacoes/{org}/membros/{sub}', membro('sub-ana', {body: '{"papel":"gestor"}'})));
            expect(r.statusCode).toBe(409);
        });

        test('gestor remove agente, não gestor; qualquer um sai sozinho', async () => {
            orgs.obterMembro.mockImplementation(async (org, sub) => ({
                'sub-ana': {papel: 'gestor'}, 'agente1': {papel: 'agente'}, 'gestor2': {papel: 'gestor'},
            })[sub]);
            expect((await handler(evento('DELETE', '/organizacoes/{org}/membros/{sub}', membro('agente1')))).statusCode).toBe(204);
            expect((await handler(evento('DELETE', '/organizacoes/{org}/membros/{sub}', membro('gestor2')))).statusCode).toBe(403);
            expect((await handler(evento('DELETE', '/organizacoes/{org}/membros/{sub}', membro('sub-ana')))).statusCode).toBe(204);
            expect(orgs.removerMembro).toHaveBeenCalledTimes(2);
        });
    });

    describe('F-ORG-005: painel de envios', () => {
        test('dono e gestor listam com cursor; agente e quem não é membro: 403', async () => {
            const q = {queryStringParameters: {org: ORG, pais: 'BR'}};
            comoPapel('gestor');
            const r = await handler(evento('GET', '/liraa', q));
            expect(corpoDe(r)).toEqual({results: ['d1'], limit: 10, cursor: 'abc'});
            expect(db.listarLevantamentos).toHaveBeenCalledWith({org: ORG, pais: 'BR'}, {limit: 10, crescente: false});

            comoPapel('agente');
            expect((await handler(evento('GET', '/liraa', q))).statusCode).toBe(403);
            comoPapel(null);
            expect((await handler(evento('GET', '/liraa', q))).statusCode).toBe(403);
        });

        test('sem organização válida ou sem território: 400', async () => {
            comoPapel('dono');
            expect((await handler(evento('GET', '/liraa', {queryStringParameters: {pais: 'BR'}}))).statusCode).toBe(400);
            expect((await handler(evento('GET', '/liraa', {queryStringParameters: {org: ORG}}))).statusCode).toBe(400);
        });

        test('erro da requisição do adaptador (cursor inválido): 400; inesperado: 500', async () => {
            comoPapel('dono');
            const q = {queryStringParameters: {org: ORG, pais: 'BR', cursor: 'x'}};
            db.listarLevantamentos.mockRejectedValueOnce(new ErroRequisicao('Cursor inválido'));
            expect(corpoDe(await handler(evento('GET', '/liraa', q))).detail).toBe('Cursor inválido');
            db.listarLevantamentos.mockRejectedValueOnce(new Error('Erro'));
            expect((await handler(evento('GET', '/liraa', q))).statusCode).toBe(500);
        });

        test('apagar envio: confere o papel na organização do id', async () => {
            const id = `${ORG}.BR1302603.2026-01-01.${UUID}`;
            comoPapel('agente');
            expect((await handler(evento('DELETE', '/liraa/{id}', {pathParameters: {id}}))).statusCode).toBe(403);
            comoPapel('gestor');
            expect((await handler(evento('DELETE', '/liraa/{id}', {pathParameters: {id}}))).statusCode).toBe(204);
            expect(orgs.obterMembro).toHaveBeenLastCalledWith(ORG, 'sub-ana');
            expect(db.deletarLevantamento).toHaveBeenCalledWith(id);
        });

        test('extrairFilterOptions: território, atalhos do Brasil, ordem e cursor', () => {
            expect(extrairFilterOptions({queryStringParameters: {
                org: ORG, municipio_uf: 'am', municipio_ibge: '1302603', periodo_inicio: '2022-01-01',
                periodo_fim: '2022-12-31', limit: '20', sort: 'periodo_inicio', cursor: 'abc',
            }})).toEqual({
                filter: {org: ORG, regiao: 'BR13', municipio: 'BR1302603', periodo_inicio: '2022-01-01', periodo_fim: '2022-12-31'},
                options: {limit: 20, crescente: true, cursor: 'abc'},
            });
            expect(extrairFilterOptions({queryStringParameters: {pais: 'hn', regiao: 'hn08', municipio: 'hn0801', municipio_uf: 'AM'}}).filter)
                .toEqual({pais: 'HN', regiao: 'HN08', municipio: 'HN0801'});
            expect(extrairFilterOptions({queryStringParameters: null})).toEqual({filter: {}, options: {limit: 10, crescente: false}});
        });
    });

    describe('F-CONTA-001 e F-ORG-006: exclusão de conta', () => {
        test('sem bloqueio: sai das organizações, anonimiza e só então apaga o login', async () => {
            const ordem = [];
            orgs.organizacoesComoUnicoDono.mockResolvedValue([]);
            orgs.sairDeTodas.mockImplementation(async () => ordem.push('sair'));
            db.anonimizarEnviosDoUsuario.mockImplementation(async () => {
                ordem.push('anonimizar');
                return 3;
            });
            excluirUsuario.mockImplementation(async () => ordem.push('excluir'));
            avisosAdapter.apagarInscricoesDoUsuario.mockImplementation(async () => ordem.push('avisos'));

            orgs.listarDoUsuario.mockResolvedValue([{id: ORG, papel: 'agente'}]);
            avisosAdapter.anonimizarAutor.mockImplementation(async () => ordem.push('autor'));
            const r = await handler(evento('DELETE', '/conta'));

            expect(r.statusCode).toBe(200);
            expect(corpoDe(r)).toEqual({anonimizados: 3});
            expect(avisosAdapter.anonimizarAutor).toHaveBeenCalledWith(ORG, 'sub-ana');
            expect(excluirUsuario).toHaveBeenCalledWith('Google_1');
            expect(avisosAdapter.apagarInscricoesDoUsuario).toHaveBeenCalledWith('sub-ana');
            expect(ordem).toEqual(['autor', 'sair', 'anonimizar', 'avisos', 'excluir']);
        });

        test('única dona de alguma organização: 409 com os nomes, e nada é apagado', async () => {
            orgs.organizacoesComoUnicoDono.mockResolvedValue([{id: ORG, nome: 'SES'}]);
            const r = await handler(evento('DELETE', '/conta'));
            expect(r.statusCode).toBe(409);
            expect(corpoDe(r).organizacoes).toEqual([{id: ORG, nome: 'SES'}]);
            expect(orgs.sairDeTodas).not.toHaveBeenCalled();
            expect(excluirUsuario).not.toHaveBeenCalled();
        });

        test('se anonimizar falhar, não apaga o login (dá para repetir)', async () => {
            orgs.organizacoesComoUnicoDono.mockResolvedValue([]);
            db.anonimizarEnviosDoUsuario.mockRejectedValue(new Error('falhou'));
            expect((await handler(evento('DELETE', '/conta'))).statusCode).toBe(500);
            expect(excluirUsuario).not.toHaveBeenCalled();
        });

        test('F-LOG: o 500 traz o código, não o texto interno; o registro não leva quem pediu', async () => {
            const saida = [jest.spyOn(console, 'log').mockImplementation(() => {}), jest.spyOn(console, 'error').mockImplementation(() => {})];
            orgs.organizacoesComoUnicoDono.mockResolvedValue([]);
            db.anonimizarEnviosDoUsuario.mockRejectedValue(new Error('tabela fora do ar para ana@saude.co'));
            const r = await handler(evento('DELETE', '/conta'), {awsRequestId: 'req-7'});
            expect(r.statusCode).toBe(500);
            expect(corpoDe(r).codigo).toBe('req-7');
            expect(corpoDe(r).detail).not.toContain('tabela fora do ar');
            const texto = saida.map((s) => s.mock.calls.flat().join(' ')).join(' ');
            expect(texto).toContain('"rota":"DELETE /conta"');
            ['sub-ana', 'ana@saude.co', 'Google_1', '"Ana"'].forEach((dado) => expect(texto).not.toContain(dado));
            saida.forEach((s) => s.mockRestore());
        });
    });
});
