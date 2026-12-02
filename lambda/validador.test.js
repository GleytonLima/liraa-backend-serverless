/* eslint-disable max-len */
const {handler} = require('./validador');
const validadorJsonSchema = require('./validador-json-schema');
const snsAdapter = require('./adapters/sns-adapter');
const {obterMembro} = require('./adapters/organizacoes-adapter');

jest.mock('./adapters/sns-adapter', () => ({publishSnsMessage: jest.fn()}));
jest.mock('./adapters/organizacoes-adapter', () => ({obterMembro: jest.fn()}));
jest.mock('./validador-json-schema');

const mockContext = {
    awsRequestId: '123',
    invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-function',
};
const ORG = 'orgaaaa1';

const enviar = (corpo) => handler({
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    requestContext: {authorizer: {claims: {'sub': 'sub-ana', 'email': 'a@b.c', 'cognito:username': 'ana'}}},
}, mockContext);

describe('validador (POST /liraa)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        validadorJsonSchema.mockImplementation(() => ({valid: true}));
        snsAdapter.publishSnsMessage.mockResolvedValue();
        obterMembro.mockResolvedValue({sub: 'sub-ana', papel: 'agente'});
    });

    test('membro da organização envia; a mensagem leva organização, território e quem enviou', async () => {
        const result = await enviar({organizacao: ORG, municipio_ibge: 1302603});

        expect(result.statusCode).toBe(200);
        expect(obterMembro).toHaveBeenCalledWith(ORG, 'sub-ana');
        const mensagem = snsAdapter.publishSnsMessage.mock.calls[0][0];
        expect(mensagem.organizacao).toBe(ORG);
        expect(mensagem.territorio).toEqual({pais: 'BR', regiao: 'BR13', municipio: 'BR1302603'});
        expect(mensagem.dados_recebimento.usuario).toEqual({id: 'sub-ana', nome: 'ana', email: 'a@b.c'});
    });

    test('F-ORG-001: conta sem grupo nenhum no Cognito, mas membro, envia de Honduras', async () => {
        const result = await enviar({organizacao: ORG, pais: 'HN', municipio_codigo: 'HN0101', regiao_codigo: 'HN01'});
        expect(result.statusCode).toBe(200);
    });

    test('quem não é membro: 403 e não publica', async () => {
        obterMembro.mockResolvedValue(null);
        const result = await enviar({organizacao: ORG, municipio_ibge: 1302603});
        expect(result.statusCode).toBe(403);
        expect(snsAdapter.publishSnsMessage).not.toHaveBeenCalled();
    });

    test('corpo inválido no schema: 400 com os erros', async () => {
        validadorJsonSchema.mockImplementation(() => ({valid: false, errors: ['e1']}));
        const result = await enviar('invalidBody');
        expect(result.statusCode).toBe(400);
        expect(JSON.parse(result.body).detail).toEqual(['e1']);
        expect(snsAdapter.publishSnsMessage).not.toHaveBeenCalled();
    });

    test('território incoerente ou organização fora do formato: 400', async () => {
        expect((await enviar({organizacao: ORG, pais: 'HN', municipio_codigo: 'HN0101', regiao_codigo: 'HN02'})).statusCode).toBe(400);
        obterMembro.mockImplementation(jest.requireActual('./adapters/organizacoes-adapter').obterMembro);
        expect((await enviar({organizacao: '../x', municipio_ibge: 1302603})).statusCode).toBe(400);
        expect(snsAdapter.publishSnsMessage).not.toHaveBeenCalled();
    });

    test('falha ao publicar no SNS: 500', async () => {
        snsAdapter.publishSnsMessage.mockRejectedValue(new Error('SNS publish error'));
        expect((await enviar({organizacao: ORG, municipio_ibge: 1302603})).statusCode).toBe(500);
    });
});
