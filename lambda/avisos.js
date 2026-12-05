'use strict';
/**
 * Avisos no aparelho por Web Push (ADR-0020; spec notificacoes, F-NOT-002 a F-NOT-005).
 *
 * Os destinatários são os membros da organização com os papéis do aviso que ligaram o tipo de aviso
 * em algum aparelho. O texto sai no idioma guardado em cada inscrição. Uma falha ao avisar nunca
 * derruba a ação principal (entrar na organização, gravar o envio): quem chama usa `semFalhar`.
 * O registro (F-LOG) guarda só contagens.
 */
const webpush = require('web-push');
const orgs = require('./adapters/organizacoes-adapter');
const avisosAdapter = require('./adapters/avisos-adapter');
const registro = require('./registro');

const SITE = 'https://liraa.maolabs.com.br';
const ICONE = `${SITE}/assets/icons/icon-192x192.png`;
const LOCALE = {pt: 'pt-BR', es: 'es', en: 'en'};

const PAPEL = {
    pt: {dono: 'dono', gestor: 'gestor', agente: 'agente'},
    es: {dono: 'propietario', gestor: 'gestor', agente: 'agente'},
    en: {dono: 'owner', gestor: 'manager', agente: 'agent'},
};

const TEXTOS = {
    entrada: {
        pt: (p) => [
            `Nova pessoa em ${p.organizacao}`,
            `${p.nome} entrou em ${p.organizacao} como ${PAPEL.pt[p.papel]}.`,
        ],
        es: (p) => [
            `Nueva persona en ${p.organizacao}`,
            `${p.nome} entró en ${p.organizacao} como ${PAPEL.es[p.papel]}.`,
        ],
        en: (p) => [`New member in ${p.organizacao}`, `${p.nome} joined ${p.organizacao} as ${PAPEL.en[p.papel]}.`],
    },
    envio: {
        pt: (p) => [`${p.tipo} recebido`, `${p.municipio}: ${p.tipo} de ${p.mes} recebido. IIP ${p.iip}%.`],
        es: (p) => [`${p.tipo} recibido`, `${p.municipio}: ${p.tipo} de ${p.mes} recibido. IIP ${p.iip}%.`],
        en: (p) => [`${p.tipo} received`, `${p.municipio}: ${p.tipo} for ${p.mes} received. HII ${p.iip}%.`],
    },
};

/**
 * Nome do mês no idioma ("março", "marzo", "March"), com ou sem o ano.
 * @param {number} mes de 1 a 12
 * @param {string} idioma pt, es ou en
 * @param {number} [ano] ano, se for para mostrar ("mar/2026" vira "março de 2026")
 * @return {string} nome
 */
function nomeDoMes(mes, idioma, ano) {
    const data = new Date(Date.UTC(ano ?? 2000, mes - 1, 15));
    const opcoes = ano ? {month: 'long', year: 'numeric', timeZone: 'UTC'} : {month: 'long', timeZone: 'UTC'};
    return new Intl.DateTimeFormat(LOCALE[idioma] ?? 'pt-BR', opcoes).format(data);
}

const formatarIip = (iip, idioma) =>
    new Intl.NumberFormat(LOCALE[idioma] ?? 'pt-BR', {maximumFractionDigits: 1}).format(Number(iip) || 0);

/**
 * Chaves VAPID das variáveis da Lambda; sem elas, os avisos ficam desligados.
 * @return {boolean} se dá para mandar avisos
 */
function configurado() {
    const {VAPID_PUBLICA, VAPID_PRIVADA} = process.env;
    if (!VAPID_PUBLICA || !VAPID_PRIVADA) {
        return false;
    }
    webpush.setVapidDetails(SITE, VAPID_PUBLICA, VAPID_PRIVADA);
    return true;
}

/**
 * Carga no formato do service worker do Angular (`ngsw`): a notificação e o que fazer ao tocar.
 * @param {string[]} titulo e corpo
 * @param {string} url caminho do app aberto ao tocar
 * @param {string} etiqueta avisos com a mesma etiqueta se substituem na bandeja
 * @return {string} JSON
 */
function carga([titulo, corpo], url, etiqueta) {
    return JSON.stringify({
        notification: {
            title: titulo,
            body: corpo,
            icon: ICONE,
            tag: etiqueta,
            renotify: true,
            data: {onActionClick: {default: {operation: 'navigateLastFocusedOrOpen', url}}},
        },
    });
}

/**
 * Manda um aviso aos membros da organização (F-NOT-002 a F-NOT-004).
 * @param {object} o
 * @param {string} o.evento nome para o registro (entrada, envio, organizacao)
 * @param {string} o.org id da organização
 * @param {string} o.tipo entradas, envios ou organizacao (a opção que a pessoa ligou)
 * @param {string[]} o.papeis papéis que recebem
 * @param {string} [o.exceto] sub de quem não recebe (quem fez a ação)
 * @param {function(string): string[]} o.texto título e corpo no idioma
 * @param {string} o.url caminho aberto ao tocar
 * @param {string} o.etiqueta etiqueta do aviso
 * @return {Promise<{enviados: number, falhas: number, vencidas: number}>} contagens
 */
async function avisarMembros({evento, org, tipo, papeis, exceto, texto, url, etiqueta}) {
    const contagem = {enviados: 0, falhas: 0, vencidas: 0};
    if (!configurado()) {
        return contagem;
    }
    const membros = (await orgs.listarMembros(org)).filter((m) => papeis.includes(m.papel) && m.sub !== exceto);
    const destinos = [];
    for (const membro of membros) {
        const inscricoes = (await avisosAdapter.inscricoesDe(membro.sub)).filter((i) => i[tipo]);
        inscricoes.forEach((inscricao) => destinos.push({membro, inscricao}));
    }
    await emParalelo(destinos, ENVIOS_SIMULTANEOS, async ({membro, inscricao}) => {
        try {
            await webpush.sendNotification(
                {endpoint: inscricao.endpoint, keys: inscricao.chaves},
                carga(texto(inscricao.idioma), url, etiqueta),
                // Urgência alta: com "normal", o Android em modo soneca segura o aviso até o
                // aparelho acordar (ele só aparecia ao abrir o app). São poucos avisos por dia.
                // Tempo limite: um serviço de push lento não pode segurar os outros avisos.
                {TTL: 24 * 60 * 60, urgency: 'high', timeout: 5000},
            );
            contagem.enviados++;
        } catch (erro) {
            if (erro?.statusCode === 404 || erro?.statusCode === 410) {
                await avisosAdapter.apagarInscricao(membro.sub, inscricao.endpoint);
                contagem.vencidas++;
            } else {
                contagem.falhas++;
            }
        }
    });
    registro.info('avisos.enviados', {aviso: evento, organizacao: org, ...contagem});
    return contagem;
}

const ENVIOS_SIMULTANEOS = 10;

/**
 * Roda `acao` para cada item, com no máximo `limite` ao mesmo tempo.
 * @param {any[]} itens lista
 * @param {number} limite quantos ao mesmo tempo
 * @param {function(any): Promise<void>} acao o que fazer com cada item
 */
async function emParalelo(itens, limite, acao) {
    let proximo = 0;
    const trabalhador = async () => {
        while (proximo < itens.length) {
            await acao(itens[proximo++]);
        }
    };
    await Promise.all(Array.from({length: Math.min(limite, itens.length)}, trabalhador));
}

/**
 * Roda o aviso sem deixar uma falha derrubar quem chamou; a falha vai para o registro.
 * @param {string} evento nome para o registro
 * @param {function(): Promise<any>} acao o aviso
 * @return {Promise<any>} o resultado, ou undefined se falhou
 */
async function semFalhar(evento, acao) {
    try {
        return await acao();
    } catch (erro) {
        registro.erro('avisos.falha', erro, {aviso: evento});
        return undefined;
    }
}

/**
 * F-NOT-002: alguém entrou na organização pelo convite.
 * @param {object} organizacao {id, nome}
 * @param {object} usuario {id, nome}
 * @param {string} papel papel com que entrou
 * @return {Promise<object>} contagens
 */
const entrada = (organizacao, usuario, papel) => avisarMembros({
    evento: 'entrada',
    org: organizacao.id,
    tipo: 'entradas',
    papeis: ['dono', 'gestor'],
    exceto: usuario.id,
    texto: (idioma) => (TEXTOS.entrada[idioma] ?? TEXTOS.entrada.pt)(
        {nome: usuario.nome, organizacao: organizacao.nome, papel},
    ),
    url: `/organizacoes/${organizacao.id}`,
    etiqueta: `entrada-${organizacao.id}`,
});

/**
 * F-NOT-003: um envio foi gravado.
 * @param {object} envio mensagem do processador ({registro, organizacao, dados_recebimento})
 * @return {Promise<object>} contagens
 */
function envioNovo(envio) {
    const {registro: r, organizacao: org} = envio;
    const tipo = String(r.tipo ?? '').toUpperCase() === 'LIA' ? 'LIA' : 'LIRAa';
    const inicio = new Date(r.periodo_inicio);
    const municipio = r.municipio_uf ? `${r.municipio_nome} – ${r.municipio_uf}` : r.municipio_nome;
    const iip = r.dados?.iip_aegypti ?? r.iip_aegypti;
    return avisarMembros({
        evento: 'envio',
        org,
        tipo: 'envios',
        papeis: ['dono', 'gestor'],
        exceto: envio.dados_recebimento?.usuario?.id,
        texto: (idioma) => (TEXTOS.envio[idioma] ?? TEXTOS.envio.pt)({
            tipo,
            municipio,
            mes: nomeDoMes(inicio.getUTCMonth() + 1, idioma, inicio.getUTCFullYear()),
            iip: formatarIip(iip, idioma),
        }),
        url: '/levantamentos/admin',
        etiqueta: `envio-${org}`,
    });
}

/**
 * F-NOT-004: aviso escrito por dono ou gestor, na hora ou agendado. Sai como foi escrito (sem
 * tradução) e vai também a quem escreveu, se ligou os avisos da organização.
 * @param {string} org id da organização
 * @param {object} aviso {id, titulo, mensagem, papeis}
 * @return {Promise<object>} contagens
 */
const daOrganizacao = (org, aviso) => avisarMembros({
    evento: 'organizacao',
    org,
    tipo: 'organizacao',
    papeis: aviso.papeis,
    texto: () => [aviso.titulo, aviso.mensagem],
    url: '/levantamentos',
    etiqueta: `aviso-${aviso.id}`,
});

module.exports = {entrada, envioNovo, daOrganizacao, semFalhar, nomeDoMes, formatarIip, carga};
