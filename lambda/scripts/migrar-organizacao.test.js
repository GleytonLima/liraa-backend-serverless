/* eslint-disable max-len */
jest.mock('@aws-sdk/client-dynamodb', () => ({DynamoDBClient: jest.fn()}));
jest.mock('@aws-sdk/lib-dynamodb', () => require('../adapters/tabela-em-memoria').mockLibDynamodb());
const {converterItem, itensDaOrganizacao, migrar} = require('./migrar-organizacao');
const {tabelaEmMemoria} = require('../adapters/tabela-em-memoria');

const ORG = 'liraabr1';
const UUID = '123e4567-e89b-12d3-a456-426614174000';
const envioAntigo = {
    PK: 'MUN#1302603',
    SK: `ENVIO#2026-03-01#${UUID}`,
    GSI1PK: 'UF#AM',
    GSI1SK: '2026-03-01#1302603',
    GSI2PK: 'ANO#2026',
    GSI2SK: '2026-03-01#1302603',
    _id: `1302603.2026-03-01.${UUID}`,
    registro: {municipio_ibge: 1302603, municipio_uf: 'AM'},
};
const mapaAntigo = {PK: 'MAPA#2026', SK: '1302603', _id: `1302603.2026-03-01.${UUID}`};

describe('migração para organização (F-ORG-007)', () => {
    test('envio antigo vai para a organização, com as chaves novas e a mesma SK', () => {
        expect(converterItem(envioAntigo, ORG)).toMatchObject({
            organizacao: ORG,
            PK: `ORG#${ORG}#MUN#BR1302603`,
            SK: envioAntigo.SK,
            GSI1PK: `ORG#${ORG}#REG#BR13`,
            GSI2PK: `ORG#${ORG}#ANO#BR#2026`,
            _id: `${ORG}.BR1302603.2026-03-01.${UUID}`,
        });
    });

    test('mapa antigo vira o mapa da organização', () => {
        expect(converterItem(mapaAntigo, ORG)).toMatchObject({PK: `ORG#${ORG}#MAPA#BR#2026`, SK: 'BR1302603'});
    });

    test('item novo ou de organização não muda (dá para repetir)', () => {
        expect(converterItem(converterItem(envioAntigo, ORG), ORG)).toBeNull();
        expect(converterItem(converterItem(mapaAntigo, ORG), ORG)).toBeNull();
        expect(converterItem({PK: `ORG#${ORG}`, SK: 'META'}, ORG)).toBeNull();
    });

    test('a organização do mantenedor nasce com ele como dono', () => {
        const itens = itensDaOrganizacao(ORG, {sub: 's', email: 'e@x', nome: 'e'}, 'LIRAa Brasil');
        expect(itens.map((i) => `${i.PK}|${i.SK}`)).toEqual([`ORG#${ORG}|META`, `ORG#${ORG}|MEMBRO#s`, `USUARIO#s|ORG#${ORG}`]);
        expect(itens[1].papel).toBe('dono');
    });

    test('sem aplicar só conta; aplicando, grava os novos e apaga os antigos', async () => {
        const tabela = tabelaEmMemoria();
        tabela.itens.set(`${envioAntigo.PK}|${envioAntigo.SK}`, envioAntigo);
        tabela.itens.set(`${mapaAntigo.PK}|${mapaAntigo.SK}`, mapaAntigo);
        const cliente = {send: tabela.send};

        expect(await migrar(cliente, 't', ORG, false)).toBe(2);
        expect(tabela.itens.size).toBe(2);

        expect(await migrar(cliente, 't', ORG, true)).toBe(2);
        expect([...tabela.itens.values()].map((i) => i.PK).sort()).toEqual([`ORG#${ORG}#MAPA#BR#2026`, `ORG#${ORG}#MUN#BR1302603`]);
    });
});
