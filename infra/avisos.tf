# Avisos no aparelho por Web Push (ADR-0020; spec notificacoes, F-NOT-001 a F-NOT-006).
#
# As chaves VAPID vêm dos secrets VAPID_PUBLICA e VAPID_PRIVADA do GitHub. Sem elas, as Lambdas
# não mandam avisos (o resto funciona). Trocar a chave invalida todas as inscrições dos aparelhos.

variable "vapid_publica" {
  description = "Chave pública VAPID (secret VAPID_PUBLICA); a mesma vai no build do app"
  type        = string
  default     = ""
}

variable "vapid_privada" {
  description = "Chave privada VAPID (secret VAPID_PRIVADA)"
  type        = string
  default     = ""
  sensitive   = true
}

variable "lambda_function_lembretes_name" {
  description = "Lambda diária do lembrete de ciclo (F-NOT-004)"
  default     = "liraa_lembretes"
}

locals {
  variaveis_avisos = {
    VAPID_PUBLICA = var.vapid_publica
    VAPID_PRIVADA = var.vapid_privada
  }
}

# Quem manda avisos lê membros e inscrições e apaga inscrições vencidas (404/410).
data "aws_iam_policy_document" "tabela_levantamentos_avisos" {
  statement {
    effect    = "Allow"
    actions   = ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:DeleteItem"]
    resources = [aws_dynamodb_table.levantamentos.arn]
  }
}

resource "aws_iam_policy" "tabela_levantamentos_avisos" {
  name   = "liraa_tabela_levantamentos_avisos"
  policy = data.aws_iam_policy_document.tabela_levantamentos_avisos.json
}

resource "aws_iam_role_policy_attachment" "processamento_avisos" {
  role       = aws_iam_role.role_lambda_processamento.name
  policy_arn = aws_iam_policy.tabela_levantamentos_avisos.arn
}

# Lembrete de ciclo: uma vez por dia, às 12h UTC
data "aws_iam_policy_document" "lambda_lembretes_policy" {
  statement {
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "role_lambda_lembretes" {
  name               = "liraa_role_for_lambda_lembretes"
  assume_role_policy = data.aws_iam_policy_document.assume_role.json
}

resource "aws_iam_policy" "lambda_lembretes_policy" {
  name   = "liraa_lambda_lembretes_policy"
  policy = data.aws_iam_policy_document.lambda_lembretes_policy.json
}

resource "aws_iam_role_policy_attachment" "lambda_lembretes_policy" {
  role       = aws_iam_role.role_lambda_lembretes.name
  policy_arn = aws_iam_policy.lambda_lembretes_policy.arn
}

resource "aws_iam_role_policy_attachment" "lembretes_avisos" {
  role       = aws_iam_role.role_lambda_lembretes.name
  policy_arn = aws_iam_policy.tabela_levantamentos_avisos.arn
}

resource "aws_lambda_function" "lambda_lembretes" {
  filename         = "../src/app.zip"
  function_name    = var.lambda_function_lembretes_name
  role             = aws_iam_role.role_lambda_lembretes.arn
  handler          = "lembretes.handler"
  memory_size      = 128
  timeout          = 60
  source_code_hash = data.archive_file.app.output_base64sha256
  runtime          = "nodejs22.x"

  environment {
    variables = merge({ TABELA_LEVANTAMENTOS = aws_dynamodb_table.levantamentos.name }, local.variaveis_avisos)
  }
}

resource "aws_cloudwatch_log_group" "lambda_lembretes" {
  name              = "/aws/lambda/${var.lambda_function_lembretes_name}"
  retention_in_days = 30
}

resource "aws_cloudwatch_event_rule" "lembretes" {
  name                = "liraa-lembretes-diario"
  description         = "Lembrete de ciclo (F-NOT-004), todo dia às 12h UTC"
  schedule_expression = "cron(0 12 * * ? *)"
}

resource "aws_cloudwatch_event_target" "lembretes" {
  rule = aws_cloudwatch_event_rule.lembretes.name
  arn  = aws_lambda_function.lambda_lembretes.arn
}

resource "aws_lambda_permission" "lembretes_eventbridge" {
  statement_id  = "liraa-lembretes-eventbridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lambda_lembretes.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.lembretes.arn
}
