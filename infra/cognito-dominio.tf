# Domínio próprio do login (Cognito): login.maolabs.com.br no lugar de
# liraadev.auth.us-east-1.amazoncognito.com, que aparece na tela de consentimento do Google.
# O DNS de maolabs.com.br fica no GoDaddy, então são duas etapas:
#   1. Este certificado (ACM, sempre em us-east-1, porque o Cognito o usa num CloudFront). A
#      validação é um CNAME no GoDaddy (saída "login_certificado_validacao").
#   2. Com o certificado emitido, o domínio do Cognito (a seguir, quando for criado) e um CNAME
#      login -> distribuição do CloudFront.
# Custo: certificado público do ACM é gratuito; o Cognito não cobra pelo domínio próprio.

resource "aws_acm_certificate" "login" {
  domain_name       = "login.maolabs.com.br"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

output "login_certificado_validacao" {
  description = "CNAME a criar no GoDaddy para validar o certificado de login.maolabs.com.br"
  value = [
    for o in aws_acm_certificate.login.domain_validation_options : {
      nome  = o.resource_record_name
      tipo  = o.resource_record_type
      valor = o.resource_record_value
    }
  ]
}

# Etapa 2: domínio próprio no Cognito, com o certificado já emitido. O prefixo "liraadev" continua
# existindo, mas o Cognito passa a anunciar este domínio no openid-configuration. Antes de aplicar:
# no Google Cloud, o cliente OAuth precisa aceitar https://login.maolabs.com.br/oauth2/idpresponse.
# Depois: CNAME login -> saída "login_cloudfront" no GoDaddy.
resource "aws_cognito_user_pool_domain" "login" {
  domain          = "login.maolabs.com.br"
  certificate_arn = aws_acm_certificate.login.arn
  user_pool_id    = aws_cognito_user_pool.example.id
}

output "login_cloudfront" {
  description = "Destino do CNAME login.maolabs.com.br no GoDaddy"
  value       = aws_cognito_user_pool_domain.login.cloudfront_distribution
}
