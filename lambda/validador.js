'use strict';
/**
 * Recebe o envio de um levantamento (POST /liraa): valida o corpo, confere que quem envia é membro
 * da organização (ADR-0018, F-ORG-005) e que o território é coerente (F-TER), e publica para o
 * processamento.
 */
const validadorJsonSchema = require('./validador-json-schema');
const {publishSnsMessage} = require('./adapters/sns-adapter');
const {obterMembro} = require('./adapters/organizacoes-adapter');
const {territorioDoRegistro} = require('./territorio');
const {ErroHttp} = require('./erros');
const registro = require('./registro');

const resposta = (statusCode, corpo) => ({
    statusCode,
    isBase64Encoded: false,
    headers: {'content-type': 'application/json', 'Access-Control-Allow-Origin': '*'},
    body: JSON.stringify(corpo),
});

const erroValidacao = (detail) => resposta(400, {
    type: 'https://httpstatuses.com/400',
    title: 'Erro de validação',
    status: 400,
    detail,
});

function converterStringEmObjeto(str) {
    try {
        return JSON.parse(str);
    } catch (e) {
        return str;
    }
}

// O resumo de um levantamento tem poucos KB; acima disso não é um envio do app (F-API-001).
const TAMANHO_MAXIMO = 32 * 1024;

exports.handler = async (event, context) => {
    try {
        const {claims} = event.requestContext.authorizer;
        const eventBodyString = event.body;
        if (String(eventBodyString ?? '').length > TAMANHO_MAXIMO) {
            registro.info('envio.recusado', {status: 400, motivo: 'tamanho'});
            return erroValidacao(`Envio maior que ${TAMANHO_MAXIMO / 1024} KB`);
        }
        const eventBody = converterStringEmObjeto(eventBodyString);

        const resultado = validadorJsonSchema(eventBody, validadorJsonSchema.schemaLiraa);
        if (!resultado.valid) {
            // Só onde e qual regra falhou: o valor digitado não vai para o registro.
            registro.info('envio.recusado', {
                status: 400,
                campos: (resultado.errors ?? []).map((e) => `${e?.instancePath || '/'} ${e?.keyword ?? ''}`.trim()),
            });
            return erroValidacao(resultado.errors);
        }

        let territorio;
        let membro;
        try {
            territorio = territorioDoRegistro(eventBody);
            membro = await obterMembro(eventBody.organizacao, claims.sub);
        } catch (erro) {
            if (erro instanceof ErroHttp && erro.statusCode === 400) {
                registro.info('envio.recusado', {status: 400, motivo: erro.message});
                return erroValidacao(erro.message);
            }
            throw erro;
        }
        if (!membro) {
            registro.info('envio.recusado', {status: 403, organizacao: eventBody.organizacao});
            return resposta(403, {
                type: 'https://httpstatuses.com/403',
                title: 'Acesso negado',
                status: 403,
                detail: 'Você não é membro desta organização.',
            });
        }

        const {sub, email} = claims;
        const name = claims['cognito:username'];
        registro.info('envio.aceito', {
            organizacao: eventBody.organizacao,
            municipio: territorio?.municipio,
            bytes: eventBodyString.length,
        });
        const levantamento = {
            registro: JSON.parse(eventBodyString),
            organizacao: eventBody.organizacao,
            territorio,
            dados_recebimento: {
                dataHora: new Date().toISOString(),
                idLote: context.awsRequestId,
                usuario: {
                    id: sub,
                    nome: name,
                    email: email,
                },
            },
        };
        const topicArn = `arn:aws:sns:${process.env.AWS_REGION}:${
            context.invokedFunctionArn.split(':')[4]
        }:liraa-registros-validados`;

        await publishSnsMessage(levantamento, topicArn);

        return resposta(200, levantamento);
    } catch (error) {
        // O texto do erro fica só no registro; quem enviou recebe o código para informar ao suporte.
        const codigo = context?.awsRequestId;
        registro.erro('envio.falha', error, {codigo});
        return resposta(500, {
            type: 'https://httpstatuses.com/500',
            title: 'Erro interno',
            status: 500,
            detail: `Não foi possível receber o envio agora. Tente de novo mais tarde. Código: ${codigo}`,
            codigo,
        });
    }
};
