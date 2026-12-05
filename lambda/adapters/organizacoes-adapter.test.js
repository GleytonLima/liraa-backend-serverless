/* eslint-disable max-len */
/** Organizações, membros e convites (ADR-0018; F-ORG-001 a F-ORG-006) contra a tabela em memória. */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => require('./tabela-em-memoria').mockLibDynamodb());

const {DynamoDBDocumentClient} = require('@aws-sdk/lib-dynamodb');
const {tabelaEmMemoria} = require('./tabela-em-memoria');
const orgs = require('./organizacoes-adapter');
const {inserirDocumento} = require('./database-adapter');
const {ErroConflito, ErroNaoEncontrado, ErroRequisicao} = require('../erros');

const ana = {id: 'sub-ana', nome: 'Ana', email: 'ana@saude.co'};
const beto = {id: 'sub-beto', nome: 'Beto', email: 'beto@saude.co'};
const caio = {id: 'sub-caio', nome: 'Caio', email: 'caio@saude.co'};

describe('organizacoes-adapter', () => {
    let tabela;

    beforeEach(() => {
        tabela = tabelaEmMemoria();
        DynamoDBDocumentClient.from.mockReturnValue({send: tabela.send});
    });

    describe('F-ORG-001: criar', () => {
        it('quem cria vira dona e a organização aparece na lista dela', async () => {
            const org = await orgs.criarOrganizacao({nome: '  SES   Colômbia (treino) ', pais: 'co', treinamento: true}, ana);

            expect(org).toEqual(expect.objectContaining({nome: 'SES Colômbia (treino)', pais: 'CO', treinamento: true, papel: 'dono'}));
            expect(org.id).toMatch(/^[a-z0-9]{8}$/);
            expect(await orgs.listarDoUsuario(ana.id)).toEqual([expect.objectContaining({id: org.id, papel: 'dono'})]);
            expect(await orgs.listarDoUsuario(beto.id)).toEqual([]);
        });

        it('nome curto ou país inválido: erro da requisição', async () => {
            await expect(orgs.criarOrganizacao({nome: 'ab'}, ana)).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(orgs.criarOrganizacao({nome: 'Org', pais: 'COL'}, ana)).rejects.toBeInstanceOf(ErroRequisicao);
        });

        it(`no máximo ${orgs.LIMITE_ORGANIZACOES_COMO_DONO} organizações como dono`, async () => {
            for (let i = 0; i < orgs.LIMITE_ORGANIZACOES_COMO_DONO; i++) {
                await orgs.criarOrganizacao({nome: `Org ${i}`}, ana);
            }
            await expect(orgs.criarOrganizacao({nome: 'Mais uma'}, ana)).rejects.toBeInstanceOf(ErroConflito);
        });

        it('renomeia', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Antigo'}, ana);
            await orgs.renomearOrganizacao(id, 'Novo nome');
            expect((await orgs.obterOrganizacao(id)).nome).toBe('Novo nome');
            await expect(orgs.renomearOrganizacao('naoexis1', 'X y z')).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });

        it('id fora do formato é erro da requisição', async () => {
            await expect(orgs.obterOrganizacao('../x')).rejects.toBeInstanceOf(ErroRequisicao);
        });
    });

    describe('F-ORG-003: convites', () => {
        it('o convite dá entrada com o papel dele; quem já é membro fica como está', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'SES Antioquia'}, ana);
            const convite = await orgs.criarConvite(id, 'agente', ana.id);

            expect(await orgs.obterConvite(convite.codigo)).toEqual(expect.objectContaining({org: id, nome: 'SES Antioquia', papel: 'agente'}));
            expect((await orgs.aceitarConvite(convite.codigo, beto)).papel).toBe('agente');
            expect((await orgs.obterMembro(id, beto.id)).papel).toBe('agente');
            expect((await orgs.aceitarConvite(convite.codigo, ana)).papel).toBe('dono');
            expect(await orgs.listarConvites(id)).toEqual([expect.objectContaining({codigo: convite.codigo})]);
        });

        it('revogado, vencido ou com código estranho: não encontrado', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Org'}, ana);
            const convite = await orgs.criarConvite(id, 'gestor', ana.id);
            await orgs.revogarConvite(id, convite.codigo);
            await expect(orgs.aceitarConvite(convite.codigo, beto)).rejects.toBeInstanceOf(ErroNaoEncontrado);

            const vencido = await orgs.criarConvite(id, 'gestor', ana.id);
            tabela.itens.get(`CONVITE#${vencido.codigo}|META`).expiraEm = '2020-01-01T00:00:00.000Z';
            await expect(orgs.obterConvite(vencido.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
            await expect(orgs.obterConvite('x')).rejects.toBeInstanceOf(ErroNaoEncontrado);
            await expect(orgs.revogarConvite('outraorg', vencido.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });

        it('papel inválido: erro da requisição', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Org'}, ana);
            await expect(orgs.criarConvite(id, 'chefe', ana.id)).rejects.toBeInstanceOf(ErroRequisicao);
        });

        it('quem sai deixa de valer os convites que criou; os dos outros continuam', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Org'}, ana);
            await orgs.aceitarConvite((await orgs.criarConvite(id, 'gestor', ana.id)).codigo, beto);
            const doBeto = await orgs.criarConvite(id, 'agente', beto.id);
            const daAna = await orgs.criarConvite(id, 'agente', ana.id);

            await orgs.removerMembro(id, beto.id);

            await expect(orgs.aceitarConvite(doBeto.codigo, caio)).rejects.toBeInstanceOf(ErroNaoEncontrado);
            const codigos = (await orgs.listarConvites(id)).map((c) => c.codigo);
            expect(codigos).toContain(daAna.codigo);
            expect(codigos).not.toContain(doBeto.codigo);
        });

        it('com papel menor, ficam só os convites que o papel novo poderia criar', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Org'}, ana);
            await orgs.aceitarConvite((await orgs.criarConvite(id, 'dono', ana.id)).codigo, beto);
            const dono = await orgs.criarConvite(id, 'dono', beto.id);
            const gestor = await orgs.criarConvite(id, 'gestor', beto.id);
            const agente = await orgs.criarConvite(id, 'agente', beto.id);

            await orgs.definirPapel(id, beto.id, 'gestor');
            await expect(orgs.obterConvite(dono.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
            expect((await orgs.obterConvite(gestor.codigo)).papel).toBe('gestor');

            await orgs.definirPapel(id, beto.id, 'agente');
            await expect(orgs.obterConvite(gestor.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
            await expect(orgs.obterConvite(agente.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });

        it('exclusão de conta também revoga os convites da pessoa', async () => {
            const {id} = await orgs.criarOrganizacao({nome: 'Org'}, ana);
            await orgs.aceitarConvite((await orgs.criarConvite(id, 'gestor', ana.id)).codigo, beto);
            const doBeto = await orgs.criarConvite(id, 'agente', beto.id);

            await orgs.sairDeTodas(beto.id);

            await expect(orgs.obterConvite(doBeto.codigo)).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });
    });

    describe('F-ORG-004: membros e o último dono', () => {
        let id;
        beforeEach(async () => {
            ({id} = await orgs.criarOrganizacao({nome: 'SES'}, ana));
            const convite = await orgs.criarConvite(id, 'gestor', ana.id);
            await orgs.aceitarConvite(convite.codigo, beto);
        });

        it('o único dono não deixa de ser dono nem sai', async () => {
            await expect(orgs.definirPapel(id, ana.id, 'gestor')).rejects.toBeInstanceOf(ErroConflito);
            await expect(orgs.removerMembro(id, ana.id)).rejects.toBeInstanceOf(ErroConflito);
        });

        it('com dois donos, um pode sair (férias, afastamento)', async () => {
            await orgs.definirPapel(id, beto.id, 'dono');
            expect((await orgs.listarDoUsuario(beto.id))[0].papel).toBe('dono');
            await orgs.removerMembro(id, ana.id);
            expect(await orgs.listarDoUsuario(ana.id)).toEqual([]);
            expect((await orgs.listarMembros(id)).map((m) => m.sub)).toEqual([beto.id]);
        });

        it('dois donos saindo ao mesmo tempo: o segundo recebe conflito e a organização fica com dono', async () => {
            await orgs.definirPapel(id, beto.id, 'dono');
            // A Ana deixa de ser dona entre a leitura da lista e a gravação do Beto.
            const original = tabela.send.getMockImplementation();
            tabela.send.mockImplementation(async (comando) => {
                if (comando.tipo === 'transact') {
                    tabela.itens.get(`ORG#${id}|MEMBRO#${ana.id}`).papel = 'gestor';
                }
                return original(comando);
            });

            await expect(orgs.definirPapel(id, beto.id, 'agente')).rejects.toBeInstanceOf(ErroConflito);
            expect((await orgs.obterMembro(id, beto.id)).papel).toBe('dono');
        });

        it('membro inexistente: não encontrado', async () => {
            await expect(orgs.definirPapel(id, caio.id, 'agente')).rejects.toBeInstanceOf(ErroNaoEncontrado);
            await expect(orgs.removerMembro(id, caio.id)).rejects.toBeInstanceOf(ErroNaoEncontrado);
        });
    });

    describe('F-ORG-005 e F-ORG-006: apagar organização e exclusão de conta', () => {
        it('apagar a organização leva envios, membros e convites, e não toca a outra', async () => {
            const a = await orgs.criarOrganizacao({nome: 'Org A'}, ana);
            const b = await orgs.criarOrganizacao({nome: 'Org B'}, ana);
            const convite = await orgs.criarConvite(a.id, 'agente', ana.id);
            await orgs.aceitarConvite(convite.codigo, beto);
            const registro = {municipio_ibge: 1302603, municipio_uf: 'AM', periodo_inicio: '2026-01-01', dados: {}};
            await inserirDocumento({organizacao: a.id, registro, resumo: {}});
            await inserirDocumento({organizacao: b.id, registro, resumo: {}});

            await orgs.apagarOrganizacao(a.id);

            const chaves = [...tabela.itens.keys()];
            expect(chaves.filter((k) => k.includes(a.id))).toEqual([]);
            expect(chaves.filter((k) => k.startsWith('CONVITE#'))).toEqual([]);
            expect(chaves.filter((k) => k.startsWith(`ORG#${b.id}#MUN#`)).length).toBe(1);
            expect(await orgs.listarDoUsuario(beto.id)).toEqual([]);
        });

        it('membros e o registro da organização são os últimos a sair', async () => {
            const a = await orgs.criarOrganizacao({nome: 'Org A'}, ana);
            const registro = {municipio_ibge: 1302603, municipio_uf: 'AM', periodo_inicio: '2026-01-01', dados: {}};
            await inserirDocumento({organizacao: a.id, registro, resumo: {}});
            tabela.send.mockClear();

            await orgs.apagarOrganizacao(a.id);

            const apagadas = tabela.send.mock.calls.filter(([c]) => c.tipo === 'delete').map(([c]) => `${c.input.Key.PK}|${c.input.Key.SK}`);
            expect(apagadas.slice(-3)).toEqual([`USUARIO#${ana.id}|ORG#${a.id}`, `ORG#${a.id}|MEMBRO#${ana.id}`, `ORG#${a.id}|META`]);
        });

        it('lista onde a pessoa é a única dona e, sem bloqueio, tira a pessoa de todas', async () => {
            const sozinha = await orgs.criarOrganizacao({nome: 'Só da Ana'}, ana);
            const dividida = await orgs.criarOrganizacao({nome: 'Dividida'}, beto);
            const convite = await orgs.criarConvite(dividida.id, 'dono', beto.id);
            await orgs.aceitarConvite(convite.codigo, ana);

            expect(await orgs.organizacoesComoUnicoDono(ana.id)).toEqual([{id: sozinha.id, nome: 'Só da Ana'}]);
            expect(await orgs.organizacoesComoUnicoDono(caio.id)).toEqual([]);

            expect(await orgs.sairDeTodas(ana.id)).toBe(2);
            expect(await orgs.listarDoUsuario(ana.id)).toEqual([]);
            expect(await orgs.obterMembro(dividida.id, ana.id)).toBeNull();
        });
    });
});
