const {handler, extrairFilterOptions} = require('./gerenciar-levantamentos');
const {listarLevantamentos, deletarLevantamento} = require('./adapters/database-adapter');

jest.mock('./adapters/database-adapter', () => {
    class ErroRequisicao extends Error {}
    return {listarLevantamentos: jest.fn(), deletarLevantamento: jest.fn(), ErroRequisicao};
});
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
