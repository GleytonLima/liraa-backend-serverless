const localizePtBR = require('ajv-i18n/localize/pt-BR');

const Ajv = require('ajv');
const ajvFormats = require('ajv-formats');

const ajv = new Ajv({allErrors: true});
ajvFormats(ajv);

// Corpo do envio (F-API-001): o resumo da calculadora (`LevantamentoResumo.serialize()`), a
// organização e o território. Campos fora do esquema, textos longos e listas grandes: 400.
const texto = (maxLength = 200) => ({type: 'string', maxLength});
const indice = {type: 'number'};
const quantidade = {type: 'integer', format: 'int32', minimum: 0};

const schemaLiraa = {
    required: [
        'dados',
        'organizacao',
        'municipio_nome',
        'municipio_uf',
        'periodo_fim',
        'periodo_inicio',
    ],
    type: 'object',
    additionalProperties: false,
    // Organização (id) e território (F-TER): no Brasil, municipio_ibge; nos demais países,
    // municipio_codigo e regiao_codigo (P-codes). A coerência é conferida em territorio.js.
    properties: {
        organizacao: {
            type: 'string',
            pattern: '^[a-z0-9]{8}$',
        },
        pais: {
            type: 'string',
            pattern: '^[A-Za-z]{2}$',
        },
        municipio_codigo: texto(30),
        regiao_codigo: texto(30),
        municipio_uf: texto(),
        municipio_nome: texto(),
        // Fora do Brasil o app manda null (o município vem em municipio_codigo)
        municipio_ibge: {
            anyOf: [{type: 'integer'}, {type: 'string', maxLength: 10}, {type: 'null'}],
        },
        tipo: texto(20),
        // Versões antigas do app mandam os índices aqui, fora de `dados` (processador.js aceita os dois)
        iip_aegypti: indice,
        ib_aegypti: indice,
        iip_albopictus: indice,
        ib_albopictus: indice,
        periodo_inicio: {
            type: 'string',
            format: 'date',
        },
        periodo_fim: {
            type: 'string',
            format: 'date',
        },
        dados: {
            type: 'object',
            additionalProperties: false,
            required: ['classificacoes_estrato_iip_aegypti', 'criadouros_aegypti'],
            properties: {
                iip_aegypti: indice,
                ib_aegypti: indice,
                iip_albopictus: indice,
                ib_albopictus: indice,
                classificacoes_estrato_iip_aegypti: {
                    type: 'array',
                    maxItems: 20,
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['quantidade', 'risco'],
                        properties: {
                            quantidade,
                            percentual: {type: 'number'},
                            risco: texto(30),
                        },
                    },
                },
                criadouros_aegypti: {
                    type: 'array',
                    maxItems: 50,
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['quantidade', 'criadouro'],
                        properties: {
                            criadouro: {
                                type: 'object',
                                additionalProperties: false,
                                required: ['sigla'],
                                properties: {
                                    sigla: texto(10),
                                },
                            },
                            quantidade,
                        },
                    },
                },
            },
        },
    },
};

function validadorJsonSchema(jsonData, schema) {
    const validate = ajv.compile(schema);
    const isValid = validate(jsonData);
    if (!isValid) {
        localizePtBR(validate.errors);
    }
    return {
        valid: isValid,
        errors: validate.errors,
    };
}

module.exports = validadorJsonSchema;
module.exports.schemaLiraa = schemaLiraa;
