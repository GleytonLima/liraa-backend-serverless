# AGENTS.md — liraa-backend-serverless

Backend serverless do LIRAa na AWS (us-east-1), provisionado com Terraform: API Gateway com
autorizador Cognito → Lambda de validação → SNS → SQS → Lambda de processamento → DynamoDB.
Uma terceira Lambda (`gerenciar-levantamentos`) lista, exclui e exporta envios e cuida de
organizações, convites e exclusão de conta, com permissão pelo papel na organização (ADR-0018).

## Antes de mudar qualquer coisa, leia o liraa-docs

As specs, as regras de negócio e as decisões de arquitetura **não** ficam neste repositório. A fonte
de verdade é o repositório **liraa-docs**:

- Local: `../liraa-docs` (mesma pasta-mãe deste repositório)
- GitHub: https://github.com/GleytonLima/liraa-docs

Leia, nesta ordem:

1. `liraa-docs/specs/README.md` — como as specs e os IDs `RN-*` funcionam;
2. `liraa-docs/specs/dominio/` — regras de negócio que a validação deve respeitar;
3. `liraa-docs/adr/README.md` — decisões já tomadas, em especial a
   [ADR-0005](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0005-backend-serverless-na-aws.md)
   (serverless), a
   [ADR-0014](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0014-dynamodb-no-lugar-do-mongodb-atlas.md)
   (DynamoDB; as chaves ganharam o prefixo `ORG#` na ADR-0018), a
   [ADR-0007](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0007-autenticacao-com-cognito.md)
   (Cognito, login só com Google) e a
   [ADR-0018](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0018-organizacoes-multi-tenant.md)
   (organizações).

## Regras de trabalho

- Spec primeiro: mudança de comportamento começa com PR no `liraa-docs`.
- **Push na `main` faz deploy na AWS** com `terraform apply -auto-approve`
  (`.github/workflows/deploy.yml`; só arquivos `.md` são ignorados). Não faça push sem
  autorização explícita.
- Na AWS, use apenas operações de leitura, a menos que o pedido seja explícito.
- Nunca grave credenciais da AWS em arquivos; elas vêm de variáveis e secrets. As Lambdas acessam
  o DynamoDB pela permissão IAM, sem senha.
- A API de envios segue `liraa-docs/specs/funcionalidades/api-envios.md` (F-API): paginação por
  cursor, sem total.

## Comandos

```bash
cd lambda && npm ci
npm test              # jest
npm run lint
cd ../infra && terraform plan   # só leitura; apply é feito pelo CI
```

## Mapa do código

- `lambda/validador.js`, `lambda/validador-json-schema.js` — validação do envio
- `lambda/processador.js` — grava no DynamoDB e avisa dono e gestor do envio novo
- `lambda/avisos.js` — avisos por Web Push (ADR-0020, spec `notificacoes.md`): textos em pt/es/en,
  destinatários pelos membros da organização; `semFalhar` impede que um aviso derrube a ação
- `lambda/agendados.js` — Lambda a cada 15 minutos (EventBridge) dos avisos agendados das organizações (F-NOT-004)
- `lambda/gerenciar-levantamentos.js` — envios, organizações, convites e conta (permissão por papel
  na organização, ADR-0018)
- `lambda/registro.js` — registro (log) sem dados pessoais (spec F-LOG em
  `liraa-docs/specs/funcionalidades/registro-de-erros.md`): use `registro.info`/`registro.erro`,
  nunca `console.log` com evento, token, claims ou corpo do envio
- `lambda/territorio.js` — códigos de território (país, região, município) usados nos filtros
- `lambda/adapters/` — acesso ao DynamoDB (`database-adapter.js`, `organizacoes-adapter.js`,
  `avisos-adapter.js` com inscrições e avisos agendados), ao
  SNS e ao Cognito (`cognito-adapter.js`, exclusão de conta)
- `lambda/scripts/migrar-organizacao.js` — migração dos envios antigos para uma organização
- `infra/*.tf` — API Gateway, Lambdas, SNS, SQS, Cognito, DynamoDB (`dynamodb.tf`); alarmes de erro
  e de DLQ por e-mail em `alertas.tf` (secret `ALERTAS_EMAIL`); avisos e agendados em `avisos.tf`
  (secrets `VAPID_PUBLICA` e `VAPID_PRIVADA`; trocar a chave invalida as inscrições)
- `docs/Alvarães-AM.lira` — exemplo real do arquivo do sistema oficial
