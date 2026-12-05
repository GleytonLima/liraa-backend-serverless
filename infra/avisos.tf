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

variable "lambda_function_agendados_name" {
  description = "Lambda dos avisos agendados das organizações, a cada 15 minutos (F-NOT-004)"
  default     = "liraa_avisos_agendados"
}

locals {
  variaveis_avisos = {
    VAPID_PUBLICA = var.vapid_publica
    VAPID_PRIVADA = var.vapid_privada
  }
}

# Quem manda avisos lê membros, inscrições e avisos agendados e apaga os vencidos e os já enviados.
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

# Avisos agendados (F-NOT-004): a cada 15 minutos manda os do horário e regrava os que repetem
data "aws_iam_policy_document" "lambda_agendados_policy" {
  statement {
    effect    = "Allow"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.lambda_agendados.arn}:*"]
  }
  statement {
    effect    = "Allow"
    actions   = ["dynamodb:PutItem"]
    resources = [aws_dynamodb_table.levantamentos.arn]
  }
}

resource "aws_iam_role" "role_lambda_agendados" {
  name               = "liraa_role_for_lambda_agendados"
  assume_role_policy = data.aws_iam_policy_document.assume_role.json
}

resource "aws_iam_policy" "lambda_agendados_policy" {
  name   = "liraa_lambda_agendados_policy"
  policy = data.aws_iam_policy_document.lambda_agendados_policy.json
}

resource "aws_iam_role_policy_attachment" "lambda_agendados_policy" {
  role       = aws_iam_role.role_lambda_agendados.name
  policy_arn = aws_iam_policy.lambda_agendados_policy.arn
}

resource "aws_iam_role_policy_attachment" "agendados_avisos" {
  role       = aws_iam_role.role_lambda_agendados.name
  policy_arn = aws_iam_policy.tabela_levantamentos_avisos.arn
}

resource "aws_lambda_function" "lambda_agendados" {
  filename         = "../src/app.zip"
  function_name    = var.lambda_function_agendados_name
  role             = aws_iam_role.role_lambda_agendados.arn
  handler          = "agendados.handler"
  memory_size      = 128
  timeout          = 60
  source_code_hash = data.archive_file.app.output_base64sha256
  runtime          = "nodejs22.x"

  environment {
    variables = merge({ TABELA_LEVANTAMENTOS = aws_dynamodb_table.levantamentos.name }, local.variaveis_avisos)
  }
}

resource "aws_cloudwatch_log_group" "lambda_agendados" {
  name              = "/aws/lambda/${var.lambda_function_agendados_name}"
  retention_in_days = 30
}

resource "aws_cloudwatch_event_rule" "agendados" {
  name                = "liraa-avisos-agendados"
  description         = "Avisos agendados das organizações (F-NOT-004), a cada 15 minutos"
  schedule_expression = "cron(0/15 * * * ? *)"
}

resource "aws_cloudwatch_event_target" "agendados" {
  rule = aws_cloudwatch_event_rule.agendados.name
  arn  = aws_lambda_function.lambda_agendados.arn
}

resource "aws_lambda_permission" "agendados_eventbridge" {
  statement_id  = "liraa-agendados-eventbridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lambda_agendados.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.agendados.arn
}
