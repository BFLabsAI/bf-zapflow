#!/usr/bin/env bash
# Instalador do ZapFlow OS (macOS e Linux).
# 1. Confere o Node.js: se não tiver, instala; se for antigo, atualiza (via nvm, sem sudo).
# 2. Instala as dependências e gera a interface.
# Uso: ./instalar.sh
set -u

MINIMO="22.13.0"
NVM_VERSAO="v0.40.3"
LOG="$(mktemp "${TMPDIR:-/tmp}/zapflow-instalar.XXXXXX")"

verde() { printf '\033[32m%s\033[0m\n' "$1"; }
amarelo() { printf '\033[33m%s\033[0m\n' "$1"; }
passo() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }

falhou() {
  printf '\n\033[31m✖ %s\033[0m\n' "$1"
  shift
  for linha in "$@"; do printf '  %s\n' "$linha"; done
  printf '\n  Detalhes do erro ficaram em: %s\n' "$LOG"
  printf '  Dúvida? Manda esse arquivo no grupo: https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV\n\n'
  exit 1
}

# "22.13.0" >= "22.13.0" ?
versao_ok() {
  local atual="${1#v}" a b c x y z
  IFS=. read -r a b c <<<"$atual"
  IFS=. read -r x y z <<<"$MINIMO"
  a=${a:-0}; b=${b:-0}; c=${c:-0}
  if ((a != x)); then ((a > x)); return; fi
  if ((b != y)); then ((b > y)); return; fi
  ((c >= z))
}

carregar_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
  command -v nvm >/dev/null 2>&1
}

instalar_node() {
  local acao="$1" # "instalar" ou "atualizar"
  if ! carregar_nvm; then
    passo "Baixando o nvm (gerenciador de versões do Node, fica só na sua pasta, sem sudo)"
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSAO/install.sh" | bash >>"$LOG" 2>&1
    elif command -v wget >/dev/null 2>&1; then
      wget -qO- "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSAO/install.sh" | bash >>"$LOG" 2>&1
    else
      falhou "Não consegui $acao o Node: falta o curl (ou o wget) para baixar." \
        "Instale o curl, ou baixe o Node LTS direto em https://nodejs.org," \
        "feche e abra o terminal e rode ./instalar.sh de novo."
    fi
    carregar_nvm || falhou "Não consegui $acao o Node: o nvm não instalou." \
      "Baixe o Node LTS direto em https://nodejs.org," \
      "feche e abra o terminal e rode ./instalar.sh de novo."
  fi

  passo "Baixando o Node.js LTS (pode levar 1 ou 2 minutos)"
  if ! nvm install --lts >>"$LOG" 2>&1; then
    falhou "Não consegui $acao o Node.js." \
      "Geralmente é internet instável ou falta de espaço no disco. Tente de novo em instantes." \
      "Se continuar, baixe o Node LTS em https://nodejs.org e rode ./instalar.sh de novo."
  fi
  nvm alias default 'lts/*' >>"$LOG" 2>&1
  nvm use default >>"$LOG" 2>&1
  hash -r
  local nova
  nova="$(node -v 2>/dev/null)"
  if [ -z "$nova" ] || ! versao_ok "$nova"; then
    falhou "O Node até foi baixado, mas o terminal continua usando outra versão (${nova:-nenhuma})." \
      "Feche e abra o terminal e rode ./instalar.sh de novo." \
      "Se o erro voltar, desinstale o Node antigo e instale o LTS de https://nodejs.org."
  fi
  verde "✓ Node.js $nova pronto."
  amarelo "  Nos próximos terminais ele já vem certo. Se algum comando disser 'node: command not found', feche e abra o terminal."
}

cd "$(dirname "$0")" || falhou "Não achei a pasta do ZapFlow."
printf '\033[1mZapFlow OS · instalador\033[0m\n'

# ── 1. Node.js ─────────────────────────────────────────────
passo "Conferindo o Node.js (precisa do $MINIMO ou mais novo)"
carregar_nvm || true
if command -v node >/dev/null 2>&1; then
  ATUAL="$(node -v)"
  if versao_ok "$ATUAL"; then
    verde "✓ Node.js $ATUAL já está numa versão boa."
  else
    amarelo "Seu Node.js é o $ATUAL, antigo para o ZapFlow. Vou atualizar."
    instalar_node "atualizar"
  fi
else
  amarelo "Não achei o Node.js. Vou instalar."
  instalar_node "instalar"
fi

# ── 2. Dependências e interface ────────────────────────────
passo "Instalando as dependências (npm ci)"
npm ci >>"$LOG" 2>&1 || falhou "O npm ci falhou." \
  "Confira a internet e rode ./instalar.sh de novo." \
  "Se continuar, apague a pasta node_modules e tente outra vez."
verde "✓ Dependências instaladas."

passo "Gerando a interface (npm run build)"
npm run build >>"$LOG" 2>&1 || falhou "O build da interface falhou." "Rode ./instalar.sh de novo; se continuar, manda o log no grupo."
verde "✓ Interface pronta."

rm -f "$LOG"
printf '\n\033[32m\033[1m✓ ZapFlow instalado.\033[0m\n'
printf '  Para abrir: \033[1mnpm start\033[0m e acesse http://127.0.0.1:4180\n\n'
