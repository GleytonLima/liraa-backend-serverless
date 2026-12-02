const localizePtBR = require('ajv-i18n/localize/pt-BR');

const Ajv = require('ajv');
const ajvFormats = require('ajv-formats');

const ajv = new Ajv({allErrors: true});
ajvFormats(ajv);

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
        municipio_codigo: {
            type: 'string',
        },
        regiao_codigo: {
            type: 'string',
        },
        municipio_uf: {
            type: 'string',
        },
        municipio_nome: {
            type: 'string',
        },
        // Fora do Brasil o app manda null (o município vem em municipio_codigo)
        municipio_ibge: {
            type: ['integer', 'string', 'null'],
        },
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
            properties: {
                iip_aegypti: {
                    type: 'number'
                },
                ib_aegypti: {
                    type: 'number'
                },
                iip_albopictus: {
                    type: 'number',
                },
                ib_albopictus: {
                    type: 'number',
                },
                classificacoes_estrato_iip_aegypti: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            quantidade: {
                                type: 'integer',
                                format: 'int32',
                            },
                            percentual: {
                                type: 'number'
                            },
                            risco: {
                                type: 'string',
                            },
                        },
                    },
                },
                criadouros_aegypti: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            criadouro: {
                                type: 'object',
                                properties: {
                                    sigla: {
                                        type: 'string',
                                    },
                                },
                            },
                            quantidade: {
                                type: 'integer',
                                format: 'int32',
                            },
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
