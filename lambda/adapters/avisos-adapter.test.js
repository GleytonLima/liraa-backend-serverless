/* eslint-disable max-len */
/** Inscrições de avisos e avisos agendados (ADR-0020; F-NOT-001, F-NOT-004, F-NOT-005) contra a tabela em memória. */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => require('./tabela-em-memoria').mockLibDynamodb());

const {DynamoDBDocumentClient} = require('@aws-sdk/lib-dynamodb');
const {tabelaEmMemoria} = require('./tabela-em-memoria');
const avisos = require('./avisos-adapter');
const orgs = require('./organizacoes-adapter');
const {ErroLimite, ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const ana = {id: 'sub-ana', nome: 'Ana', email: 'ana@saude.co'};
const inscricao = (n = 1) => ({endpoint: `https://fcm.googleapis.com/fcm/send/abc${n}`, keys: {p256dh: 'BPchave', auth: 'segredo'}});

describe('avisos-adapter', () => {
    beforeEach(() => {
        DynamoDBDocumentClient.from.mockReturnValue({send: tabelaEmMemoria().send});
    });

    describe('F-NOT-001: inscrição deste aparelho', () => {
        it('grava as opções e o idioma; cada aparelho é uma inscrição', async () => {
            expect(await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), idioma: 'es', envios: true})).toEqual({entradas: false, envios: true, organizacao: false, idioma: 'es'});
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(2), organizacao: true});

            const todas = await avisos.inscricoesDe(ana.id);
            expect(todas).toHaveLength(2);
            expect(todas).toEqual(expect.arrayContaining([
                expect.objectContaining({endpoint: inscricao(1).endpoint, chaves: {p256dh: 'BPchave', auth: 'segredo'}, idioma: 'es', envios: true}),
                expect.objectContaining({endpoint: inscricao(2).endpoint, idioma: 'pt', organizacao: true}),
            ]));
        });

        it('salvar de novo o mesmo aparelho atualiza, não duplica', async () => {
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), envios: true});
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), entradas: true, idioma: 'en'});

            expect(await avisos.inscricoesDe(ana.id)).toEqual([expect.objectContaining({entradas: true, envios: false, idioma: 'en'})]);
        });

        it('desligar as três opções apaga a inscrição; apagar direto também', async () => {
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), envios: true});
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1)});
            expect(await avisos.inscricoesDe(ana.id)).toEqual([]);

            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(2), envios: true});
            await avisos.apagarInscricao(ana.id, inscricao(2).endpoint);
            expect(await avisos.inscricoesDe(ana.id)).toEqual([]);
        });

        it('F-NOT-007: no máximo 10 aparelhos; o 11º apaga o mais antigo; atualizar não conta', async () => {
            jest.useFakeTimers({now: new Date('2026-12-04T10:00:00Z')});
            try {
                for (let n = 1; n <= avisos.MAX_APARELHOS; n++) {
                    jest.setSystemTime(new Date(Date.UTC(2026, 11, 4, 10, n)));
                    await avisos.salvarInscricao(ana.id, {inscricao: inscricao(n), envios: true});
                }
                await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), organizacao: true});
                expect(await avisos.inscricoesDe(ana.id)).toHaveLength(10);

                await avisos.salvarInscricao(ana.id, {inscricao: inscricao(11), envios: true});
                const endpoints = (await avisos.inscricoesDe(ana.id)).map((i) => i.endpoint);
                expect(endpoints).toHaveLength(10);
                expect(endpoints).toContain(inscricao(11).endpoint);
                expect(endpoints).not.toContain(inscricao(1).endpoint);
            } finally {
                jest.useRealTimers();
            }
        });

        it('endpoint sem https ou chaves faltando: erro da requisição', async () => {
            await expect(avisos.salvarInscricao(ana.id, {inscricao: {endpoint: 'http://x', keys: {p256dh: 'a', auth: 'b'}}, envios: true})).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.salvarInscricao(ana.id, {inscricao: {endpoint: 'https://x'}, envios: true})).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.salvarInscricao(ana.id, {})).rejects.toBeInstanceOf(ErroRequisicao);
        });

        it('aceita só os serviços de push dos navegadores', async () => {
            const keys = {p256dh: 'a', auth: 'b'};
            const salvar = (endpoint) => avisos.salvarInscricao(ana.id, {inscricao: {endpoint, keys}, envios: true});
            for (const ok of ['https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/a',
                'https://wns2-bn3p.notify.windows.com/w/?token=a', 'https://web.push.apple.com/a']) {
                await expect(salvar(ok)).resolves.toEqual(expect.objectContaining({envios: true}));
            }
            for (const nao of ['https://exemplo.com/a', 'https://fcm.googleapis.com.exemplo.com/a',
                'https://fcm.googleapis.com:8443/a', 'https://u@fcm.googleapis.com/a']) {
                await expect(salvar(nao)).rejects.toBeInstanceOf(ErroRequisicao);
            }
        });
    });

    it('F-NOT-005: a exclusão de conta apaga as inscrições de todos os aparelhos', async () => {
        await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), envios: true});
        await avisos.salvarInscricao(ana.id, {inscricao: inscricao(2), organizacao: true});

        expect(await avisos.apagarInscricoesDoUsuario(ana.id)).toBe(2);
        expect(await avisos.inscricoesDe(ana.id)).toEqual([]);
    });

    describe('F-NOT-004: avisos agendados', () => {
        const agora = new Date('2026-12-04T12:07:00Z');
        const base = {titulo: 'Reunião', mensagem: 'Sexta, 9h, na sede.', papeis: ['agente', 'agente', 'gestor']};

        it('horário de 15 em 15 minutos, em UTC', () => {
            expect(avisos.horario(new Date('2026-12-04T12:07:59.999Z'))).toBe('2026-12-04T12:00Z');
            expect(avisos.horario(new Date('2026-12-04T12:45:00Z'))).toBe('2026-12-04T12:45Z');
        });

        it('confere título, mensagem, papéis, horário e repetição', () => {
            expect(avisos.validarAviso(base, agora)).toEqual({titulo: 'Reunião', mensagem: 'Sexta, 9h, na sede.', papeis: ['agente', 'gestor'], quando: null, repeticao: 'nao'});
            const ok = avisos.validarAviso({...base, quando: '2026-12-05T09:15:00Z', repeticao: 'mensal'}, agora);
            expect(ok.quando.toISOString()).toBe('2026-12-05T09:15:00.000Z');
            const erros = [
                {...base, titulo: 'x'.repeat(61)},
                {...base, mensagem: ''},
                {...base, papeis: ['chefe']},
                {...base, quando: '2026-12-05T09:10:00Z'},
                {...base, quando: '2026-12-04T12:00:00Z'},
                {...base, quando: '2028-01-01T00:00:00Z'},
                {...base, repeticao: 'semanal'},
                {...base, quando: '2026-12-05T09:15:00Z', repeticao: 'diario'},
            ];
            for (const dados of erros) {
                expect(() => avisos.validarAviso(dados, agora)).toThrow(ErroRequisicao);
            }
        });

        it('próximo envio: semanal +7 dias; mensal no mesmo dia ou no último do mês', () => {
            const d = (iso) => new Date(iso);
            expect(avisos.proximaData(d('2026-12-03T12:00:00Z'), 'semanal', 3).toISOString()).toBe('2026-12-10T12:00:00.000Z');
            expect(avisos.proximaData(d('2027-03-31T12:00:00Z'), 'mensal', 31).toISOString()).toBe('2027-04-30T12:00:00.000Z');
            expect(avisos.proximaData(d('2027-04-30T12:00:00Z'), 'mensal', 31).toISOString()).toBe('2027-05-31T12:00:00.000Z');
            expect(avisos.proximaData(d('2026-12-15T12:00:00Z'), 'mensal', 15).toISOString()).toBe('2027-01-15T12:00:00.000Z');
            expect(avisos.proximaData(d('2026-12-15T12:00:00Z'), 'nao', 15)).toBeNull();
        });

        it('agenda, acha pelo horário, avança o que repete e apaga o que não repete', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);
            const semanal = await avisos.agendarAviso(org.id, avisos.validarAviso({...base, quando: '2027-01-07T12:00:00Z', repeticao: 'semanal'}, agora), ana);
            const unico = await avisos.agendarAviso(org.id, avisos.validarAviso({...base, titulo: 'Prazo', quando: '2027-01-07T12:00:00Z'}, agora), ana);
            expect(semanal).toEqual(expect.objectContaining({proximo: '2027-01-07T12:00:00.000Z', dia: 7, criadoPor: {sub: ana.id, nome: 'Ana'}}));
            expect((await avisos.listarAvisos(org.id)).map((a) => a.titulo).sort()).toEqual(['Prazo', 'Reunião']);

            const doHorario = await avisos.avisosDoHorario('2027-01-07T12:00Z');
            expect(doHorario.map((a) => a.id).sort()).toEqual([semanal.id, unico.id].sort());
            for (const aviso of doHorario) {
                await avisos.avancarAviso(aviso);
            }
            expect(await avisos.avisosDoHorario('2027-01-07T12:00Z')).toEqual([]);
            expect(await avisos.listarAvisos(org.id)).toEqual([expect.objectContaining({id: semanal.id, proximo: '2027-01-14T12:00:00.000Z'})]);
            expect((await avisos.avisosDoHorario('2027-01-14T12:00Z')).map((a) => a.id)).toEqual([semanal.id]);
        });

        it('exclusão da conta tira o nome de quem criou; o aviso continua', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);
            await avisos.agendarAviso(org.id, avisos.validarAviso({...base, quando: '2027-01-07T12:00:00Z'}, agora), ana);
            expect(await avisos.anonimizarAutor(org.id, ana.id)).toBe(1);
            const [aviso] = await avisos.listarAvisos(org.id);
            expect(aviso.criadoPor).toEqual({anonimizado: true});
            expect(aviso.titulo).toBe('Reunião');
        });

        it('cancelar tira da lista e do horário; excluir a organização apaga todos', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);
            const um = await avisos.agendarAviso(org.id, avisos.validarAviso({...base, quando: '2027-01-07T12:00:00Z'}, agora), ana);
            await avisos.agendarAviso(org.id, avisos.validarAviso({...base, quando: '2027-01-08T12:00:00Z'}, agora), ana);
            await avisos.cancelarAviso(org.id, um.id);
            expect(await avisos.avisosDoHorario('2027-01-07T12:00Z')).toEqual([]);
            await expect(avisos.cancelarAviso(org.id, um.id)).rejects.toBeInstanceOf(ErroNaoEncontrado);
            expect(await avisos.apagarAvisosDaOrganizacao(org.id)).toBe(1);
            expect(await avisos.avisosDoHorario('2027-01-08T12:00Z')).toEqual([]);
        });

        it('F-NOT-007: "Enviar agora" no máximo 5 em 24 horas, em janela que corre', async () => {
            const org = 'org-limite';
            const h = (hora) => new Date(`2026-12-04T${hora}:00Z`);
            for (const hora of ['08:00', '09:00', '10:00', '10:30', '10:45']) {
                await avisos.reservarEnvioAgora(org, h(hora));
            }
            const erro = await avisos.reservarEnvioAgora(org, h('11:00')).catch((e) => e);
            expect(erro).toBeInstanceOf(ErroLimite);
            expect(erro.statusCode).toBe(429);
            expect(erro.extra).toEqual({liberaEm: '2026-12-05T08:00:00.000Z'});

            await avisos.reservarEnvioAgora(org, new Date('2026-12-05T08:00:00Z'));
            await expect(avisos.reservarEnvioAgora(org, new Date('2026-12-05T08:30:00Z'))).rejects.toBeInstanceOf(ErroLimite);
            await avisos.reservarEnvioAgora('outra-org', h('11:00'));
        });

        it('F-NOT-007: excluir a organização apaga o limite do "Enviar agora"', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);
            for (let i = 0; i < avisos.MAX_AGORA; i++) {
                await avisos.reservarEnvioAgora(org.id);
            }
            await avisos.apagarAvisosDaOrganizacao(org.id);
            await expect(avisos.reservarEnvioAgora(org.id)).resolves.toBeUndefined();
        });

        it('no máximo 20 agendados por organização', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);
            const aviso = avisos.validarAviso({...base, quando: '2027-01-07T12:00:00Z'}, agora);
            for (let i = 0; i < avisos.MAX_AGENDADOS; i++) {
                await avisos.agendarAviso(org.id, aviso, ana);
            }
            await expect(avisos.agendarAviso(org.id, aviso, ana)).rejects.toBeInstanceOf(ErroRequisicao);
        });
    });
});
