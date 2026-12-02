const {handler, extrairFilterOptions} = require('./gerenciar-levantamentos');
const {listarLevantamentos, deletarLevantamento, anonimizarEnviosDoUsuario} = require('./adapters/database-adapter');
const {excluirUsuario} = require('./adapters/cognito-adapter');

jest.mock('./adapters/database-adapter', () => {
    class ErroRequisicao extends Error {}
    return {
        listarLevantamentos: jest.fn(),
        deletarLevantamento: jest.fn(),
        anonimizarEnviosDoUsuario: jest.fn(),
        ErroRequisicao,
    };
});
jest.mock('./adapters/cognito-adapter', () => ({excluirUsuario: jest.fn()}));
const {ErroRequisicao} = require('./adapters/database-adapter');

const evento = (extra = {}, grupos = ['admin-group']) => ({
    requestContext: {
        authorizer: {
            claims: {
                'sub': '123',
                'cognito:username': 'testUser',
                'cognito:groups': grupos,
            },
        },
    },
    queryStringParameters: null,
    ...extra,
});

describe('gerenciar-levantamentos.js (F-API-002, F-API-003)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('lista com cursor: devolve resultados, limite e o cursor da próxima página', async () => {
        listarLevantamentos.mockResolvedValue({data: ['data1'], cursor: 'abc'});

        const response = await handler(evento());

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({results: ['data1'], limit: 10, cursor: 'abc'});
        expect(listarLevantamentos).toHaveBeenCalledWith({}, {limit: 10, crescente: false});
    });

    test('sem admin-group: 403', async () => {
        const response = await handler(evento({}, ['outro']));
        expect(response.statusCode).toBe(403);
        expect(listarLevantamentos).not.toHaveBeenCalled();
    });

    test('erro da requisição (cursor inválido): 400', async () => {
        listarLevantamentos.mockRejectedValue(new ErroRequisicao('Cursor inválido'));

        const response = await handler(evento({queryStringParameters: {cursor: 'x'}}));

        expect(response.statusCode).toBe(400);
        expect(JSON.parse(response.body).detail).toBe('Cursor inválido');
    });

    test('erro inesperado: 500', async () => {
        listarLevantamentos.mockRejectedValue(new Error('Erro'));

        const response = await handler(evento());

        expect(response.statusCode).toBe(500);
        expect(JSON.parse(response.body)).toEqual({
            type: 'https://httpstatuses.com/500',
            title: 'Erro interno',
            status: 500,
            detail: 'Error: Erro',
        });
    });

    test('DELETE apaga pelo id e responde 204', async () => {
        deletarLevantamento.mockResolvedValue();

        const response = await handler(evento({httpMethod: 'DELETE', pathParameters: {id: '1.2026-01-01.x'}}));

        expect(response.statusCode).toBe(204);
        expect(deletarLevantamento).toHaveBeenCalledWith('1.2026-01-01.x');
    });

    test('extrairFilterOptions: filtros, ordem crescente e cursor', () => {
        const result = extrairFilterOptions({
            queryStringParameters: {
                municipio_uf: 'UF',
                municipio_ibge: '123',
                periodo_inicio: '2022-01-01',
                periodo_fim: '2022-12-31',
                limit: '20',
                sort: 'periodo_inicio',
                cursor: 'abc',
            },
        });
        expect(result).toEqual({
            filter: {
                municipio_uf: 'UF',
                municipio_ibge: 123,
                periodo_inicio: '2022-01-01',
                periodo_fim: '2022-12-31',
            },
            options: {limit: 20, crescente: true, cursor: 'abc'},
        });
    });

    test('extrairFilterOptions: sem parâmetros, decrescente e limite 10', () => {
        expect(extrairFilterOptions({queryStringParameters: null})).toEqual({
            filter: {},
            options: {limit: 10, crescente: false},
        });
    });
});

describe('exclusão de conta (F-CONTA-001)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('qualquer usuário logado exclui a própria conta: anonimiza os envios e apaga o login', async () => {
        anonimizarEnviosDoUsuario.mockResolvedValue(3);
        const ordem = [];
        anonimizarEnviosDoUsuario.mockImplementation(async () => {
            ordem.push('anonimizar');
            return 3;
        });
        excluirUsuario.mockImplementation(async () => {
            ordem.push('excluir');
        });

        const response = await handler(evento({resource: '/conta', httpMethod: 'DELETE'}, ['outro']));

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({anonimizados: 3});
        expect(anonimizarEnviosDoUsuario).toHaveBeenCalledWith('123');
        expect(excluirUsuario).toHaveBeenCalledWith('testUser');
        expect(ordem).toEqual(['anonimizar', 'excluir']);
    });

    test('se anonimizar falhar, não apaga o login (dá para repetir)', async () => {
        anonimizarEnviosDoUsuario.mockRejectedValue(new Error('falhou'));

        const response = await handler(evento({resource: '/conta', httpMethod: 'DELETE'}));

        expect(response.statusCode).toBe(500);
        expect(excluirUsuario).not.toHaveBeenCalled();
    });

    test('a exclusão de envio de outra pessoa continua só para administradores', async () => {
        const response = await handler(evento({httpMethod: 'DELETE', pathParameters: {id: 'x'}}, ['outro']));

        expect(response.statusCode).toBe(403);
        expect(deletarLevantamento).not.toHaveBeenCalled();
    });
});
