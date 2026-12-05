#!/bin/bash

# navegar até a pasta das lambdas
cd ../lambda

# instalar as dependências com o npm
# só as dependências de produção, exatamente as do package-lock, sem scripts de instalação
npm ci --omit=dev --ignore-scripts
