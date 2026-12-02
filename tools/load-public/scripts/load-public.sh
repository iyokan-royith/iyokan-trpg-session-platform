#!/usr/bin/env bash
set -Eeuo pipefail

PACKAGE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ROOT="${LOAD_APP_ROOT:-$(cd "$PACKAGE_ROOT/../.." && pwd)}"
if [[ ! -f "$APP_ROOT/package.json" || ! -d "$APP_ROOT/src/server" ]]; then echo "Expected repo root with package.json and src/server: $APP_ROOT" >&2; exit 2; fi
RUN_ID="${LOAD_RUN_ID:-$(date +%Y%m%d-%H%M%S)}"
if [[ ! "$RUN_ID" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then echo "Invalid LOAD_RUN_ID" >&2; exit 2; fi
MEASURE="${LOAD_MEASURE_DIR:-$PACKAGE_ROOT/measurements/run-${RUN_ID}}"
IMAGE="trpg-load-public-${RUN_ID}:node26"
CONTAINER="trpg-load-public-${RUN_ID}"
PORT_FILE="$MEASURE/host-port.txt"
MEMORY_LIMIT_BYTES="${LOAD_MEMORY_BYTES:-2147483648}"
MEMORY_SWAP_BYTES="${LOAD_SWAP_BYTES:-$MEMORY_LIMIT_BYTES}"
MAX_TOTAL_IMAGE_BYTES="${LOAD_MAX_TOTAL_IMAGE_BYTES:-1073741824}"
CLIENT_TIMEOUT_SECONDS="${LOAD_CLIENT_TIMEOUT_SECONDS:-600}"
mkdir -p "$MEASURE"
if [[ ! "$MEMORY_LIMIT_BYTES" =~ ^[1-9][0-9]*$ || ! "$MEMORY_SWAP_BYTES" =~ ^[1-9][0-9]*$ || ! "$MAX_TOTAL_IMAGE_BYTES" =~ ^[1-9][0-9]*$ || ! "$CLIENT_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "memory, image cap, and timeout values must be positive integers" >&2
  exit 2
fi
if (( MEMORY_SWAP_BYTES < MEMORY_LIMIT_BYTES )); then
  echo "LOAD_SWAP_BYTES must be >= LOAD_MEMORY_BYTES" >&2
  exit 2
fi
if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "Refusing to touch existing container $CONTAINER" >&2
  exit 2
fi
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "Refusing to reuse existing image $IMAGE; choose a fresh dedicated name" >&2
  exit 2
fi
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
printf '%s\n' "$PORT" > "$PORT_FILE"
ADMIN_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')"
printf '%s\n' "$(date --iso-8601=seconds)" > "$MEASURE/start-time.txt"
{
  printf 'host_os='; uname -a
  printf 'node='; node --version
  printf 'npm='; npm --version
  printf 'docker='; docker version --format '{{.Client.Version}} / {{.Server.Version}}'
  printf 'host_meminfo='; awk '/MemTotal|MemAvailable/ {printf "%s=%s%s ", $1, $2, $3}' /proc/meminfo; printf '\n'
  printf 'requested_container_memory_bytes=%s; requested_container_memory_swap_bytes=%s\n' "$MEMORY_LIMIT_BYTES" "$MEMORY_SWAP_BYTES"
  printf 'container_port=18789; host_loopback_port=%s\n' "$PORT"
  printf 'public_rate_limit_overrides: RATE_LIMIT_ROOM_CREATE_MAX=500 RATE_LIMIT_WS_CONNECT_MAX=500 RATE_LIMIT_IMAGE_UPLOAD_MAX=500; windows remain 3600000/600000/600000ms\n'
  printf 'ADMIN_KEY=generated, local-only, redacted\n'
} > "$MEASURE/environment.txt"
CLEANED=0
capture_evidence() {
  if ! docker container inspect "$CONTAINER" >/dev/null 2>&1; then return 0; fi
  docker logs "$CONTAINER" > "$MEASURE/server-console.log" 2>&1 || true
  docker inspect --format '{{json .State}}' "$CONTAINER" > "$MEASURE/container-state.json" 2>&1 || true
  docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{json .NetworkSettings.Ports}}' "$CONTAINER" > "$MEASURE/container-config.json" 2>&1 || true
  docker stats --no-stream --format '{{json .}}' "$CONTAINER" > "$MEASURE/docker-stats-final.json" 2>&1 || true
  python3 "$PACKAGE_ROOT/scripts/classify-load-failure.py" "$MEASURE" > "$MEASURE/classifier-console.json" 2>&1 || true
}
cleanup() {
  if [[ "$CLEANED" == 1 ]]; then return 0; fi
  CLEANED=1
  capture_evidence
  docker stop "$CONTAINER" >/dev/null 2>&1 || true
  docker rm "$CONTAINER" >/dev/null 2>&1 || true
  docker image rm "$IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

BUILD_CONTEXT="${LOAD_DOCKER_CONTEXT:-$APP_ROOT}"
if [[ ! -f "$BUILD_CONTEXT/package.json" || ! -d "$BUILD_CONTEXT/src/server" ]]; then echo "Invalid Docker build context: $BUILD_CONTEXT" >&2; exit 2; fi
docker build --pull -f "$PACKAGE_ROOT/Dockerfile" -t "$IMAGE" "$BUILD_CONTEXT" 2>&1 | tee "$MEASURE/docker-build.log"
SERVER_TEST_ENV=()
if [[ -n "${LOAD_BCDICE_SYSTEMS:-}" ]]; then SERVER_TEST_ENV+=(-e "LOAD_BCDICE_SYSTEMS=$LOAD_BCDICE_SYSTEMS"); fi
docker run -d \
  --name "$CONTAINER" \
  --memory="$MEMORY_LIMIT_BYTES" --memory-swap="$MEMORY_SWAP_BYTES" \
  -p "127.0.0.1:${PORT}:18789" \
  -e SERVER_PROFILE=public -e HOST=0.0.0.0 -e PORT=18789 \
  -e MAX_TOTAL_IMAGE_BYTES="$MAX_TOTAL_IMAGE_BYTES" -e LOAD_MAX_TOTAL_IMAGE_BYTES="$MAX_TOTAL_IMAGE_BYTES" \
  -e ADMIN_KEY="$ADMIN_KEY" \
  -e RATE_LIMIT_ROOM_CREATE_MAX=500 -e RATE_LIMIT_ROOM_CREATE_WINDOW_MS=3600000 \
  -e RATE_LIMIT_WS_CONNECT_MAX=500 -e RATE_LIMIT_WS_CONNECT_WINDOW_MS=600000 \
  -e RATE_LIMIT_IMAGE_UPLOAD_MAX=500 -e RATE_LIMIT_IMAGE_UPLOAD_WINDOW_MS=600000 \
  "${SERVER_TEST_ENV[@]}" \
  -v "$MEASURE:/app/measurements" \
  "$IMAGE" node --import tsx scripts/load-public-server.mjs | tee "$MEASURE/container-id.txt"

ready=0
for _ in $(seq 1 1800); do
  if docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q '^false$'; then
    capture_evidence
    echo "Server exited before ready; see server-console.log and server.jsonl" >&2
    exit 1
  fi
  if grep -q '"ready":true' <(docker logs "$CONTAINER" 2>&1); then ready=1; break; fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  capture_evidence
  echo "Timed out waiting for full BCDice preload" >&2
  exit 1
fi
capture_evidence
printf '%s\n' "$(date --iso-8601=seconds)" > "$MEASURE/ready-time.txt"

set +e
LOAD_MEASURE_DIR="$MEASURE" ADMIN_KEY="$ADMIN_KEY" LOAD_MAX_TOTAL_IMAGE_BYTES="$MAX_TOTAL_IMAGE_BYTES" timeout --kill-after=10s "${CLIENT_TIMEOUT_SECONDS}s" node "$PACKAGE_ROOT/scripts/load-public-two-round.mjs" "http://127.0.0.1:$PORT" 2>&1 | tee "$MEASURE/client-console.log"
client_status=${PIPESTATUS[0]}
set -e
printf '%s\n' "$client_status" > "$MEASURE/client-exit-code.txt"
capture_evidence
if [[ "$client_status" -ne 0 ]]; then exit "$client_status"; fi
