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

exports.handler = async (event, context) => {
    try {
        console.log('Evento recebido: ', event);
        const {claims} = event.requestContext.authorizer;
        const eventBodyString = event.body;
        const eventBody = converterStringEmObjeto(eventBodyString);

        const resultado = validadorJsonSchema(eventBody, validadorJsonSchema.schemaLiraa);
        if (!resultado.valid) {
            console.error('Erro de validação: ', resultado.errors);
            return erroValidacao(resultado.errors);
        }

        let territorio;
        let membro;
        try {
            territorio = territorioDoRegistro(eventBody);
            membro = await obterMembro(eventBody.organizacao, claims.sub);
        } catch (erro) {
            if (erro instanceof ErroHttp && erro.statusCode === 400) {
                return erroValidacao(erro.message);
            }
            throw erro;
        }
        if (!membro) {
            return resposta(403, {
                type: 'https://httpstatuses.com/403',
                title: 'Acesso negado',
                status: 403,
                detail: 'Você não é membro desta organização.',
            });
        }

        const {sub, email} = claims;
        const name = claims['cognito:username'];
        console.log(`Usuário: ${sub} (${name}), organização ${eventBody.organizacao}. Registro: ${eventBodyString}`);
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
        console.error(`error: ${error}`);
        return resposta(500, {
            type: 'https://httpstatuses.com/500',
            title: 'Erro interno',
            status: 500,
            detail: String(error),
        });
    }
};
