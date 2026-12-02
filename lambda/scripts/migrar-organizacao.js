'use strict';
/**
 * Migração dos envios antigos para uma organização (ADR-0018; spec organizacoes, F-ORG-007).
 *
 * Envios gravados antes (PK `MUN#<ibge>`, índices `UF#<uf>` e `ANO#<ano>`, mapa `MAPA#<ano>`) vão
 * para a organização dada, com as chaves novas, e os antigos são apagados. Sem `--org`, cria a
 * organização com o dono informado. Pode ser repetida: itens já no formato novo não são tocados.
 *
 * Uso (com credenciais da AWS no ambiente):
 *   node scripts/migrar-organizacao.js --dono-sub <sub> --dono-email <email> [--nome "LIRAa Brasil"]
 *   node scripts/migrar-organizacao.js --org <id> [--aplicar]
 * Sem --aplicar, só mostra o que faria (e não cria a organização).
 */
const {DynamoDBClient} = require('@aws-sdk/client-dynamodb');
const {DynamoDBDocumentClient, DeleteCommand, PutCommand, ScanCommand} = require('@aws-sdk/lib-dynamodb');
const {territorioDoRegistro} = require('../territorio');

const ENVIO_ANTIGO = /^MUN#\d{7}$/;
const MAPA_ANTIGO = /^MAPA#\d{4}$/;

const novoId = (id, org) => (/^\d{7}\./.test(String(id)) ? `${org}.BR${id}` : id);

/**
 * Versão nova de um item antigo, ou null se o item não é um envio ou resumo antigo.
 * @param {object} item item da tabela
 * @param {string} org id da organização de destino
 * @return {object|null} item no formato novo
 */
function converterItem(item, org) {
    if (ENVIO_ANTIGO.test(item.PK)) {
        const territorio = territorioDoRegistro({...item.registro, pais: 'BR'});
        const periodo = item.SK.split('#')[1];
        const {municipio} = territorio;
        return {
            ...item,
            organizacao: org,
            territorio,
            _id: novoId(item._id, org),
            PK: `ORG#${org}#MUN#${municipio}`,
            GSI1PK: `ORG#${org}#REG#${territorio.regiao}`,
            GSI1SK: `${periodo}#${municipio}`,
            GSI2PK: `ORG#${org}#ANO#BR#${periodo.substring(0, 4)}`,
            GSI2SK: `${periodo}#${municipio}`,
        };
    }
    if (MAPA_ANTIGO.test(item.PK)) {
        const territorio = territorioDoRegistro({municipio_ibge: item.SK, pais: 'BR'});
        return {
            ...item,
            territorio,
            _id: novoId(item._id, org),
            PK: `ORG#${org}#MAPA#BR#${item.PK.substring(5)}`,
            SK: territorio.municipio,
        };
    }
    return null;
}

/**
 * Itens da organização do mantenedor (organização, membro dono e filiação).
 * @param {string} org id
 * @param {object} dono {sub, email, nome}
 * @param {string} nome nome da organização
 * @return {object[]} itens a gravar
 */
function itensDaOrganizacao(org, dono, nome) {
    const agora = new Date().toISOString();
    return [
        {PK: `ORG#${org}`, SK: 'META', nome, pais: 'BR', treinamento: false, criadaEm: agora, criadaPor: dono.sub},
        {
            PK: `ORG#${org}`, SK: `MEMBRO#${dono.sub}`,
            papel: 'dono', nome: dono.nome, email: dono.email, entrouEm: agora,
        },
        {PK: `USUARIO#${dono.sub}`, SK: `ORG#${org}`, papel: 'dono'},
    ];
}

/**
 * Percorre a tabela e migra os itens antigos para a organização.
 * @param {object} cliente DynamoDBDocumentClient
 * @param {string} tabela nome da tabela
 * @param {string} org id da organização de destino
 * @param {boolean} aplicar false só conta
 * @return {Promise<number>} itens migrados (ou que seriam)
 */
async function migrar(cliente, tabela, org, aplicar) {
    let migrados = 0;
    let inicio;
    do {
        const pagina = await cliente.send(new ScanCommand({TableName: tabela, ExclusiveStartKey: inicio}));
        for (const item of pagina.Items ?? []) {
            const novo = converterItem(item, org);
            if (!novo) {
                continue;
            }
            console.log(`${item.PK} ${item.SK} -> ${novo.PK} ${novo.SK}`);
            if (aplicar) {
                await cliente.send(new PutCommand({TableName: tabela, Item: novo}));
                await cliente.send(new DeleteCommand({TableName: tabela, Key: {PK: item.PK, SK: item.SK}}));
            }
            migrados++;
        }
        inicio = pagina.LastEvaluatedKey;
    } while (inicio);
    return migrados;
}

const argumento = (nome) => {
    const i = process.argv.indexOf(`--${nome}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
};

async function principal() {
    const aplicar = process.argv.includes('--aplicar');
    const tabela = process.env.TABELA_LEVANTAMENTOS || 'liraa-levantamentos';
    const cliente = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    let org = argumento('org');
    if (!org) {
        const sub = argumento('dono-sub');
        const email = argumento('dono-email');
        if (!sub || !email) {
            throw new Error('Informe --org <id> ou --dono-sub <sub> --dono-email <email>');
        }
        org = 'liraabr1';
        const nome = argumento('nome') || 'LIRAa Brasil';
        console.log(`Organização ${org} ("${nome}"), dono ${email}`);
        if (aplicar) {
            for (const Item of itensDaOrganizacao(org, {sub, email, nome: email.split('@')[0]}, nome)) {
                await cliente.send(new PutCommand({TableName: tabela, Item}));
            }
        }
    }
    const n = await migrar(cliente, tabela, org, aplicar);
    console.log(`${n} itens ${aplicar ? 'migrados' : 'a migrar (use --aplicar)'} para a organização ${org}`);
}

module.exports = {converterItem, itensDaOrganizacao, migrar};

if (require.main === module) {
    principal().catch((erro) => {
        console.error(erro.message);
        process.exitCode = 1;
    });
}
