/* eslint-disable max-len */
/**
 * Testes do adaptador dos envios (spec F-API-001 a F-API-003, ADR-0018) contra a tabela em memória.
 */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => require('./tabela-em-memoria').mockLibDynamodb());

const {DynamoDBDocumentClient} = require('@aws-sdk/lib-dynamodb');
const {tabelaEmMemoria} = require('./tabela-em-memoria');
const {
    inserirDocumento,
    listarLevantamentos,
    deletarLevantamento,
    anonimizarEnviosDoUsuario,
    chavesDoId,
    ErroRequisicao,
} = require('./database-adapter');

const ORG = 'orgaaaa1';
const OUTRA = 'orgbbbb2';

const envio = (ibge, uf, periodo, extra = {}) => ({
    organizacao: ORG,
    registro: {
        municipio_ibge: ibge,
        municipio_uf: uf,
        municipio_nome: `Município ${ibge}`,
        periodo_inicio: periodo,
        periodo_fim: periodo,
        dados: {iip_aegypti: 1},
    },
    dados_recebimento: {dataHora: '2026-11-28T10:00:00.000Z', usuario: {id: 'u1', nome: 'Ana', email: 'a@b.c'}},
    resumo: {iip_aegypti: 1, periodo_inicio: `${periodo}T00:00:00.000Z`},
    ...extra,
});

describe('database-adapter (DynamoDB)', () => {
    let tabela;

    beforeEach(() => {
        tabela = tabelaEmMemoria();
        DynamoDBDocumentClient.from.mockReturnValue({send: tabela.send});
        process.env.TABELA_LEVANTAMENTOS = 'liraa-levantamentos';
    });

    describe('F-API-001: gravar envio', () => {
        it('grava o envio com as chaves da organização e do território e devolve o id', async () => {
            const id = await inserirDocumento(envio(1302603, 'AM', '2026-03-02'));

            expect(id).toMatch(/^orgaaaa1\.BR1302603\.2026-03-02\.[0-9a-f-]{36}$/);
            const item = [...tabela.itens.values()].find((i) => i.PK === `ORG#${ORG}#MUN#BR1302603`);
            expect(item.SK).toMatch(/^ENVIO#2026-03-02#/);
            expect(item.GSI1PK).toBe(`ORG#${ORG}#REG#BR13`);
            expect(item.GSI2PK).toBe(`ORG#${ORG}#ANO#BR#2026`);
            expect(item.GSI1SK).toBe('2026-03-02#BR1302603');
            expect(item.territorio).toEqual({pais: 'BR', regiao: 'BR13', municipio: 'BR1302603'});
            expect(item._id).toBe(id);
        });

        it('fora do Brasil usa o território do validador', async () => {
            const territorio = {pais: 'HN', regiao: 'HN08', municipio: 'HN0801'};
            const id = await inserirDocumento(envio(undefined, 'Francisco Morazán', '2026-03-02', {territorio}));

            expect(id).toMatch(/^orgaaaa1\.HN0801\.2026-03-02\./);
            expect(tabela.itens.get(`ORG#${ORG}#MAPA#HN#2026|HN0801`)._id).toBe(id);
        });

        it('a mesma mensagem entregue de novo não grava o envio duas vezes', async () => {
            const idLote = '6cb21958-278c-467b-88a0-f4ee6feca250';
            const mensagem = envio(1302603, 'AM', '2026-03-02', {dados_recebimento: {idLote}});
            const id = await inserirDocumento(mensagem);

            expect(id).toBe(`orgaaaa1.BR1302603.2026-03-02.${idLote}`);
            expect(await inserirDocumento(mensagem)).toBeNull();
            expect([...tabela.itens.values()].filter((i) => i.SK?.startsWith('ENVIO#'))).toHaveLength(1);
        });

        it('envio sem organização é recusado', async () => {
            await expect(inserirDocumento(envio(1302603, 'AM', '2026-03-02', {organizacao: undefined})))
                .rejects.toBeInstanceOf(ErroRequisicao);
        });

        it('mapa do ano fica com o envio mais recente, mesmo gravado fora de ordem', async () => {
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));
            await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));

            const mapa = tabela.itens.get(`ORG#${ORG}#MAPA#BR#2026|BR1302603`);
            expect(mapa._id).toBe(novo);
            expect(mapa.periodo_inicio).toBe('2026-10-01');
        });

        it('erro do banco que não é a condição do mapa é repassado', async () => {
            tabela.send.mockRejectedValueOnce(new Error('falhou'));
            await expect(inserirDocumento(envio(1302603, 'AM', '2026-01-01'))).rejects.toThrow('falhou');
        });
    });

    describe('F-API-002: listar com cursor', () => {
        beforeEach(async () => {
            for (const [ibge, uf, periodo] of [
                [1302603, 'AM', '2026-01-10'],
                [1302603, 'AM', '2026-05-10'],
                [1300029, 'AM', '2026-03-10'],
                [3550308, 'SP', '2026-02-10'],
                [3550308, 'SP', '2025-07-10'],
            ]) {
                await inserirDocumento(envio(ibge, uf, periodo));
            }
            // Mesmo município em outra organização: não pode aparecer
            await inserirDocumento(envio(1302603, 'AM', '2026-06-01', {organizacao: OUTRA}));
        });

        const todasAsPaginas = async (filtro, opcoes) => {
            const paginas = [];
            let cursor;
            do {
                const r = await listarLevantamentos({org: ORG, ...filtro}, {...opcoes, cursor});
                paginas.push(r.data.map((d) => `${d.registro.municipio_ibge}:${d.registro.periodo_inicio}`));
                cursor = r.cursor;
            } while (cursor);
            return paginas;
        };

        it('limite 2 e 5 envios em 2025 e 2026: páginas de 2, 2 e 1, só da organização', async () => {
            const paginas = await todasAsPaginas({pais: 'BR', periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {limit: 2});
            expect(paginas.map((p) => p.length)).toEqual([2, 2, 1]);
            expect(paginas.flat()).toEqual([
                '1302603:2026-05-10',
                '1300029:2026-03-10',
                '3550308:2026-02-10',
                '1302603:2026-01-10',
                '3550308:2025-07-10',
            ]);
        });

        it('quando o total é múltiplo do limite, não sobra página vazia', async () => {
            const paginas = await todasAsPaginas({pais: 'BR', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31'}, {limit: 2});
            expect(paginas.map((p) => p.length)).toEqual([2, 2]);
        });

        it('ordem crescente', async () => {
            const r = await listarLevantamentos({org: ORG, pais: 'BR', periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {limit: 10, crescente: true});
            expect(r.data.map((d) => d.registro.periodo_inicio)).toEqual([
                '2025-07-10', '2026-01-10', '2026-02-10', '2026-03-10', '2026-05-10',
            ]);
            expect(r.cursor).toBeNull();
        });

        it('por região usa o índice por-uf; por município, a tabela', async () => {
            const am = await todasAsPaginas({regiao: 'BR13', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31'}, {limit: 1});
            expect(am.flat()).toEqual(['1302603:2026-05-10', '1300029:2026-03-10', '1302603:2026-01-10']);

            const r = await listarLevantamentos({org: ORG, municipio: 'BR3550308', periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {});
            expect(r.data.map((d) => d.registro.periodo_inicio)).toEqual(['2026-02-10', '2025-07-10']);
        });

        it('a outra organização só vê o dela', async () => {
            const r = await listarLevantamentos({org: OUTRA, pais: 'BR', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31'}, {});
            expect(r.data.map((d) => d.registro.periodo_inicio)).toEqual(['2026-06-01']);
        });

        it('itens saem sem as chaves internas', async () => {
            const r = await listarLevantamentos({org: ORG, pais: 'BR'}, {limit: 1});
            expect(Object.keys(r.data[0]).sort()).toEqual(['_id', 'dados_recebimento', 'organizacao', 'registro', 'resumo', 'territorio']);
        });

        it('período: formato AAAA-MM-DD, início até o fim e no máximo 5 anos do calendário', async () => {
            const filtro = (de, ate) => ({org: ORG, pais: 'BR', periodo_inicio: de, periodo_fim: ate});
            await expect(listarLevantamentos(filtro('2022-01-01', '2026-12-31'), {})).resolves.toBeDefined();
            for (const [de, ate] of [['2021-12-31', '2026-01-01'], ['0001-01-01', '9999-12-31'], ['2026-02-01', '2026-01-01'], ['ontem', '2026-12-31'], ['2026-01-01', '2026-1-31']]) {
                await expect(listarLevantamentos(filtro(de, ate), {})).rejects.toBeInstanceOf(ErroRequisicao);
            }
        });

        it('sem organização ou sem território é erro da requisição', async () => {
            await expect(listarLevantamentos({pais: 'BR'}, {})).rejects.toBeInstanceOf(ErroRequisicao);
            await expect(listarLevantamentos({org: ORG}, {})).rejects.toBeInstanceOf(ErroRequisicao);
        });

        it('cursor inválido é erro da requisição', async () => {
            await expect(listarLevantamentos({org: ORG, pais: 'BR'}, {cursor: 'não-é-cursor'})).rejects.toBeInstanceOf(ErroRequisicao);
            const cursor = (valor) => Buffer.from(JSON.stringify(valor)).toString('base64url');
            const filtro = {org: ORG, municipio: 'BR1302603'};
            for (const k of [{PK: 'x'}, {PK: `ORG#${OUTRA}#MUN#BR1302603`, SK: 'ENVIO#1'}, {PK: `ORG#${ORG}#MUN#BR1302603`, SK: 1}]) {
                await expect(listarLevantamentos(filtro, {cursor: cursor({p: 0, k})})).rejects.toBeInstanceOf(ErroRequisicao);
            }
            await expect(listarLevantamentos(filtro, {cursor: cursor({p: 0, k: {PK: `ORG#${ORG}#MUN#BR1302603`, SK: 'ENVIO#1'}})}))
                .resolves.toEqual(expect.objectContaining({data: expect.any(Array)}));
        });

        it('limite fica entre 1 e 100', async () => {
            await listarLevantamentos({org: ORG, pais: 'BR'}, {limit: 5000});
            const consulta = tabela.send.mock.calls.map(([c]) => c).filter((c) => c.tipo === 'query').pop();
            expect(consulta.input.Limit).toBeLessThanOrEqual(101);
        });
    });

    describe('F-API-003: apagar envio', () => {
        it('apaga o mais recente e o mapa passa ao anterior; apagar o último tira o mapa', async () => {
            const antigo = await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));
            const chaveMapa = `ORG#${ORG}#MAPA#BR#2026|BR1302603`;

            await deletarLevantamento(novo);
            expect(tabela.itens.get(chaveMapa)._id).toBe(antigo);

            await deletarLevantamento(antigo);
            expect(tabela.itens.has(chaveMapa)).toBe(false);
            expect([...tabela.itens.keys()].filter((k) => k.includes('#MUN#'))).toEqual([]);
        });

        it('apagar um envio que não é o do mapa não mexe no mapa', async () => {
            const antigo = await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));

            await deletarLevantamento(antigo);
            expect(tabela.itens.get(`ORG#${ORG}#MAPA#BR#2026|BR1302603`)._id).toBe(novo);
        });

        it('o id diz a organização e o território', () => {
            expect(chavesDoId(`${ORG}.HN0801.2026-03-01.123e4567-e89b-12d3-a456-426614174000`)).toMatchObject({
                org: ORG, municipio: 'HN0801', pais: 'HN', PK: `ORG#${ORG}#MUN#HN0801`,
            });
        });

        it('id inválido (inclusive o antigo, só com o IBGE) é erro da requisição', async () => {
            await expect(deletarLevantamento('64f0c0ffee')).rejects.toBeInstanceOf(ErroRequisicao);
            expect(() => chavesDoId('1302603.2026-03-01.123e4567-e89b-12d3-a456-426614174000')).toThrow(ErroRequisicao);
        });
    });

    describe('F-CONTA-001: anonimizar', () => {
        it('tira o usuário de todos os envios dele e mantém os índices', async () => {
            await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));
            await inserirDocumento(envio(1302603, 'AM', '2026-04-01', {organizacao: OUTRA}));
            expect(await anonimizarEnviosDoUsuario('u1')).toBe(2);
            const envios = [...tabela.itens.values()].filter((i) => i.SK.startsWith('ENVIO#'));
            envios.forEach((e) => expect(e.dados_recebimento.usuario.anonimizado).toBe(true));
            await expect(anonimizarEnviosDoUsuario('')).rejects.toBeInstanceOf(ErroRequisicao);
        });
    });
});
