'use strict';
/**
 * Usuários do login (Amazon Cognito). Exclusão de conta: spec F-CONTA-001 no liraa-docs.
 */
const {CognitoIdentityProviderClient, AdminDeleteUserCommand} = require('@aws-sdk/client-cognito-identity-provider');
const registro = require('../registro');

// Apaga o usuário do user pool. `username` é o cognito:username do token (no login com Google,
// "Google_<id>").
async function excluirUsuario(username) {
    if (!username) {
        throw new Error('Usuário sem nome de usuário');
    }
    const cliente = new CognitoIdentityProviderClient({});
    await cliente.send(new AdminDeleteUserCommand({UserPoolId: process.env.USER_POOL_ID, Username: username}));
    // Sem o nome de usuário no registro: ele traz o identificador da conta Google (F-LOG).
    registro.info('conta.excluida');
}

module.exports = {excluirUsuario};
