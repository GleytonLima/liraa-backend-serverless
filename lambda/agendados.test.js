/** Avisos agendados (F-NOT-004): a Lambda a cada 15 minutos. */
jest.mock('./adapters/organizacoes-adapter', () => ({obterOrganizacao: jest.fn()}));
jest.mock('./adapters/avisos-adapter', () => ({
    horario: jest.requireActual('./adapters/avisos-adapter').horario,
    avisosDoHorario: jest.fn(),
    avancarAviso: jest.fn(),
}));
jest.mock('./avisos', () => ({daOrganizacao: jest.fn(), semFalhar: (evento, acao) => acao()}));

const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');
const {handler} = require('./agendados');

describe('agendados.js', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        console.log.mockRestore();
    });

    test('manda os avisos do horário e avança todos; organização que sumiu não recebe', async () => {
        jest.useFakeTimers().setSystemTime(new Date('2027-01-07T12:00:41Z'));
        const a1 = {org: 'orgaaaa1', id: 'a1', titulo: 'T', mensagem: 'M', papeis: ['agente']};
        const a2 = {org: 'orgsumiu', id: 'a2'};
        avisosAdapter.avisosDoHorario.mockResolvedValue([a1, a2]);
        orgs.obterOrganizacao.mockImplementation(async (id) => (id === 'orgaaaa1' ? {id} : null));

        expect(await handler({}, {awsRequestId: 'r1'})).toEqual({avisos: 2});
        expect(avisosAdapter.avisosDoHorario).toHaveBeenCalledWith('2027-01-07T12:00Z');
        expect(avisos.daOrganizacao).toHaveBeenCalledTimes(1);
        expect(avisos.daOrganizacao).toHaveBeenCalledWith('orgaaaa1', a1);
        expect(avisosAdapter.avancarAviso).toHaveBeenCalledTimes(2);
    });
});
