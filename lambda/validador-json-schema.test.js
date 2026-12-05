const validadorJsonSchema = require('./validador-json-schema');

describe('validadorJsonSchema', () => {
    const schemaGenerico = {
        type: 'object',
        properties: {
            name: {type: 'string'},
            age: {type: 'number'},
        },
        required: ['name', 'age'],
    };

    test('deve retornar retornar resultado validado dado input correto', () => {
        const jsonData = {
            name: 'John Doe',
            age: 30,
        };

        const result = validadorJsonSchema(jsonData, schemaGenerico);
        expect(result.valid).toEqual(true);
        expect(result.errors).toBeNull();
    });

    test('deve retornar status invalido com mensagens de erro em português', () => {
        const jsonData = {
            name: 'John Doe',
            age: '30',
        };

        const result = validadorJsonSchema(jsonData, schemaGenerico);
        console.log(result);
        expect(result).toBeDefined();
        expect(result.valid).toEqual(false);
        expect(result.errors[0].message).toMatch(/deve ser um número/);
    });

    test('deve retornar resultado invalido com mensagens de erro em português, propriedade obrigatória', () => {
        const jsonData = {
            name: 'John Doe',
        };

        const result = validadorJsonSchema(jsonData, schemaGenerico);
        expect(result).toBeDefined();
        expect(result.valid).toEqual(false);
        expect(result.errors[0].message).toMatch(/deve ter a propriedade obrigatória age/);
    });

    test('deve retornar status valido', () => {
        const payload = {
            dados: {
                ib_aegypti: 100,
                ib_albopictus: 50,
                iip_aegypti: 75,
                iip_albopictus: 25,
                classificacoes_estrato_iip_aegypti: [
                    {
                        quantidade: 30,
                        percentual: 40,
                        risco: 'alto',
                    },
                    {
                        quantidade: 20,
                        percentual: 27,
                        risco: 'médio',
                    },
                    {
                        quantidade: 15,
                        percentual: 20,
                        risco: 'baixo',
                    },
                    {
                        quantidade: 5,
                        percentual: 7,
                        risco: 'muito baixo',
                    },
                ],
                criadouros_aegypti: [
                    {
                        criadouro: {
                            sigla: 'TP',
                        },
                        quantidade: 10,
                    },
                    {
                        criadouro: {
                            sigla: 'LT',
                        },
                        quantidade: 20,
                    },
                    {
                        criadouro: {
                            sigla: 'C',
                        },
                        quantidade: 5,
                    },
                ],
            },
            ib_aegypti: 100,
            ib_albopictus: 50,
            iip_aegypti: 75,
            iip_albopictus: 25,
            organizacao: 'orgaaaa1',
            municipio_ibge: '1234567',
            municipio_nome: 'Exemplo',
            municipio_uf: 'SP',
            periodo_fim: '2023-04-30',
            periodo_inicio: '2023-04-01',
        };
        const result = validadorJsonSchema(payload, validadorJsonSchema.schemaLiraa);
        expect(result.valid).toEqual(true);
        expect(result.errors).toBeNull();
    });

    test('deve retornar status valido string', () => {
        const payload = '';

        const result = validadorJsonSchema(payload, validadorJsonSchema.schemaLiraa);

        expect(result.valid).toEqual(false);
        expect(result.errors).toEqual([
            {
                instancePath: '',
                schemaPath: '#/type',
                keyword: 'type',
                params: {type: 'object'},
                message: 'deve ser object',
            },
        ]);
    });

    test('deve retornar resultado invalido com mensagens de erro em português, schema liraa', () => {
        const jsonData = {};

        const result = validadorJsonSchema(jsonData, validadorJsonSchema.schemaLiraa);
        expect(result).toBeDefined();
        expect(result.valid).toEqual(false);
        expect(result.errors).toEqual([
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória dados',
                params: {
                    missingProperty: 'dados',
                },
                schemaPath: '#/required',
            },
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória organizacao',
                params: {
                    missingProperty: 'organizacao',
                },
                schemaPath: '#/required',
            },
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória municipio_nome',
                params: {
                    missingProperty: 'municipio_nome',
                },
                schemaPath: '#/required',
            },
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória municipio_uf',
                params: {
                    missingProperty: 'municipio_uf',
                },
                schemaPath: '#/required',
            },
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória periodo_fim',
                params: {
                    missingProperty: 'periodo_fim',
                },
                schemaPath: '#/required',
            },
            {
                instancePath: '',
                keyword: 'required',
                message: 'deve ter a propriedade obrigatória periodo_inicio',
                params: {
                    missingProperty: 'periodo_inicio',
                },
                schemaPath: '#/required',
            },
        ]);
    });

    test('envio de Honduras como o app manda (municipio_ibge null) passa no schema e no território', () => {
        const {territorioDoRegistro} = require('./territorio');
        const criadouros = ['A1', 'A2', 'B', 'C', 'D1', 'D2', 'E'].map((sigla, i) => ({quantidade: i ? 0 : 1, criadouro: {sigla}}));
        const payload = {
            municipio_uf: 'Francisco Morazán',
            municipio_nome: 'Distrito Central',
            municipio_ibge: null,
            periodo_inicio: '2026-12-01',
            periodo_fim: '2026-12-31',
            tipo: 'LIRAa',
            dados: {
                iip_aegypti: 0.4, ib_aegypti: 0.4, iip_albopictus: 0, ib_albopictus: 0,
                classificacoes_estrato_iip_aegypti: [
                    {quantidade: 1, percentual: 100, risco: 'Baixo'},
                    {quantidade: 0, percentual: 0, risco: 'Médio'},
                    {quantidade: 0, percentual: 0, risco: 'Alto'},
                ],
                criadouros_aegypti: criadouros,
            },
            organizacao: '87urgld3',
            pais: 'HN',
            municipio_codigo: 'HN0801',
            regiao_codigo: 'HN08',
        };
        const result = validadorJsonSchema(payload, validadorJsonSchema.schemaLiraa);
        expect(result.errors).toBeNull();
        expect(territorioDoRegistro(payload)).toEqual({pais: 'HN', regiao: 'HN08', municipio: 'HN0801'});
    });

    describe('F-API-001: corpo do envio dentro do esquema', () => {
        const valido = () => ({
            organizacao: 'orgaaaa1', municipio_ibge: 1302603, municipio_nome: 'Manaus', municipio_uf: 'AM',
            tipo: 'LIRAa', pais: 'BR', periodo_inicio: '2026-03-02', periodo_fim: '2026-03-06',
            dados: {
                iip_aegypti: 1.2, ib_aegypti: 1.5, iip_albopictus: 0, ib_albopictus: 0,
                classificacoes_estrato_iip_aegypti: [{quantidade: 2, percentual: 50, risco: 'Baixo'}],
                criadouros_aegypti: [{quantidade: 3, criadouro: {sigla: 'A2'}}],
            },
        });
        const valida = (corpo) => validadorJsonSchema(corpo, validadorJsonSchema.schemaLiraa).valid;

        test('o corpo que o app manda passa', () => {
            expect(valida(valido())).toBe(true);
        });

        test('campo a mais, lista que o processador usa faltando, texto longo ou lista grande: recusado', () => {
            expect(valida({...valido(), extra: 1})).toBe(false);
            const semLista = valido();
            delete semLista.dados.criadouros_aegypti;
            expect(valida(semLista)).toBe(false);
            expect(valida({...valido(), municipio_nome: 'x'.repeat(201)})).toBe(false);
            const muitos = valido();
            muitos.dados.criadouros_aegypti = Array(51).fill({quantidade: 1, criadouro: {sigla: 'A1'}});
            expect(valida(muitos)).toBe(false);
            const semSigla = valido();
            semSigla.dados.criadouros_aegypti = [{quantidade: 1, criadouro: {}}];
            expect(valida(semSigla)).toBe(false);
        });
    });
});
