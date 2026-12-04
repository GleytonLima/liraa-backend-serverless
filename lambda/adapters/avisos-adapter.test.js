/* eslint-disable max-len */
/** Inscrições de avisos e meses de ciclo (ADR-0020; F-NOT-001, F-NOT-004, F-NOT-005) contra a tabela em memória. */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => require('./tabela-em-memoria').mockLibDynamodb());

const {DynamoDBDocumentClient} = require('@aws-sdk/lib-dynamodb');
const {tabelaEmMemoria} = require('./tabela-em-memoria');
const avisos = require('./avisos-adapter');
const orgs = require('./organizacoes-adapter');
const {ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const ana = {id: 'sub-ana', nome: 'Ana', email: 'ana@saude.co'};
const inscricao = (n = 1) => ({endpoint: `https://fcm.googleapis.com/fcm/send/abc${n}`, keys: {p256dh: 'BPchave', auth: 'segredo'}});

describe('avisos-adapter', () => {
    beforeEach(() => {
        DynamoDBDocumentClient.from.mockReturnValue({send: tabelaEmMemoria().send});
    });

    describe('F-NOT-001: inscrição deste aparelho', () => {
        it('grava as opções e o idioma; cada aparelho é uma inscrição', async () => {
            expect(await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), idioma: 'es', envios: true})).toEqual({entradas: false, envios: true, lembretes: false, idioma: 'es'});
            await avisos.salvarInscricao(ana.id, {inscricao: inscricao(2), lembretes: true});

            const todas = await avisos.inscricoesDe(ana.id);
            expect(todas).toHaveLength(2);
            expect(todas).toEqual(expect.arrayContaining([
                expect.objectContaining({endpoint: inscricao(1).endpoint, chaves: {p256dh: 'BPchave', auth: 'segredo'}, idioma: 'es', envios: true}),
                expect.objectContaining({endpoint: inscricao(2).endpoint, idioma: 'pt', lembretes: true}),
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

        it('endpoint sem https ou chaves faltando: erro da requisição', async () => {
            await expect(avisos.salvarInscricao(ana.id, {inscricao: {endpoint: 'http://x', keys: {p256dh: 'a', auth: 'b'}}, envios: true})).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.salvarInscricao(ana.id, {inscricao: {endpoint: 'https://x'}, envios: true})).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.salvarInscricao(ana.id, {})).rejects.toBeInstanceOf(ErroRequisicao);
        });
    });

    it('F-NOT-005: a exclusão de conta apaga as inscrições de todos os aparelhos', async () => {
        await avisos.salvarInscricao(ana.id, {inscricao: inscricao(1), envios: true});
        await avisos.salvarInscricao(ana.id, {inscricao: inscricao(2), lembretes: true});

        expect(await avisos.apagarInscricoesDoUsuario(ana.id)).toBe(2);
        expect(await avisos.inscricoesDe(ana.id)).toEqual([]);
    });

    describe('F-NOT-004: meses de ciclo', () => {
        it('grava no META e no índice por mês; trocar meses tira os antigos', async () => {
            const org = await orgs.criarOrganizacao({nome: 'SES Manaus'}, ana);

            expect(await avisos.definirCiclos(org.id, [10, 1, 3, 3])).toEqual([1, 3, 10]);
            expect((await orgs.obterOrganizacao(org.id)).ciclos).toEqual([1, 3, 10]);
            expect(await avisos.organizacoesDoCiclo(3)).toEqual([org.id]);

            await avisos.definirCiclos(org.id, [1, 7]);
            expect(await avisos.organizacoesDoCiclo(3)).toEqual([]);
            expect(await avisos.organizacoesDoCiclo(7)).toEqual([org.id]);
            expect((await orgs.obterOrganizacao(org.id)).nome).toBe('SES Manaus');

            await avisos.apagarCiclos(org.id, [1, 7]);
            expect(await avisos.organizacoesDoCiclo(1)).toEqual([]);
        });

        it('mês fora de 1 a 12 ou organização inexistente: erro', async () => {
            await expect(avisos.definirCiclos('orgaaaa1', [13])).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.definirCiclos('orgaaaa1', 'jan')).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(avisos.definirCiclos('orgaaaa1', [1])).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });
    });
});
