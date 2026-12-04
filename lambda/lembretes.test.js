/** Lembrete de ciclo (F-NOT-004). */
jest.mock('./adapters/organizacoes-adapter', () => ({obterOrganizacao: jest.fn()}));
jest.mock('./adapters/avisos-adapter', () => ({organizacoesDoCiclo: jest.fn()}));
jest.mock('./avisos', () => ({lembrete: jest.fn(), semFalhar: (evento, acao) => acao()}));

const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');
const {handler, mesQueComeca} = require('./lembretes');

describe('lembretes.js', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        console.log.mockRestore();
    });

    test('7 dias antes do dia 1, pela data (fevereiro comum e bissexto, virada do ano)', () => {
        expect(mesQueComeca(new Date('2027-02-22T12:00:00Z'))).toBe(3);
        expect(mesQueComeca(new Date('2028-02-23T12:00:00Z'))).toBe(3);
        expect(mesQueComeca(new Date('2026-12-25T12:00:00Z'))).toBe(1);
        expect(mesQueComeca(new Date('2027-02-21T12:00:00Z'))).toBeNull();
    });

    test('avisa as organizações que marcaram o mês', async () => {
        jest.useFakeTimers().setSystemTime(new Date('2027-02-22T12:00:00Z'));
        avisosAdapter.organizacoesDoCiclo.mockResolvedValue(['orgaaaa1', 'orgsumiu']);
        orgs.obterOrganizacao.mockImplementation(async (id) => (id === 'orgaaaa1' ? {id, nome: 'SES'} : null));

        expect(await handler({}, {awsRequestId: 'r1'})).toEqual({organizacoes: 2});
        expect(avisosAdapter.organizacoesDoCiclo).toHaveBeenCalledWith(3);
        expect(avisos.lembrete).toHaveBeenCalledTimes(1);
        expect(avisos.lembrete).toHaveBeenCalledWith({id: 'orgaaaa1', nome: 'SES'}, 3);
    });

    test('fora da data, não consulta nada', async () => {
        jest.useFakeTimers().setSystemTime(new Date('2027-02-10T12:00:00Z'));

        expect(await handler({}, {})).toEqual({organizacoes: 0});
        expect(avisosAdapter.organizacoesDoCiclo).not.toHaveBeenCalled();
    });
});
