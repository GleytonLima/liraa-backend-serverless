/* eslint-disable max-len */
const registro = require('./registro');

const linhas = (espiao) => espiao.mock.calls.map(([texto]) => JSON.parse(texto));

describe('registro sem dados pessoais (F-LOG)', () => {
    let log;
    let err;

    beforeEach(() => {
        log = jest.spyOn(console, 'log').mockImplementation(() => {});
        err = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    test('F-LOG-001: info sai como uma linha JSON com nível e evento', () => {
        registro.info('envio.gravado', {id: 'orgaaaa1.BR1302603.2026-01-05.x', quantidade: 2});
        expect(linhas(log)).toEqual([{nivel: 'info', evento: 'envio.gravado', id: 'orgaaaa1.BR1302603.2026-01-05.x', quantidade: 2}]);
        expect(err).not.toHaveBeenCalled();
    });

    test('F-LOG-002: campos com nome de dado pessoal são descartados, também dentro de objetos', () => {
        registro.info('teste', {
            email: 'ana@exemplo.com', nome: 'Ana', usuario: {id: 'sub'}, claims: {}, body: '{}', registro: {},
            headers: {Authorization: 'x'}, organizacao: 'orgaaaa1', dentro: {sub: 'abc', name: 'Ana', ok: 1},
        });
        expect(linhas(log)[0]).toEqual({nivel: 'info', evento: 'teste', organizacao: 'orgaaaa1', dentro: {ok: 1}});
    });

    test('F-LOG-002: e-mail, token e usuário do Google somem dos textos; texto longo é cortado', () => {
        const token = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.assinatura_-x';
        expect(registro.limparTexto(`falhou para ana.maria+x@saude.am.gov.br com ${token} (Google_1234567890)`))
            .toBe('falhou para [e-mail] com [token] ([usuário])');
        const longo = registro.limparTexto('a'.repeat(400));
        expect(longo).toHaveLength(301);
        expect(longo.endsWith('…')).toBe(true);
    });

    test('F-LOG-003: erro sai pelo console.error com tipo, mensagem limpa e só as linhas de código da pilha', () => {
        const e = new TypeError('não achei ana@exemplo.com');
        registro.erro('rota.falha', e, {codigo: 'req-1'});
        expect(log).not.toHaveBeenCalled();
        const [linha] = linhas(err);
        expect(linha).toMatchObject({nivel: 'erro', evento: 'rota.falha', codigo: 'req-1', erro: {tipo: 'TypeError', mensagem: 'não achei [e-mail]'}});
        expect(linha.erro.pilha.length).toBeGreaterThan(0);
        expect(linha.erro.pilha.length).toBeLessThanOrEqual(8);
        linha.erro.pilha.forEach((l) => expect(l.startsWith('at ')).toBe(true));
    });

    test('erro que não é Error (texto lançado) também vira descrição', () => {
        expect(registro.descreverErro('quebrou')).toEqual({tipo: 'string', mensagem: 'quebrou', pilha: []});
        expect(registro.descreverErro(undefined)).toEqual({tipo: 'undefined', mensagem: '', pilha: []});
    });
});
