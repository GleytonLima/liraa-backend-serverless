# LIRAa Backend Serverless

## Contexto

Este projeto é o backend serverless do aplicativo LIRAa, que apoia o Levantamento Rápido de Índices
para Aedes aegypti (LIRAa) e o Levantamento de Índice Amostral (LIA) em municípios do Brasil, da
América Latina e de países de língua portuguesa. Ele recebe os envios dos levantamentos e cuida das
organizações, dos convites e da exclusão de conta. O aplicativo nasceu como trabalho acadêmico (TCC).

A documentação (specs, regras de negócio e decisões de arquitetura) fica no
[liraa-docs](https://gleytonlima.github.io/liraa-docs/). Para trabalhar no código, leia o
[AGENTS.md](AGENTS.md).

## Tecnologias

O projeto foi desenvolvido utilizando as seguintes recursos da AWS:

- AWS Lambda
- AWS API Gateway
- AWS Cognito (login só com Google)
- AWS SNS
- AWS SQS
- Amazon DynamoDB (tabela `liraa-levantamentos`, criada pelo Terraform; ver a ADR-0014 no liraa-docs)
- Amazon CloudWatch (logs por 30 dias, sem dados pessoais, e alarmes de erro e de DLQ que avisam por
  e-mail pelo tópico SNS `liraa-alertas`; ver `infra/alertas.tf`)

## Testes

É preciso ter o Node.js 22. As dependências e os testes ficam na pasta `lambda`:

```bash
cd lambda
npm ci
npm test
```


## Banco local

Para rodar as Lambdas na máquina (`lambda/run-local.js`, `lambda/run-local-processador.js`), suba o
DynamoDB Local e crie a tabela com as mesmas chaves e índices de `infra/dynamodb.tf`:

```bash
docker compose -f docker/docker-compose.yaml up -d
aws dynamodb create-table --endpoint-url http://localhost:8000 --region us-east-1 \
  --table-name liraa-levantamentos \
  --attribute-definitions AttributeName=PK,AttributeType=S AttributeName=SK,AttributeType=S \
    AttributeName=GSI1PK,AttributeType=S AttributeName=GSI1SK,AttributeType=S \
    AttributeName=GSI2PK,AttributeType=S AttributeName=GSI2SK,AttributeType=S \
  --key-schema AttributeName=PK,KeyType=HASH AttributeName=SK,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST \
  --global-secondary-indexes \
    'IndexName=por-uf,KeySchema=[{AttributeName=GSI1PK,KeyType=HASH},{AttributeName=GSI1SK,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
    'IndexName=por-ano,KeySchema=[{AttributeName=GSI2PK,KeyType=HASH},{AttributeName=GSI2SK,KeyType=RANGE}],Projection={ProjectionType=ALL}'
export DYNAMODB_ENDPOINT=http://localhost:8000
```

## Implantação manual

Neste projeto utilizamos o terraform para a implantação dos recursos na AWS. Para implantar manualmente, é necessário ter o terraform instalado na máquina. Além disso, é necessário configurar
as credenciais da AWS no arquivo `~/.aws/credentials`. Renove periodicamente as credenciais da AWS e não compartilhe as credenciais de longo prazo com ninguém.

As seguintes variáveis de ambiente são necessárias para a implantação:

```
export AWS_PROFILE=liraa
export TF_VAR_google_client_id=seu cliente id criado via console do google
export TF_VAR_google_client_secret=seu cliente secret criado via console do google
export TF_VAR_alertas_email=e-mail que recebe os alarmes   # opcional; no CI vem do secret ALERTAS_EMAIL
export TF_VAR_vapid_publica=...   # avisos (ADR-0020); no CI vêm dos secrets VAPID_PUBLICA e VAPID_PRIVADA
export TF_VAR_vapid_privada=...   # sem as duas, nenhum aviso sai (o resto funciona)
```

Depois, na pasta `infra`, rode `terraform init` e `terraform apply`. No dia a dia isso não é
necessário: cada push na `main` (exceto mudanças só em `.md`) faz o deploy pelo GitHub Actions.


## Implantação Automatizada - Github Actions

No Github Actions para fazer o deploy do backend, não usamos credenciais de longo prazo. Em vez disso, usamos credenciais temporárias geradas pelo AWS Security Token Service (STS).

Para fazer isso, usamos a ação `aws-actions/configure-aws-credentials@v4` para configurar as credenciais temporárias.

```yaml
- name: Configure AWS credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    aws-region: us-east-1
```

### Recomendações de segurança 

Recomendamos seguir as práticas recomendadas do Amazon IAM para as credenciais da AWS usadas nos fluxos de trabalho do GitHub Actions, incluindo: 
- Não armazene credenciais no código do seu repositório. 
- Conceda privilégio mínimo às credenciais usadas nos fluxos de trabalho do GitHub Actions.
- Conceda apenas as permissões necessárias para executar as ações em seus fluxos de trabalho do GitHub Actions. 
- Não assuma papéis excessivamente permissivos, mesmo para testes. 
- Monitore a atividade das credenciais usadas nos fluxos de trabalho do GitHub Actions. 
- Use credenciais temporárias quando possível. 
- Alterne periodicamente todas as credenciais de longo prazo que você usa.

### Referências

- https://github.com/aws-actions/configure-aws-credentials

- https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services
