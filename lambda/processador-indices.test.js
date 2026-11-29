const {handler} = require('./processador');
const {inserirDocumento} = require('./adapters/database-adapter');

jest.mock('./adapters/database-adapter', () => ({inserirDocumento: jest.fn()}));

// F-API-001: o app manda os índices dentro de `registro.dados`; o resumo do ciclo precisa deles.
describe('processador: índices no resumo', () => {
    const evento = (registro) => ({
        Records: [{body: JSON.stringify({
            registro,
            dados_recebimento: {dataHora: '2026-11-28T22:54:00.000Z'},
        })}],
    });

    const registroBase = {
        municipio_uf: 'AM',
        municipio_ibge: 1300029,
        municipio_nome: 'Alvarães',
        periodo_inicio: '2026-11-02',
        periodo_fim: '2026-11-06',
    };

    beforeEach(() => jest.clearAllMocks());

    it('lê IIP e IB de registro.dados, como o app envia', async () => {
        await handler(evento({
            ...registroBase,
            dados: {
                iip_aegypti: 1.2, ib_aegypti: 1.7, iip_albopictus: 0, ib_albopictus: 0,
                classificacoes_estrato_iip_aegypti: [{quantidade: 1, percentual: 100, risco: 'Médio'}],
                criadouros_aegypti: [{criadouro: {sigla: 'A1'}, quantidade: 1}],
            },
        }));

        const {resumo} = inserirDocumento.mock.calls[0][0];
        expect(resumo.iip_aegypti).toBe(1.2);
        expect(resumo.ib_aegypti).toBe(1.7);
        expect(resumo.iip_albopictus).toBe(0);
        expect(resumo.aegypti_medio).toBe(1);
    });

    it('envios antigos com índices fora de dados continuam funcionando', async () => {
        await handler(evento({
            ...registroBase,
            iip_aegypti: 3.5,
            ib_aegypti: 4,
            dados: {classificacoes_estrato_iip_aegypti: [], criadouros_aegypti: []},
        }));

        const {resumo} = inserirDocumento.mock.calls[0][0];
        expect(resumo.iip_aegypti).toBe(3.5);
        expect(resumo.ib_aegypti).toBe(4);
    });
});
