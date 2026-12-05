resource "aws_cognito_user_pool" "example" {
  name = "example-user-pool"
  # Os usuários ficam no pool: um engano no Terraform não pode apagá-lo
  deletion_protection        = "ACTIVE"
  auto_verified_attributes   = []
  email_verification_message = "Código de verificação: {####}"
  email_verification_subject = "Verificação de e-mail"
  # Login só com Google (ADR-0007): ninguém se cadastra com usuário e senha. As contas do Google
  # continuam sendo criadas no primeiro login.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }
  password_policy {
    temporary_password_validity_days = 7
    minimum_length                   = 6
    require_uppercase                = false
    require_symbols                  = false
    require_numbers                  = false
  }
}

resource "aws_cognito_identity_provider" "google" {
  user_pool_id  = aws_cognito_user_pool.example.id
  provider_name = "Google"
  provider_type = "Google"


  provider_details = {
    client_id        = var.google_client_id
    client_secret    = var.google_client_secret
    authorize_scopes = "profile email openid"
    # Valores que o Cognito preenche sozinho para o Google. Declarados aqui para o plano não
    # mostrar a cada deploy que vai "apagá-los" (ele apagava, e o Cognito voltava a preencher).
    attributes_url                = "https://people.googleapis.com/v1/people/me?personFields="
    attributes_url_add_attributes = "true"
    authorize_url                 = "https://accounts.google.com/o/oauth2/v2/auth"
    oidc_issuer                   = "https://accounts.google.com"
    token_request_method          = "POST"
    token_url                     = "https://www.googleapis.com/oauth2/v4/token"
  }

  idp_identifiers = ["accounts.google.com"]

  attribute_mapping = {
    email    = "email"
    name     = "name"
    username = "sub"
  }
}

resource "aws_cognito_user_pool_domain" "example" {
  domain       = "liraadev"
  user_pool_id = aws_cognito_user_pool.example.id
}

resource "aws_cognito_user_pool_client" "example" {
  depends_on                           = [aws_cognito_identity_provider.google]
  name                                 = "example-app-client"
  user_pool_id                         = aws_cognito_user_pool.example.id
  allowed_oauth_flows_user_pool_client = true
  # Login só pelo Google (ADR-0007): nenhum fluxo de usuário e senha
  explicit_auth_flows           = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  generate_secret               = false
  allowed_oauth_flows           = ["code"]
  allowed_oauth_scopes = [
    "email",
    "openid",
    "profile"
  ]
  # Desenvolvimento (localhost) usa o cliente "liraa-desenvolvimento"
  callback_urls = [
    "https://liraa-app.web.app",
    "https://liraa.maolabs.com.br"
  ]
  supported_identity_providers = ["Google"]

  access_token_validity  = 3600
  id_token_validity      = 60
  refresh_token_validity = 10

  token_validity_units {
    access_token  = "seconds"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# Cliente do app rodando no computador de quem desenvolve (ng serve), separado do de produção
resource "aws_cognito_user_pool_client" "desenvolvimento" {
  depends_on                           = [aws_cognito_identity_provider.google]
  name                                 = "liraa-desenvolvimento"
  user_pool_id                         = aws_cognito_user_pool.example.id
  allowed_oauth_flows_user_pool_client = true
  explicit_auth_flows                  = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  generate_secret                      = false
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["email", "openid", "profile"]
  callback_urls                        = ["http://localhost:4200"]
  supported_identity_providers         = ["Google"]

  access_token_validity  = 3600
  id_token_validity      = 60
  refresh_token_validity = 10

  token_validity_units {
    access_token  = "seconds"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

output "cognito_cliente_desenvolvimento" {
  description = "clientId do environment.ts do app (desenvolvimento)"
  value       = aws_cognito_user_pool_client.desenvolvimento.id
}

# Grupos e usuários de exemplo removidos: as permissões são por organização (ADR-0018) e o
# login é só com Google (ADR-0007).

resource "aws_cognito_user_pool_ui_customization" "example" {
  css        = ".label-customizable {font-weight: 400;}"
  image_file = filebase64("logo.png")

  user_pool_id = aws_cognito_user_pool_domain.example.user_pool_id
}
