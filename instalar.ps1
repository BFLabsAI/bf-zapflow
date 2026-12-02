# Instalador do ZapFlow OS (Windows).
# 1. Confere o Node.js: se não tiver, instala; se for antigo, atualiza (via winget).
# 2. Instala as dependências e gera a interface.
# Uso (PowerShell, dentro da pasta do ZapFlow):
#   powershell -ExecutionPolicy Bypass -File instalar.ps1

$ErrorActionPreference = 'Continue' # erros de comandos externos são conferidos pelo $LASTEXITCODE
$Minimo = [version]'22.13.0'
$Log = Join-Path $env:TEMP ("zapflow-instalar-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))

function Passo($t) { Write-Host "`n> $t" -ForegroundColor White }
function Ok($t) { Write-Host $t -ForegroundColor Green }
function Aviso($t) { Write-Host $t -ForegroundColor Yellow }
function Falhou($titulo, [string[]]$linhas) {
  Write-Host "`nX $titulo" -ForegroundColor Red
  foreach ($l in $linhas) { Write-Host "  $l" }
  Write-Host "`n  Detalhes do erro ficaram em: $Log"
  Write-Host "  Duvida? Manda esse arquivo no grupo: https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV`n"
  exit 1
}
function VersaoNode {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try { return [version]((& node -v).TrimStart('v')) } catch { return $null }
}
function RecarregarPath {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function InstalarNode($acao) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Falhou "Nao consegui $acao o Node: o winget nao existe neste Windows." @(
      "Baixe o Node LTS em https://nodejs.org (botao LTS), instale,",
      "feche e abra o PowerShell e rode o instalador de novo.")
  }
  Passo "Baixando o Node.js LTS pelo winget (pode pedir permissao de administrador)"
  if ($acao -eq 'atualizar') {
    & winget upgrade --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements *>> $Log
    if ($LASTEXITCODE -ne 0) {
      # Node instalado por fora do winget: instala o LTS por cima.
      & winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements *>> $Log
    }
  } else {
    & winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements *>> $Log
  }
  RecarregarPath
  $nova = VersaoNode
  if (-not $nova -or $nova -lt $Minimo) {
    Falhou "Nao consegui $acao o Node.js (versao agora: $(if ($nova) { $nova } else { 'nenhuma' }))." @(
      "Feche e abra o PowerShell e rode o instalador de novo.",
      "Se continuar, baixe o Node LTS em https://nodejs.org e instale na mao.")
  }
  Ok "OK Node.js v$nova pronto."
}

Set-Location $PSScriptRoot
Write-Host 'ZapFlow OS - instalador' -ForegroundColor White

# 1. Node.js
Passo "Conferindo o Node.js (precisa do $Minimo ou mais novo)"
$atual = VersaoNode
if ($atual -and $atual -ge $Minimo) {
  Ok "OK Node.js v$atual ja esta numa versao boa."
} elseif ($atual) {
  Aviso "Seu Node.js e o v$atual, antigo para o ZapFlow. Vou atualizar."
  InstalarNode 'atualizar'
} else {
  Aviso 'Nao achei o Node.js. Vou instalar.'
  InstalarNode 'instalar'
}

# 2. Dependências e interface
Passo 'Instalando as dependencias (npm ci)'
& npm ci *>> $Log
if ($LASTEXITCODE -ne 0) { Falhou 'O npm ci falhou.' @('Confira a internet e rode o instalador de novo.', 'Se continuar, apague a pasta node_modules e tente outra vez.') }
Ok 'OK Dependencias instaladas.'

Passo 'Gerando a interface (npm run build)'
& npm run build *>> $Log
if ($LASTEXITCODE -ne 0) { Falhou 'O build da interface falhou.' @('Rode o instalador de novo; se continuar, manda o log no grupo.') }
Ok 'OK Interface pronta.'

Remove-Item $Log -ErrorAction SilentlyContinue
Write-Host "`nOK ZapFlow instalado." -ForegroundColor Green
Write-Host '  Para abrir: npm start e acesse http://127.0.0.1:4180'
