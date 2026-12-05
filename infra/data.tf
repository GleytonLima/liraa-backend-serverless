data "aws_caller_identity" "current" {}

resource "null_resource" "npm_install" {
  provisioner "local-exec" {
    command     = "${path.module}/scripts/install-dependencies.sh"
    interpreter = ["bash"]
  }
  triggers = {
    always_run = "${timestamp()}"
  }
}

data "archive_file" "app" {
  type        = "zip"
  output_path = "../src/app.zip"
  source_dir  = "../lambda/"
  # Só o que roda nas Lambdas: fora testes, cobertura, scripts e execução local
  excludes = [
    "**/*.test.js",
    "adapters/tabela-em-memoria.js",
    "coverage/**",
    "scripts/**",
    "run-local*.js",
  ]

  depends_on = [
    null_resource.npm_install
  ]
}
