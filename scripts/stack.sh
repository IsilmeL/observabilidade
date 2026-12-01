#!/usr/bin/env bash
# Start, stop and check the whole Agent Portal stack with one command.
# Works on macOS (arm64) and Linux/WSL2 (x86_64). See RUNBOOK.md.
#
#   scripts/stack.sh up [--no-frontend]   Node 24 + npm ci + Docker + containers + frontend
#   scripts/stack.sh deploy [version]     run the published GHCR images (default: latest), no build
#   scripts/stack.sh down [--vm]          stop the containers (--vm: also stop Colima on macOS)
#   scripts/stack.sh status               containers, images, memory and endpoints
#
# deploy pins every Node service to [version]; pin one service with its own variable, e.g.
#   CORE_BUSINESS_VERSION=1.0.2 scripts/stack.sh deploy 1.0.1
#
# Colima VM size on macOS (used only when this script starts Colima):
#   COLIMA_CPU (default 4), COLIMA_MEMORY in GiB (default 4), COLIMA_DISK in GiB (default 40)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

COLIMA_CPU="${COLIMA_CPU:-4}"
COLIMA_MEMORY="${COLIMA_MEMORY:-4}"
COLIMA_DISK="${COLIMA_DISK:-40}"
# The containers can reach about 2.9 GiB in total; the Docker VM needs some on top.
MIN_DOCKER_MEM_BYTES=3758096384 # 3.5 GiB, what a 4 GiB VM reports as MemTotal
# Node services built by the pipeline and published as ghcr.io/isilmel/observabilidade-<service>.
NODE_SERVICES="external-provider agent-adapter core-business api-gateway"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

ensure_node() {
  local want
  want="$(tr -d '[:space:]' < .nvmrc)"
  if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" = "$want" ]; then
    return
  fi
  # nvm is a shell function, so it is not loaded in scripts; load it from the usual places.
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  local nvm_sh
  for nvm_sh in "$NVM_DIR/nvm.sh" /opt/homebrew/opt/nvm/nvm.sh /usr/local/opt/nvm/nvm.sh; do
    if [ -s "$nvm_sh" ]; then
      set +u
      # shellcheck disable=SC1090
      . "$nvm_sh"
      nvm install >/dev/null
      nvm use >/dev/null
      set -u
      break
    fi
  done
  command -v node >/dev/null 2>&1 || die "Node.js $want not found. Install nvm and run 'nvm install' (RUNBOOK.md, step 1)."
  [ "$(node -p 'process.versions.node.split(".")[0]')" = "$want" ] \
    || die "Node.js $want is required, found $(node -v). Run 'nvm install'."
}

ensure_deps() {
  # npm ci writes node_modules/.package-lock.json; reinstall when it is missing or older than the lockfile.
  if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    info "Installing dependencies (npm ci)"
    npm ci
  fi
}

ensure_docker() {
  command -v docker >/dev/null 2>&1 || die "docker CLI not found (RUNBOOK.md, step 1)."
  if ! docker info >/dev/null 2>&1; then
    if [ "$(uname -s)" = "Darwin" ] && command -v colima >/dev/null 2>&1; then
      if colima list 2>/dev/null | grep -q '^default'; then
        info "Starting Colima (${COLIMA_CPU} CPUs, ${COLIMA_MEMORY} GiB)"
        colima start --cpu "$COLIMA_CPU" --memory "$COLIMA_MEMORY"
      else
        info "Creating the Colima VM (${COLIMA_CPU} CPUs, ${COLIMA_MEMORY} GiB, ${COLIMA_DISK} GiB disk)"
        colima start --cpu "$COLIMA_CPU" --memory "$COLIMA_MEMORY" --disk "$COLIMA_DISK" \
          --vm-type vz --mount-type virtiofs
      fi
    else
      die "Docker is not running. Start Docker Desktop, OrbStack, Colima or the Docker Engine service."
    fi
  fi
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 not found (RUNBOOK.md, step 1)."

  local mem
  mem="$(docker info --format '{{.MemTotal}}')"
  if [ "$mem" -lt "$MIN_DOCKER_MEM_BYTES" ]; then
    warn "Docker has $((mem / 1048576)) MiB of memory; the stack needs a 4 GiB VM."
    if [ "$(uname -s)" = "Darwin" ] && command -v colima >/dev/null 2>&1; then
      warn "Resize it with: colima stop && colima start --memory 4"
    fi
  fi
}

wait_for() { # url, name
  local i
  for i in $(seq 1 60); do
    if curl -fsS -o /dev/null "$1" 2>/dev/null; then return 0; fi
    sleep 2
  done
  die "$2 did not answer at $1. See: docker compose logs"
}

wait_backend() {
  wait_for http://localhost:3001/health "api-gateway"
  wait_for http://localhost:3000/api/health "Grafana"
  wait_for http://localhost:13133 "otel-collector"
}

print_images() {
  local svc id image
  for svc in $NODE_SERVICES; do
    id="$(docker compose ps -q "$svc" 2>/dev/null || true)"
    if [ -n "$id" ]; then
      image="$(docker inspect --format '{{.Config.Image}}' "$id")"
      printf '    %-18s %s\n' "$svc" "$image"
    else
      printf '    %-18s %s\n' "$svc" "not running"
    fi
  done
}

cmd_up() {
  local frontend=1
  for arg in "$@"; do
    case "$arg" in
      --no-frontend) frontend=0 ;;
      *) die "unknown option: $arg" ;;
    esac
  done

  ensure_node
  ensure_deps
  ensure_docker

  info "Building and starting the containers"
  docker compose up -d --build --wait --wait-timeout 300

  wait_backend
  info "Backend ready"
  echo "    Grafana:  http://localhost:3000  (Dashboards -> Agent Portal)"
  echo "    Gateway:  http://localhost:3001"
  echo "    Frontend: http://localhost:5173  (use localhost, not 127.0.0.1)"

  [ "$frontend" = 1 ] || return 0
  if curl -fsS -o /dev/null http://localhost:5173 2>/dev/null; then
    info "Frontend already running on :5173"
    return 0
  fi
  info "Starting the frontend (Ctrl+C stops it; the containers keep running)"
  exec npm run dev --workspace=services/frontend
}

cmd_deploy() {
  [ "$#" -le 1 ] || die "usage: scripts/stack.sh deploy [version]"
  export APP_VERSION="${1:-latest}"
  ensure_docker

  info "Pulling the published images (version $APP_VERSION)"
  # shellcheck disable=SC2086 # NODE_SERVICES is a list of names
  docker compose pull $NODE_SERVICES
  info "Starting the containers from the published images (no build)"
  docker compose up -d --no-build --wait --wait-timeout 300

  wait_backend
  info "Deployed. Images running:"
  print_images
  echo "    Grafana:  http://localhost:3000  (Dashboards -> Agent Portal)"
  echo "    Gateway:  http://localhost:3001"
}

cmd_down() {
  local vm=0
  for arg in "$@"; do
    case "$arg" in
      --vm) vm=1 ;;
      *) die "unknown option: $arg" ;;
    esac
  done
  if docker info >/dev/null 2>&1; then
    info "Stopping the containers (telemetry data is erased)"
    docker compose down
  fi
  if [ "$vm" = 1 ] && [ "$(uname -s)" = "Darwin" ] && command -v colima >/dev/null 2>&1; then
    info "Stopping Colima"
    colima stop
  fi
}

check() { # url, name
  if curl -fsS -o /dev/null "$1" 2>/dev/null; then echo "    up    $2 ($1)"; else echo "    down  $2 ($1)"; fi
}

cmd_status() {
  docker info >/dev/null 2>&1 || die "Docker is not running."
  docker compose ps --format 'table {{.Name}}\t{{.Image}}\t{{.Status}}'
  echo
  docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}'
  echo
  echo "Docker VM memory: $(( $(docker info --format '{{.MemTotal}}') / 1048576 )) MiB"
  check http://localhost:3001/health "api-gateway"
  check http://localhost:3000/api/health "Grafana"
  check http://localhost:13133 "otel-collector"
  check http://localhost:5173 "frontend"
}

case "${1:-up}" in
  up) shift || true; cmd_up "$@" ;;
  deploy) shift; cmd_deploy "$@" ;;
  down) shift; cmd_down "$@" ;;
  status) cmd_status ;;
  -h|--help|help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown command: $1 (use up, deploy, down or status)" ;;
esac
