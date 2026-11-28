# AGENTS.md — liraa-backend-serverless

Backend serverless do LIRAa na AWS (us-east-1), provisionado com Terraform: API Gateway com
autorizador Cognito → Lambda de validação → SNS → SQS → Lambda de processamento → MongoDB Atlas.
Uma terceira Lambda lista e exclui envios para administradores.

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
   [ADR-0006](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0006-mongodb-atlas-e-charts.md)
   (MongoDB Atlas) e a
   [ADR-0007](https://github.com/GleytonLima/liraa-docs/blob/main/adr/0007-autenticacao-com-cognito.md)
   (Cognito).

## Regras de trabalho

- Spec primeiro: mudança de comportamento começa com PR no `liraa-docs`.
- **Push na `main` faz deploy na AWS** com `terraform apply -auto-approve`
  (`.github/workflows/deploy.yml`; só arquivos `.md` são ignorados). Não faça push sem
  autorização explícita.
- Na AWS, use apenas operações de leitura, a menos que o pedido seja explícito.
- Nunca grave credenciais do MongoDB ou da AWS em arquivos; elas vêm de variáveis e secrets.
- O cluster MongoDB Atlas é da camada gratuita e pausa por inatividade.

## Comandos

```bash
cd lambda && npm ci
npm test              # jest
npm run lint
cd ../infra && terraform plan   # só leitura; apply é feito pelo CI
```

## Mapa do código

- `lambda/validador.js`, `lambda/validador-json-schema.js` — validação do envio
- `lambda/processador.js` — grava no MongoDB
- `lambda/gerenciar-levantamentos.js` — GET/DELETE para `admin-group`
- `lambda/adapters/` — acesso ao MongoDB e ao SNS
- `infra/*.tf` — API Gateway, Lambdas, SNS, SQS, Cognito, secrets
- `docs/Alvarães-AM.lira` — exemplo real do arquivo do sistema oficial
