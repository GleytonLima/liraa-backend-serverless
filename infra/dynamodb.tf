# Envios do LIRAa (ADR-0014). Uma tabela, dois índices e um item de resumo por município e ano.
# Capacidade provisionada pequena: tabela e índices somam 15 unidades de leitura e 15 de escrita,
# dentro da camada gratuita permanente (25 e 25).
resource "aws_dynamodb_table" "levantamentos" {
  name           = var.tabela_levantamentos_name
  billing_mode   = "PROVISIONED"
  read_capacity  = 5
  write_capacity = 5
  hash_key       = "PK"
  range_key      = "SK"

  deletion_protection_enabled = true

  # Recuperação a um ponto no tempo (últimos 35 dias)
  point_in_time_recovery {
    enabled = true
  }

  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  attribute {
    name = "GSI1PK"
    type = "S"
  }

  attribute {
    name = "GSI1SK"
    type = "S"
  }

  attribute {
    name = "GSI2PK"
    type = "S"
  }

  attribute {
    name = "GSI2SK"
    type = "S"
  }

  # Envios por UF, ordenados pela data de início do período.
  global_secondary_index {
    name            = "por-uf"
    hash_key        = "GSI1PK"
    range_key       = "GSI1SK"
    projection_type = "ALL"
    read_capacity   = 5
    write_capacity  = 5
  }

  # Envios por ano, ordenados pela data de início do período.
  global_secondary_index {
    name            = "por-ano"
    hash_key        = "GSI2PK"
    range_key       = "GSI2SK"
    projection_type = "ALL"
    read_capacity   = 5
    write_capacity  = 5
  }
}

data "aws_iam_policy_document" "tabela_levantamentos_escrita" {
  statement {
    effect = "Allow"
    actions = [
      "dynamodb:PutItem",
    ]
    resources = [aws_dynamodb_table.levantamentos.arn]
  }
}

data "aws_iam_policy_document" "tabela_levantamentos_gestao" {
  statement {
    effect = "Allow"
    actions = [
      "dynamodb:Query",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:DeleteItem",
      # Exclusão de conta (F-CONTA-001) e de organização (F-ORG-005): percorre a tabela
      "dynamodb:Scan",
      "dynamodb:UpdateItem",
      # Troca de papel e saída de um dono (F-ORG-004): transação que confere o outro dono
      "dynamodb:ConditionCheckItem",
    ]
    resources = [
      aws_dynamodb_table.levantamentos.arn,
      "${aws_dynamodb_table.levantamentos.arn}/index/*",
    ]
  }
}

# Validação do envio (F-ORG-005): lê a filiação de quem envia à organização
data "aws_iam_policy_document" "tabela_levantamentos_leitura" {
  statement {
    effect    = "Allow"
    actions   = ["dynamodb:GetItem"]
    resources = [aws_dynamodb_table.levantamentos.arn]
  }
}

resource "aws_iam_policy" "tabela_levantamentos_leitura" {
  name   = "liraa_tabela_levantamentos_leitura"
  policy = data.aws_iam_policy_document.tabela_levantamentos_leitura.json
}

resource "aws_iam_role_policy_attachment" "validacao_tabela" {
  role       = aws_iam_role.role_lambda_validacao.name
  policy_arn = aws_iam_policy.tabela_levantamentos_leitura.arn
}

resource "aws_iam_policy" "tabela_levantamentos_escrita" {
  name   = "liraa_tabela_levantamentos_escrita"
  policy = data.aws_iam_policy_document.tabela_levantamentos_escrita.json
}

resource "aws_iam_policy" "tabela_levantamentos_gestao" {
  name   = "liraa_tabela_levantamentos_gestao"
  policy = data.aws_iam_policy_document.tabela_levantamentos_gestao.json
}

resource "aws_iam_role_policy_attachment" "processamento_tabela" {
  role       = aws_iam_role.role_lambda_processamento.name
  policy_arn = aws_iam_policy.tabela_levantamentos_escrita.arn
}

resource "aws_iam_role_policy_attachment" "gerenciar_tabela" {
  role       = aws_iam_role.role_lambda_gerenciar_levantamentos.name
  policy_arn = aws_iam_policy.tabela_levantamentos_gestao.arn
}
