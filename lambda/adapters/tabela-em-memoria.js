/* eslint-disable max-len */
/**
 * Só para testes: uma tabela em memória que imita o que os adaptadores usam do DynamoDB (Put com
 * condição, Get, Delete, Update do usuário anonimizado, Query com igualdade + BETWEEN ou
 * begins_with, na tabela e nos índices, com ordem, Limit e ExclusiveStartKey, Scan com os filtros
 * usados e TransactWrite com a condição de papel). Usar com:
 *   jest.mock('@aws-sdk/lib-dynamodb', () => require('./tabela-em-memoria').mockLibDynamodb());
 */
const INDICES = {'por-uf': ['GSI1PK', 'GSI1SK'], 'por-ano': ['GSI2PK', 'GSI2SK']};

function mockLibDynamodb() {
    const comando = (tipo) => jest.fn().mockImplementation((input) => ({tipo, input}));
    return {
        DynamoDBDocumentClient: {from: jest.fn()},
        PutCommand: comando('put'),
        GetCommand: comando('get'),
        DeleteCommand: comando('delete'),
        QueryCommand: comando('query'),
        ScanCommand: comando('scan'),
        UpdateCommand: comando('update'),
        TransactWriteCommand: comando('transact'),
    };
}

function erroCondicao() {
    const erro = new Error('condição');
    erro.name = 'ConditionalCheckFailedException';
    return erro;
}

function tabelaEmMemoria() {
    const itens = new Map();
    const chave = (k) => `${k.PK}|${k.SK}`;
    const ordenar = (lista, campos) =>
        lista.sort((a, b) => (a[campos[1]] < b[campos[1]] ? -1 : a[campos[1]] > b[campos[1]] ? 1 :
            (chave(a) < chave(b) ? -1 : 1)));
    const copia = (x) => JSON.parse(JSON.stringify(x));
    return {
        itens,
        send: jest.fn(async ({tipo, input}) => {
            const valores = input.ExpressionAttributeValues || {};
            if (tipo === 'put') {
                const atual = itens.get(chave(input.Item));
                const condicao = input.ConditionExpression || '';
                if (atual && condicao.includes('periodo_inicio') && !(atual.periodo_inicio <= valores[':periodo'])) {
                    throw erroCondicao();
                }
                if (atual && condicao === 'attribute_not_exists(PK)') {
                    throw erroCondicao();
                }
                if (condicao === 'versao = :versao' && atual?.versao !== valores[':versao']) {
                    throw erroCondicao();
                }
                itens.set(chave(input.Item), copia(input.Item));
                return {};
            }
            if (tipo === 'transact') {
                const falhou = input.TransactItems.some(({ConditionCheck: c}) =>
                    c && itens.get(chave(c.Key))?.papel !== c.ExpressionAttributeValues[':dono']);
                if (falhou) {
                    const erro = new Error('transação cancelada');
                    erro.name = 'TransactionCanceledException';
                    throw erro;
                }
                input.TransactItems.forEach(({Put, Delete}) => {
                    if (Put) {
                        itens.set(chave(Put.Item), copia(Put.Item));
                    }
                    if (Delete) {
                        itens.delete(chave(Delete.Key));
                    }
                });
                return {};
            }
            if (tipo === 'get') {
                const item = itens.get(chave(input.Key));
                return {Item: item ? copia(item) : undefined};
            }
            if (tipo === 'delete') {
                itens.delete(chave(input.Key));
                return {};
            }
            if (tipo === 'update') {
                const item = itens.get(chave(input.Key));
                if (item && input.UpdateExpression === 'SET dados_recebimento.usuario = :anonimo') {
                    item.dados_recebimento.usuario = valores[':anonimo'];
                }
                return {};
            }
            if (tipo === 'scan') {
                const filtro = input.FilterExpression || '';
                const lista = [...itens.values()].filter((i) => {
                    if (filtro.includes('begins_with(PK')) {
                        return i.PK === valores[':org'] || i.PK.startsWith(valores[':envios']);
                    }
                    if (filtro.includes('dados_recebimento.usuario.id')) {
                        return i.dados_recebimento?.usuario?.id === valores[':id'];
                    }
                    return true;
                });
                return {Items: lista.map(copia)};
            }
            // query
            const campos = input.IndexName ? INDICES[input.IndexName] : ['PK', 'SK'];
            const nomes = input.ExpressionAttributeNames || {'#chave': 'PK', '#ordem': 'SK'};
            if (nomes['#chave'] && nomes['#chave'] !== campos[0]) {
                throw new Error('chave de consulta não bate com o índice');
            }
            const valorChave = valores[':valor'] ?? valores[':pk'];
            const condicao = input.KeyConditionExpression;
            let lista = ordenar([...itens.values()].filter((i) => {
                if (i[campos[0]] !== valorChave) {
                    return false;
                }
                if (condicao.includes('begins_with')) {
                    return String(i[campos[1]]).startsWith(valores[':prefixo']);
                }
                return i[campos[1]] >= valores[':de'] && i[campos[1]] <= valores[':ate'];
            }), campos);
            if (input.ScanIndexForward === false) {
                lista = lista.reverse();
            }
            if (input.ExclusiveStartKey) {
                const i = lista.findIndex((x) => chave(x) === chave(input.ExclusiveStartKey));
                lista = lista.slice(i + 1);
            }
            const limite = input.Limit ?? lista.length;
            const pagina = lista.slice(0, limite);
            const ultimo = pagina[pagina.length - 1];
            const LastEvaluatedKey = lista.length > limite && ultimo ? {PK: ultimo.PK, SK: ultimo.SK} : undefined;
            return {Items: pagina.map(copia), LastEvaluatedKey};
        }),
    };
}

module.exports = {mockLibDynamodb, tabelaEmMemoria};
