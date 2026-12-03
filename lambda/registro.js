'use strict';
/**
 * Registro (log) do servidor sem dados pessoais (spec F-LOG no liraa-docs). Cada linha é um JSON com
 * `nivel` e `evento` e só os campos que quem chama passa. Nunca vão para o registro: token, claims,
 * nome, e-mail, identificador de quem enviou nem o corpo do envio.
 *
 * Duas proteções contra descuido:
 * - campos com nome de dado pessoal (lista CAMPOS_PROIBIDOS) são descartados;
 * - todo texto passa por `limparTexto`, que troca e-mail, token JWT e usuário do Google por marcas e
 *   corta textos longos.
 *
 * `erro` usa console.error: a linha sai com ERROR, que o filtro de métrica do CloudWatch conta para o
 * alarme (infra/alertas.tf). Recusas previstas (400, 403, 404, 409) são `info`, não erro.
 */

const LIMITE_TEXTO = 300;
const LIMITE_PILHA = 8;

const CAMPOS_PROIBIDOS = new Set([
    'authorization', 'body', 'claims', 'corpo', 'email', 'headers', 'name', 'nome', 'registro',
    'sub', 'token', 'username', 'usuario',
]);

const PADROES = [
    [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-mail]'],
    [/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[token]'],
    [/Google_\d+/g, '[usuário]'],
];

/**
 * Tira dados pessoais conhecidos de um texto e corta no limite.
 * @param {*} valor texto (outros tipos viram texto)
 * @param {number} limite tamanho máximo
 * @return {string}
 */
function limparTexto(valor, limite = LIMITE_TEXTO) {
    let texto = String(valor ?? '');
    for (const [padrao, marca] of PADROES) {
        texto = texto.replace(padrao, marca);
    }
    return texto.length > limite ? `${texto.substring(0, limite)}…` : texto;
}

function limparValor(valor) {
    if (valor === null || valor === undefined || typeof valor === 'number' || typeof valor === 'boolean') {
        return valor;
    }
    if (Array.isArray(valor)) {
        return valor.slice(0, 20).map(limparValor);
    }
    if (typeof valor === 'object') {
        return limparCampos(valor);
    }
    return limparTexto(valor);
}

function limparCampos(campos = {}) {
    const limpo = {};
    for (const [chave, valor] of Object.entries(campos)) {
        if (!CAMPOS_PROIBIDOS.has(chave.toLowerCase())) {
            limpo[chave] = limparValor(valor);
        }
    }
    return limpo;
}

/**
 * Descreve um erro sem os dados dele: tipo, mensagem limpa e as primeiras linhas da pilha (só
 * arquivos e linhas do código).
 * @param {Error} erro
 * @return {{tipo: string, mensagem: string, pilha: string[]}}
 */
function descreverErro(erro) {
    const pilha = String(erro?.stack ?? '')
        .split('\n')
        .filter((linha) => linha.trim().startsWith('at '))
        .slice(0, LIMITE_PILHA)
        .map((linha) => limparTexto(linha.trim(), 200));
    return {
        tipo: limparTexto(erro?.name ?? typeof erro, 80),
        mensagem: limparTexto(erro?.message ?? erro),
        pilha,
    };
}

function linha(nivel, evento, campos) {
    return JSON.stringify({nivel, evento, ...limparCampos(campos)});
}

/**
 * Registra um fato do funcionamento normal (rota atendida, envio gravado, recusa prevista).
 * @param {string} evento nome curto do fato ("envio.gravado")
 * @param {object} campos dados sem informação pessoal
 */
function info(evento, campos) {
    console.log(linha('info', evento, campos));
}

/**
 * Registra uma falha inesperada (vira 500 ou nova tentativa da fila) e dispara o alarme.
 * @param {string} evento onde falhou ("validador.falha")
 * @param {Error} erro o erro capturado
 * @param {object} campos dados sem informação pessoal (ex.: codigo da requisição)
 */
function erro(evento, erro, campos) {
    console.error(linha('erro', evento, {...campos, erro: descreverErro(erro)}));
}

module.exports = {info, erro, limparTexto, descreverErro};
