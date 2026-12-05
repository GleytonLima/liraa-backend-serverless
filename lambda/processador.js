'use strict';

const {inserirDocumento} = require('./adapters/database-adapter');
const registro = require('./registro');
const avisos = require('./avisos');

// Índices do envio: o app manda dentro de `registro.dados` (schema da validação); envios antigos,
// fora. Sem isso o resumo do ciclo ficava sem IIP e IB (achado no teste de ponta a ponta).
const indice = (registro, nome) => registro.dados?.[nome] ?? registro[nome];

function prepararResumo(documento) {
    const dashboard = {
        municipio_uf: documento.registro.municipio_uf,
        municipio_ibge: documento.registro.municipio_ibge,
        municipio_codigo: documento.territorio?.municipio,
        pais: documento.territorio?.pais ?? 'BR',
        municipio_nome: documento.registro.municipio_nome,
        periodo_inicio: new Date(documento.registro.periodo_inicio).toISOString(),
        periodo_fim: new Date(documento.registro.periodo_fim).toISOString(),
        iip_aegypti: indice(documento.registro, 'iip_aegypti'),
        ib_aegypti: indice(documento.registro, 'ib_aegypti'),
        iip_albopictus: indice(documento.registro, 'iip_albopictus'),
        ib_albopictus: indice(documento.registro, 'ib_albopictus'),
        data_recebimento: new Date(documento.dados_recebimento.dataHora).toISOString(),
    };

    const classificacoes = documento.registro.dados.classificacoes_estrato_iip_aegypti;

    classificacoes.forEach((classificacao) => {
        const classificacaoNome = classificacao.risco?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        dashboard[`aegypti_${classificacaoNome}`] = classificacao.quantidade;
    });

    const criadouros = documento.registro.dados.criadouros_aegypti;

    criadouros.forEach((criadouro) => {
        const criadouroNome = criadouro.criadouro.sigla.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        dashboard[`criadouros_aegypti_${criadouroNome}`] = criadouro.quantidade;
    });

    // Datas como texto ISO: o DynamoDB não guarda objetos Date (F-API-001).
    // Coordenadas do município (arquivo municipios-coordenadas.json), como ponto GeoJSON.
    const coordenadas = require('./municipios-coordenadas.json');
    const ibge = parseInt(documento.registro.municipio_ibge);
    const municipio = coordenadas.find((m) => parseInt(m.i) === ibge);
    if (municipio) {
        dashboard.localizacao = {
            type: 'Point',
            coordinates: [municipio.lon, municipio.lat],
        };
    }

    return dashboard;
}

// A mensagem traz nome e e-mail de quem enviou: nunca vai inteira para o registro (F-LOG).
module.exports.handler = async (event, context) => {
    const codigo = context?.awsRequestId;
    try {
        const {Records} = event;
        const {body} = Records[0];
        const mensagemJson = JSON.parse(body);

        const resumo = prepararResumo(mensagemJson);

        const id = await inserirDocumento({...mensagemJson, resumo});
        // F-NOT-003: aviso a donos e gestores; uma falha aqui não refaz o envio. Mensagem entregue de
        // novo pela fila (envio já gravado): sem segundo aviso.
        if (id !== null) {
            await avisos.semFalhar('envio', () => avisos.envioNovo(mensagemJson));
        }
    } catch (erro) {
        const tentativa = Number(event?.Records?.[0]?.attributes?.ApproximateReceiveCount) || undefined;
        registro.erro('processador.falha', erro, {codigo, tentativa});
        // Lança de novo, sem o texto original, para a fila tentar outra vez (e, na 3ª falha, mandar
        // para a DLQ, que tem alarme). O registro acima já guarda o detalhe limpo.
        throw new Error(`Falha ao processar o envio (${erro?.name ?? 'erro'}). Código: ${codigo}`);
    }

    return {
        statusCode: 200,
        isBase64Encoded: false,
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
            message: `Processador: Payload recebido com sucesso`,
        }),
    };
};
