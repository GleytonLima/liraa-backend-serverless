/* eslint-disable max-len */
/** Envio dos avisos (ADR-0020; F-NOT-002 a F-NOT-005). */
jest.mock('web-push', () => ({setVapidDetails: jest.fn(), sendNotification: jest.fn()}));
jest.mock('./adapters/organizacoes-adapter', () => ({PAPEIS: ['dono', 'gestor', 'agente'], listarMembros: jest.fn()}));
jest.mock('./adapters/avisos-adapter', () => ({inscricoesDe: jest.fn(), apagarInscricao: jest.fn()}));

const webpush = require('web-push');
const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');

const membros = [
    {sub: 'sub-ana', papel: 'dono'},
    {sub: 'sub-beto', papel: 'gestor'},
    {sub: 'sub-caio', papel: 'agente'},
];
const inscricao = (sub, opcoes, idioma = 'pt') => ({endpoint: `https://push/${sub}`, chaves: {p256dh: 'p', auth: 'a'}, idioma, ...opcoes});
const notificacoes = () => webpush.sendNotification.mock.calls.map(([alvo, carga]) => ({para: alvo.endpoint, ...JSON.parse(carga).notification}));

const envio = {
    organizacao: 'orgaaaa1',
    registro: {municipio_nome: 'Manaus', municipio_uf: 'AM', periodo_inicio: '2026-03-02', tipo: 'LIRAa', dados: {iip_aegypti: 2.34}},
    dados_recebimento: {usuario: {id: 'sub-caio', nome: 'Caio', email: 'caio@saude.co'}},
};

describe('avisos.js', () => {
    let saida;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.VAPID_PUBLICA = 'publica';
        process.env.VAPID_PRIVADA = 'privada';
        orgs.listarMembros.mockResolvedValue(membros);
        webpush.sendNotification.mockResolvedValue({statusCode: 201});
        saida = jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => saida.mockRestore());

    test('F-NOT-002: entrada avisa donos e gestores que ligaram, menos quem entrou', async () => {
        avisosAdapter.inscricoesDe.mockImplementation(async (sub) => ({
            'sub-ana': [inscricao('sub-ana', {entradas: true})],
            'sub-beto': [inscricao('sub-beto', {envios: true})],
            'sub-caio': [inscricao('sub-caio', {entradas: true})],
        })[sub]);

        const contagem = await avisos.entrada({id: 'orgaaaa1', nome: 'SES Manaus'}, {id: 'sub-caio', nome: 'Caio'}, 'agente');

        expect(contagem).toEqual({enviados: 1, falhas: 0, vencidas: 0});
        expect(notificacoes()).toEqual([expect.objectContaining({
            para: 'https://push/sub-ana',
            body: 'Caio entrou em SES Manaus como agente.',
            tag: 'entrada-orgaaaa1',
            data: {onActionClick: {default: {operation: 'navigateLastFocusedOrOpen', url: '/organizacoes/orgaaaa1'}}},
        })]);
        expect(webpush.setVapidDetails).toHaveBeenCalledWith('https://liraa.maolabs.com.br', 'publica', 'privada');
        expect(webpush.sendNotification.mock.calls[0][2]).toEqual({TTL: 86400, urgency: 'high', timeout: 5000});
    });

    test('F-NOT-003: envio novo no idioma de cada aparelho, sem avisar quem enviou', async () => {
        avisosAdapter.inscricoesDe.mockImplementation(async (sub) => ({
            'sub-ana': [inscricao('sub-ana', {envios: true}), inscricao('sub-ana-pc', {envios: true}, 'en')],
            'sub-beto': [inscricao('sub-beto', {envios: true}, 'es')],
            'sub-caio': [inscricao('sub-caio', {envios: true})],
        })[sub]);

        await avisos.envioNovo(envio);

        expect(notificacoes().map((n) => n.body)).toEqual([
            'Manaus – AM: LIRAa de março de 2026 recebido. IIP 2,3%.',
            'Manaus – AM: LIRAa for March 2026 received. HII 2.3%.',
            'Manaus – AM: LIRAa de marzo de 2026 recibido. IIP 2,3%.',
        ]);
        expect(notificacoes().every((n) => n.tag === 'envio-orgaaaa1' && n.renotify)).toBe(true);
        expect(avisosAdapter.inscricoesDe).not.toHaveBeenCalledWith('sub-caio');
    });

    test('F-NOT-003: LIA e envio sem UF', async () => {
        avisosAdapter.inscricoesDe.mockImplementation(async (sub) => (sub === 'sub-ana' ? [inscricao('sub-ana', {envios: true})] : []));

        await avisos.envioNovo({...envio, registro: {...envio.registro, tipo: 'lia', municipio_uf: '', dados: {iip_aegypti: 0}}});

        expect(notificacoes()[0]).toEqual(expect.objectContaining({title: 'LIA recebido', body: 'Manaus: LIA de março de 2026 recebido. IIP 0%.'}));
    });

    test('F-NOT-004: aviso da organização vai aos papéis marcados, como foi escrito, inclusive a quem escreveu', async () => {
        avisosAdapter.inscricoesDe.mockImplementation(async (sub) => [inscricao(sub, {organizacao: sub !== 'sub-beto'}, 'en')]);

        await avisos.daOrganizacao('orgaaaa1', {id: 'a1', titulo: 'Reunião', mensagem: 'Sexta, 9h.', papeis: ['dono', 'agente']});

        expect(notificacoes().map((n) => [n.para, n.title, n.body, n.tag])).toEqual([
            ['https://push/sub-ana', 'Reunião', 'Sexta, 9h.', 'aviso-a1'],
            ['https://push/sub-caio', 'Reunião', 'Sexta, 9h.', 'aviso-a1'],
        ]);
    });

    test('F-NOT-005: inscrição vencida (410) é apagada; outra falha só conta', async () => {
        avisosAdapter.inscricoesDe.mockImplementation(async (sub) => [inscricao(sub, {organizacao: true})]);
        webpush.sendNotification
            .mockRejectedValueOnce(Object.assign(new Error('Gone'), {statusCode: 410}))
            .mockRejectedValueOnce(Object.assign(new Error('Erro'), {statusCode: 500}));

        const contagem = await avisos.daOrganizacao('orgaaaa1', {id: 'a1', titulo: 'T', mensagem: 'M', papeis: ['dono', 'gestor', 'agente']});

        expect(contagem).toEqual({enviados: 1, falhas: 1, vencidas: 1});
        expect(avisosAdapter.apagarInscricao).toHaveBeenCalledWith('sub-ana', 'https://push/sub-ana');
        const linha = saida.mock.calls.map((c) => c[0]).join('\n');
        expect(linha).toContain('"evento":"avisos.enviados"');
        expect(linha).not.toContain('https://push');
    });

    test('sem chaves VAPID, nada é enviado', async () => {
        delete process.env.VAPID_PRIVADA;

        expect(await avisos.daOrganizacao('orgaaaa1', {id: 'a1', titulo: 'T', mensagem: 'M', papeis: ['dono', 'gestor', 'agente']})).toEqual({enviados: 0, falhas: 0, vencidas: 0});
        expect(orgs.listarMembros).not.toHaveBeenCalled();
    });

    test('semFalhar: a falha vai para o registro e não sobe', async () => {
        const erros = jest.spyOn(console, 'error').mockImplementation(() => {});

        expect(await avisos.semFalhar('envio', async () => {
            throw new Error('sem rede');
        })).toBeUndefined();
        expect(erros.mock.calls[0][0]).toContain('"evento":"avisos.falha"');
        erros.mockRestore();
    });

    test('mês e índice no idioma', () => {
        expect(avisos.nomeDoMes(10, 'es')).toBe('octubre');
        expect(avisos.nomeDoMes(1, 'en', 2027)).toBe('January 2027');
        expect(avisos.formatarIip('4.06', 'pt')).toBe('4,1');
    });
});
