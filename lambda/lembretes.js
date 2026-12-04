'use strict';
/**
 * Lembrete de ciclo (spec notificacoes, F-NOT-004): roda uma vez por dia, às 12h UTC (EventBridge).
 * Se daqui a 7 dias for o dia 1 de um mês, avisa os membros das organizações que marcaram esse mês.
 */
const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');
const registro = require('./registro');

const DIAS_ANTES = 7;

/**
 * Mês do ciclo que começa daqui a 7 dias, ou null se daqui a 7 dias não for dia 1.
 * @param {Date} hoje data de hoje (UTC)
 * @return {number|null} mês de 1 a 12
 */
function mesQueComeca(hoje) {
    const alvo = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() + DIAS_ANTES));
    return alvo.getUTCDate() === 1 ? alvo.getUTCMonth() + 1 : null;
}

module.exports.mesQueComeca = mesQueComeca;

module.exports.handler = async (event, context) => {
    const mes = mesQueComeca(new Date());
    if (!mes) {
        return {organizacoes: 0};
    }
    const ids = await avisosAdapter.organizacoesDoCiclo(mes);
    for (const id of ids) {
        const organizacao = await orgs.obterOrganizacao(id);
        if (organizacao) {
            await avisos.semFalhar('lembrete', () => avisos.lembrete(organizacao, mes));
        }
    }
    registro.info('lembretes', {mes, organizacoes: ids.length, codigo: context?.awsRequestId});
    return {organizacoes: ids.length};
};
