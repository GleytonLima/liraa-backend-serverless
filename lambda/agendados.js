'use strict';
/**
 * Avisos agendados das organizações (spec notificacoes, F-NOT-004): roda a cada 15 minutos
 * (EventBridge), manda os avisos do horário e passa os que repetem para o próximo horário.
 */
const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const avisos = require('./avisos');
const registro = require('./registro');

module.exports.handler = async (event, context) => {
    const quando = avisosAdapter.horario(new Date());
    const agendados = await avisosAdapter.avisosDoHorario(quando);
    for (const aviso of agendados) {
        if (await orgs.obterOrganizacao(aviso.org)) {
            await avisos.semFalhar('organizacao', () => avisos.daOrganizacao(aviso.org, aviso));
        }
        await avisos.semFalhar('organizacao', () => avisosAdapter.avancarAviso(aviso));
    }
    registro.info('avisos.agendados', {horario: quando, avisos: agendados.length, codigo: context?.awsRequestId});
    return {avisos: agendados.length};
};
