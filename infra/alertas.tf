# Alertas por e-mail quando o servidor falha (spec F-LOG no liraa-docs).
#
# - Erros: as Lambdas registram falhas inesperadas com console.error (lambda/registro.js); a linha
#   sai com ERROR e um filtro de métrica conta essas linhas. Recusas previstas (400, 403, 404, 409)
#   não contam.
# - DLQ: um envio que falhou 3 vezes no processamento vai para a fila de mensagens mortas e não
#   aparece no painel. Qualquer mensagem lá é envio perdido até alguém reprocessar.
#
# O e-mail vem do secret ALERTAS_EMAIL do GitHub (o repositório é público). Sem ele, os alarmes
# existem mas ninguém é avisado. A AWS manda um e-mail de confirmação na primeira vez.

variable "alertas_email" {
  description = "E-mail que recebe os alertas (secret ALERTAS_EMAIL no GitHub); vazio = sem inscrição"
  type        = string
  default     = ""
  sensitive   = true
}

locals {
  grupos_de_log = {
    validador   = aws_cloudwatch_log_group.lambda_validador.name
    processador = aws_cloudwatch_log_group.lambda_processador.name
    gerenciar   = aws_cloudwatch_log_group.lambda_gerenciar_levantamentos.name
    lembretes   = aws_cloudwatch_log_group.lambda_lembretes.name
  }
}

resource "aws_sns_topic" "alertas" {
  name = "liraa-alertas"
}

resource "aws_sns_topic_subscription" "alertas_email" {
  count     = nonsensitive(var.alertas_email != "") ? 1 : 0
  topic_arn = aws_sns_topic.alertas.arn
  protocol  = "email"
  endpoint  = var.alertas_email
}

resource "aws_cloudwatch_log_metric_filter" "erros" {
  for_each       = local.grupos_de_log
  name           = "liraa-erros-${each.key}"
  log_group_name = each.value
  pattern        = "ERROR"

  metric_transformation {
    name          = "ErrosNoServidor"
    namespace     = "LIRAa"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "erros" {
  alarm_name          = "liraa-erros-no-servidor"
  alarm_description   = "Falha inesperada numa Lambda do LIRAa. Veja o CloudWatch Logs (evento *.falha, campo codigo)."
  namespace           = "LIRAa"
  metric_name         = "ErrosNoServidor"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
}

resource "aws_cloudwatch_metric_alarm" "dlq" {
  alarm_name          = "liraa-envio-na-dlq"
  alarm_description   = "Envio na fila liraa-registros-validados-dlq: falhou 3 vezes no processamento e não foi gravado."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.liraa_registros_validados_deadletter.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  ok_actions          = [aws_sns_topic.alertas.arn]
}
