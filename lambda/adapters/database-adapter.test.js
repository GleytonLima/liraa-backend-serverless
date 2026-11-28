/* eslint-disable max-len */
/**
 * Testes do adaptador do DynamoDB (spec F-API-001 a F-API-003) contra uma tabela em memória que
 * imita o que o adaptador usa: PutItem com condição, GetItem, DeleteItem e Query com BETWEEN,
 * ordem, Limit e ExclusiveStartKey, na tabela e nos índices.
 */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => {
    const comando = (tipo) => jest.fn().mockImplementation((input) => ({tipo, input}));
    return {
        DynamoDBDocumentClient: {from: jest.fn()},
        PutCommand: comando('put'),
        GetCommand: comando('get'),
        DeleteCommand: comando('delete'),
        QueryCommand: comando('query'),
    };
});

const {DynamoDBDocumentClient} = require('@aws-sdk/lib-dynamodb');
const {inserirDocumento, listarLevantamentos, deletarLevantamento, ErroRequisicao} = require('./database-adapter');

const INDICES = {'por-uf': ['GSI1PK', 'GSI1SK'], 'por-ano': ['GSI2PK', 'GSI2SK']};

function tabelaEmMemoria() {
    const itens = new Map();
    const chave = (k) => `${k.PK}|${k.SK}`;
    const ordenar = (lista, campos) =>
        lista.sort((a, b) => (a[campos[1]] < b[campos[1]] ? -1 : a[campos[1]] > b[campos[1]] ? 1 :
            (chave(a) < chave(b) ? -1 : 1)));
    return {
        itens,
        send: jest.fn(async ({tipo, input}) => {
            if (tipo === 'put') {
                const atual = itens.get(chave(input.Item));
                if (input.ConditionExpression && atual && !(atual.periodo_inicio <= input.ExpressionAttributeValues[':periodo'])) {
                    const erro = new Error('condição');
                    erro.name = 'ConditionalCheckFailedException';
                    throw erro;
                }
                itens.set(chave(input.Item), JSON.parse(JSON.stringify(input.Item)));
                return {};
            }
            if (tipo === 'get') {
                return {Item: itens.get(chave(input.Key))};
            }
            if (tipo === 'delete') {
                itens.delete(chave(input.Key));
                return {};
            }
            // query
            const campos = input.IndexName ? INDICES[input.IndexName] : ['PK', 'SK'];
            const nomes = input.ExpressionAttributeNames || {'#chave': 'PK', '#ordem': 'SK'};
            const valores = input.ExpressionAttributeValues;
            const valorChave = valores[':valor'] ?? valores[':pk'];
            let lista = ordenar([...itens.values()].filter((i) =>
                i[campos[0]] === valorChave && i[campos[1]] >= valores[':de'] && i[campos[1]] <= valores[':ate']), campos);
            if (nomes['#chave'] && nomes['#chave'] !== campos[0]) {
                throw new Error('chave de consulta não bate com o índice');
            }
            if (input.ScanIndexForward === false) {
                lista = lista.reverse();
            }
            if (input.ExclusiveStartKey) {
                const i = lista.findIndex((x) => chave(x) === chave(input.ExclusiveStartKey));
                lista = lista.slice(i + 1);
            }
            const pagina = lista.slice(0, input.Limit);
            const ultimo = pagina[pagina.length - 1];
            const LastEvaluatedKey = lista.length > input.Limit && ultimo ? {PK: ultimo.PK, SK: ultimo.SK} : undefined;
            return {Items: pagina, LastEvaluatedKey};
        }),
    };
}

const envio = (ibge, uf, periodo, extra = {}) => ({
    registro: {
        municipio_ibge: ibge,
        municipio_uf: uf,
        municipio_nome: `Município ${ibge}`,
        periodo_inicio: periodo,
        periodo_fim: periodo,
        dados: {iip_aegypti: 1},
    },
    dados_recebimento: {dataHora: '2026-11-28T10:00:00.000Z'},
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
        it('grava o envio com as chaves da tabela e dos índices e devolve o id', async () => {
            const id = await inserirDocumento(envio(1302603, 'AM', '2026-03-02'));

            expect(id).toMatch(/^1302603\.2026-03-02\.[0-9a-f-]{36}$/);
            const item = [...tabela.itens.values()].find((i) => i.PK === 'MUN#1302603');
            expect(item.SK).toMatch(/^ENVIO#2026-03-02#/);
            expect(item.GSI1PK).toBe('UF#AM');
            expect(item.GSI2PK).toBe('ANO#2026');
            expect(item.GSI1SK).toBe('2026-03-02#1302603');
            expect(item._id).toBe(id);
        });

        it('mapa do ano fica com o envio mais recente, mesmo gravado fora de ordem', async () => {
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));
            await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));

            const mapa = tabela.itens.get('MAPA#2026|1302603');
            expect(mapa._id).toBe(novo);
            expect(mapa.periodo_inicio).toBe('2026-10-01');
            expect(mapa.municipio_uf).toBe('AM');
        });

        it('erro do banco que não é a condição do mapa é repassado', async () => {
            tabela.send.mockRejectedValueOnce(new Error('falhou'));
            await expect(inserirDocumento(envio(1, 'AM', '2026-01-01'))).rejects.toThrow('falhou');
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
        });

        const todasAsPaginas = async (filtro, opcoes) => {
            const paginas = [];
            let cursor;
            do {
                const r = await listarLevantamentos(filtro, {...opcoes, cursor});
                paginas.push(r.data.map((d) => `${d.registro.municipio_ibge}:${d.registro.periodo_inicio}`));
                cursor = r.cursor;
            } while (cursor);
            return paginas;
        };

        it('limite 2 e 5 envios em 2025 e 2026: páginas de 2, 2 e 1, a última sem cursor', async () => {
            const paginas = await todasAsPaginas({periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {limit: 2});
            expect(paginas.map((p) => p.length)).toEqual([2, 2, 1]);
            // Decrescente por padrão, atravessando os anos
            expect(paginas.flat()).toEqual([
                '1302603:2026-05-10',
                '1300029:2026-03-10',
                '3550308:2026-02-10',
                '1302603:2026-01-10',
                '3550308:2025-07-10',
            ]);
        });

        it('quando o total é múltiplo do limite, não sobra página vazia', async () => {
            const paginas = await todasAsPaginas({periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31'}, {limit: 2});
            expect(paginas.map((p) => p.length)).toEqual([2, 2]);
        });

        it('ordem crescente', async () => {
            const r = await listarLevantamentos({periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {limit: 10, crescente: true});
            expect(r.data.map((d) => d.registro.periodo_inicio)).toEqual([
                '2025-07-10', '2026-01-10', '2026-02-10', '2026-03-10', '2026-05-10',
            ]);
            expect(r.cursor).toBeNull();
        });

        it('por UF usa o índice por-uf; por município, a tabela', async () => {
            const am = await todasAsPaginas({municipio_uf: 'AM', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31'}, {limit: 1});
            expect(am.flat()).toEqual(['1302603:2026-05-10', '1300029:2026-03-10', '1302603:2026-01-10']);

            const r = await listarLevantamentos({municipio_ibge: 3550308, periodo_inicio: '2025-01-01', periodo_fim: '2026-12-31'}, {});
            expect(r.data.map((d) => d.registro.periodo_inicio)).toEqual(['2026-02-10', '2025-07-10']);
        });

        it('itens saem sem as chaves internas', async () => {
            const r = await listarLevantamentos({}, {limit: 1});
            expect(Object.keys(r.data[0]).sort()).toEqual(['_id', 'dados_recebimento', 'registro', 'resumo']);
        });

        it('cursor inválido é erro da requisição', async () => {
            await expect(listarLevantamentos({}, {cursor: 'não-é-cursor'})).rejects.toBeInstanceOf(ErroRequisicao);
        });

        it('limite fica entre 1 e 100', async () => {
            await listarLevantamentos({}, {limit: 5000});
            const consulta = tabela.send.mock.calls.map(([c]) => c).filter((c) => c.tipo === 'query').pop();
            expect(consulta.input.Limit).toBeLessThanOrEqual(101);
        });
    });

    describe('F-API-003: apagar envio', () => {
        it('apaga o mais recente e o mapa passa ao anterior; apagar o último tira o mapa', async () => {
            const antigo = await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));

            await deletarLevantamento(novo);
            expect(tabela.itens.get('MAPA#2026|1302603')._id).toBe(antigo);

            await deletarLevantamento(antigo);
            expect(tabela.itens.has('MAPA#2026|1302603')).toBe(false);
            expect([...tabela.itens.keys()].filter((k) => k.startsWith('MUN#'))).toEqual([]);
        });

        it('apagar um envio que não é o do mapa não mexe no mapa', async () => {
            const antigo = await inserirDocumento(envio(1302603, 'AM', '2026-03-01'));
            const novo = await inserirDocumento(envio(1302603, 'AM', '2026-10-01'));

            await deletarLevantamento(antigo);
            expect(tabela.itens.get('MAPA#2026|1302603')._id).toBe(novo);
        });

        it('id inválido é erro da requisição', async () => {
            await expect(deletarLevantamento('64f0c0ffee')).rejects.toBeInstanceOf(ErroRequisicao);
        });
    });
});
