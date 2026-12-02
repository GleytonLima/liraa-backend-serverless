'use strict';
/**
 * Território dos envios (ADR-0018; spec organizacoes, F-TER, no liraa-docs).
 *
 * Código de território: país (`BR`, `HN`), região (`BR13`, `HN08`) ou município (`BR1302603`,
 * `HN0801`). O do município começa pelo da região, e o da região pelo do país.
 */
const {ErroRequisicao} = require('./erros');

/** Primeiros dois dígitos do código IBGE de cada UF. */
const CODIGO_UF = {
    RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17',
    MA: '21', PI: '22', CE: '23', RN: '24', PB: '25', PE: '26', AL: '27', SE: '28', BA: '29',
    MG: '31', ES: '32', RJ: '33', SP: '35',
    PR: '41', SC: '42', RS: '43',
    MS: '50', MT: '51', GO: '52', DF: '53',
};

/**
 * Região do Brasil pela sigla da UF (`AM` → `BR13`).
 * @param {string} uf sigla da UF
 * @return {string} código de território da região
 */
function regiaoDaUF(uf) {
    const codigo = CODIGO_UF[String(uf ?? '').toUpperCase()];
    if (!codigo) {
        throw new ErroRequisicao(`UF desconhecida: ${uf}`);
    }
    return `BR${codigo}`;
}

/**
 * Município do Brasil pelo código IBGE (`1302603` → `BR1302603`).
 * @param {number|string} ibge código IBGE de 7 dígitos
 * @return {string} código de território do município
 */
function municipioDoIBGE(ibge) {
    const codigo = String(ibge ?? '').trim();
    if (!/^\d{7}$/.test(codigo)) {
        throw new ErroRequisicao(`Código IBGE inválido: ${ibge}`);
    }
    return `BR${codigo}`;
}

/**
 * Território de um envio (F-TER). Sem `pais`, é do Brasil (versões antigas do app).
 * @param {object} registro corpo do envio
 * @return {{pais: string, regiao: string, municipio: string}} códigos de território
 */
function territorioDoRegistro(registro) {
    const pais = String(registro?.pais ?? 'BR').toUpperCase();
    if (!/^[A-Z]{2}$/.test(pais)) {
        throw new ErroRequisicao(`País inválido: ${registro?.pais}`);
    }
    if (pais === 'BR') {
        const municipio = municipioDoIBGE(registro?.municipio_ibge);
        return {pais, regiao: municipio.substring(0, 4), municipio};
    }
    const municipio = String(registro?.municipio_codigo ?? '').toUpperCase();
    const regiao = String(registro?.regiao_codigo ?? '').toUpperCase();
    const valido = /^[A-Z]{2}[0-9A-Z]*$/;
    if (!valido.test(municipio) || !valido.test(regiao)) {
        throw new ErroRequisicao('Fora do Brasil, informe municipio_codigo e regiao_codigo');
    }
    if (!regiao.startsWith(pais) || !municipio.startsWith(regiao)) {
        throw new ErroRequisicao(`Território inconsistente: ${pais} / ${regiao} / ${municipio}`);
    }
    return {pais, regiao, municipio};
}

module.exports = {
    CODIGO_UF,
    regiaoDaUF,
    municipioDoIBGE,
    territorioDoRegistro,
};
