/* eslint-disable max-len */
const {regiaoDaUF, municipioDoIBGE, territorioDoRegistro} = require('./territorio');
const {ErroRequisicao} = require('./erros');

describe('territorio.js (ADR-0018, F-TER)', () => {
    test('Brasil: território pelo IBGE; sem país é Brasil', () => {
        expect(territorioDoRegistro({municipio_ibge: 1302603})).toEqual({
            pais: 'BR', regiao: 'BR13', municipio: 'BR1302603',
        });
        expect(territorioDoRegistro({pais: 'br', municipio_ibge: '3550308'}).regiao).toBe('BR35');
    });

    test('fora do Brasil: P-codes do município e da região', () => {
        expect(territorioDoRegistro({pais: 'HN', municipio_codigo: 'hn0801', regiao_codigo: 'HN08'})).toEqual({
            pais: 'HN', regiao: 'HN08', municipio: 'HN0801',
        });
    });

    test('território inconsistente ou incompleto é erro da requisição', () => {
        const casos = [
            {pais: 'HN', municipio_codigo: 'HN0101', regiao_codigo: 'HN02'},
            {pais: 'HN', municipio_codigo: 'MX0101', regiao_codigo: 'MX01'},
            {pais: 'HN', municipio_codigo: 'HN0101'},
            {pais: 'BRA', municipio_ibge: 1302603},
            {municipio_ibge: 13},
            {},
        ];
        casos.forEach((c) => expect(() => territorioDoRegistro(c)).toThrow(ErroRequisicao));
    });

    test('UF e IBGE viram códigos de território', () => {
        expect(regiaoDaUF('am')).toBe('BR13');
        expect(municipioDoIBGE(' 1302603 ')).toBe('BR1302603');
        expect(() => regiaoDaUF('XX')).toThrow(ErroRequisicao);
    });
});
