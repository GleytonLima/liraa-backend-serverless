'use strict';

/** Erro que vira resposta HTTP com o código dado (o handler responde com a mensagem). */
class ErroHttp extends Error {
    constructor(statusCode, titulo, mensagem, extra = {}) {
        super(mensagem);
        this.name = 'ErroHttp';
        this.statusCode = statusCode;
        this.titulo = titulo;
        this.extra = extra;
    }
}

/** Erro causado pela requisição (cursor, id, território ou campo inválido): 400. */
class ErroRequisicao extends ErroHttp {
    constructor(mensagem) {
        super(400, 'Requisição inválida', mensagem);
        this.name = 'ErroRequisicao';
    }
}

/** Sem permissão na organização: 403. */
class ErroProibido extends ErroHttp {
    constructor(mensagem) {
        super(403, 'Acesso negado', mensagem);
        this.name = 'ErroProibido';
    }
}

/** Organização, membro ou convite inexistente (ou convite vencido): 404. */
class ErroNaoEncontrado extends ErroHttp {
    constructor(mensagem) {
        super(404, 'Não encontrado', mensagem);
        this.name = 'ErroNaoEncontrado';
    }
}

/** Regra que impede a operação (ex.: tirar o último dono): 409. */
class ErroConflito extends ErroHttp {
    constructor(mensagem, extra = {}) {
        super(409, 'Conflito', mensagem, extra);
        this.name = 'ErroConflito';
    }
}

/** Limite de uso atingido (ex.: "Enviar agora" 3 vezes em 24 horas): 429, com quando libera. */
class ErroLimite extends ErroHttp {
    constructor(mensagem, extra = {}) {
        super(429, 'Limite atingido', mensagem, extra);
        this.name = 'ErroLimite';
    }
}

module.exports = {ErroHttp, ErroRequisicao, ErroProibido, ErroNaoEncontrado, ErroConflito, ErroLimite};
