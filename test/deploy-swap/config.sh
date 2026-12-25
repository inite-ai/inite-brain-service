# shellcheck shell=bash disable=SC2034,SC2154,SC1091
# The production rollout of deploy-brain.yml under load, for the family's
# reproduction (devops/gapless-swap/test/repro.sh in a checkout of
# inite-shared, a private repository of the organisation), with this
# repository's deploy/gapless-swap.sh:
#
#   SHARED=~/inite-shared
#   $SHARED/devops/gapless-swap/test/repro.sh test/deploy-swap/config.sh swap 3
#   $SHARED/devops/gapless-swap/test/repro.sh test/deploy-swap/config.sh inplace 1
#   $SHARED/devops/gapless-swap/test/repro.sh test/deploy-swap/config.sh unhealthy
#
# Nothing here is a copy: the compose file and deploy-lib.sh (rollout,
# stage_topology_change, the probes) are cut out of the workflow's heredocs
# and rendered with stand-in values, so the labels, healthchecks, grace
# periods and the rollout's own code are the ones production runs. Only the
# image is replaced: a stand-in that is silent while it "boots", answers
# /health before /ready, and finishes requests on SIGTERM.
#   WORKFLOW=<file>   the workflow to cut from (default: this checkout's)
#   OLD_WORKFLOW=<file>  the first start and `inplace` use this one's compose
#                     file and a whole-stack `up -d`, the way production ran
#                     before (default: origin/main's)
#   APP_SUBNET=10.213.82.0/24  the project network's subnet, on a machine
#                     whose docker address pools are used up
PROJECT=swapbrain
HOSTS="brain.inite.ai"
READY_PROBE_PATH=/ready
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKFLOW="${WORKFLOW:-$REPO_ROOT/.github/workflows/deploy-brain.yml}"

# The body of the heredoc that follows the line matching $2 in workflow $1.
heredoc() {
  awk -v start="$2" '$0 ~ start {f=1; next} f && /^          EOF$/ {exit} f' "$1" | sed 's/^          //'
}

# The values the workflow's topology block would have set, with a model host
# and one worker; the secrets are placeholders nothing reads.
topology() {
  PROJECT_NAME=inite-brain-service DOMAIN=brain.inite.ai PORT=3000
  IMAGE_REF=node:20-alpine
  BRAIN_REPLICAS=1 BRAIN_WORKER_REPLICAS=1 MODELS_REPLICAS=1
  API_MEM_LIMIT=1g API_MEM_RESERVATION=384m WORKER_MEM_LIMIT=1280m WORKER_MEM_RESERVATION=512m
  MODELS_MEM_LIMIT=5g MODELS_MEM_RESERVATION=3g INPROC_MEM_LIMIT=4g INPROC_MEM_RESERVATION=1536m
  API_DEPENDS_ON="{ \"${PROJECT_NAME}-models\": { condition: service_healthy } }"
}

render() { # workflow -> docker-compose.yml
  (
    set +u
    topology
    eval "cat <<__RENDER__
$(heredoc "$1" 'tee docker-compose.yml > /dev/null << EOF')
__RENDER__"
  ) > docker-compose.yml
}

prepare() {
  if [ -z "${OLD_WORKFLOW:-}" ]; then
    OLD_WORKFLOW="$WORK/deploy-brain.old.yml"
    git -C "$REPO_ROOT" show origin/main:.github/workflows/deploy-brain.yml > "$OLD_WORKFLOW"
  fi
  : > enablement.env
  : > role-api.env
  : > role-worker.env
  : > role-models.env
  # deploy-lib.sh, as the workflow writes it.
  (
    set +u
    topology
    eval "cat <<__RENDER__
$(heredoc "$WORKFLOW" 'tee deploy-lib.sh > /dev/null << EOF')
__RENDER__"
  ) > deploy-lib.sh
  heredoc "$WORKFLOW" "tee -a deploy-lib.sh > /dev/null << 'EOF'" >> deploy-lib.sh
  # The stand-in instead of the image, and nothing else.
  local standin
  standin=$(cat <<YAML
    user: root
    command: ["node", "/standin.js"]
    volumes: !override ["$HARNESS/standin.js:/standin.js:ro"]
YAML
)
  cat > docker-compose.override.yml <<YAML
services:
  inite-brain-service:
$standin
    environment: !override
      - BOOT_DELAY_MS=\${API_BOOT_DELAY_MS:-5000}
      - READY_PATH=/ready
      - READY_DELAY_MS=\${API_READY_DELAY_MS:-6000}
      - DEPLOY_REV=\${DEPLOY_REV:-0}
      - STANDIN_BROKEN=\${STANDIN_BROKEN:-}
  inite-brain-service-worker:
$standin
    environment: !override
      - BOOT_DELAY_MS=2000
      - DEPLOY_REV=\${DEPLOY_REV:-0}
  inite-brain-service-models:
$standin
    environment: !override
      - BOOT_DELAY_MS=2000
networks:
  default:
    ipam:
      config:
        - subnet: ${APP_SUBNET:-10.213.82.0/24}
YAML
  export GAPLESS_SWAP="$REPO_ROOT/deploy/gapless-swap.sh" TRAEFIK_CONTAINER="$TRAEFIK"
  # rollout's probe is https://brain.inite.ai/ready on 443: here that is the
  # reproduction's Traefik.
  export PROBE_CURL_ARGS="--cacert $WORK/tls/cert.pem --connect-to brain.inite.ai:443:127.0.0.1:$EDGE_PORT"
}

# What production ran before: the whole stack through one `compose up`.
old_way() {
  render "$OLD_WORKFLOW"
  DEPLOY_REV=$REV docker-compose up -d --remove-orphans --scale inite-brain-service=1 \
    --scale inite-brain-service-worker=1 --scale inite-brain-service-models=1
  local id
  id=$(docker-compose ps -q inite-brain-service)
  for _ in $(seq 1 120); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && break
    sleep 1
  done
}

first_start() { old_way; }
deploy_inplace() { old_way; }

# deploy-lib.sh's rollout itself. In the refusal mode the new api container
# never listens; the harness's `swap` helper is not used, so say it here.
deploy_swap() {
  render "$WORKFLOW"
  . ./deploy-lib.sh
  export DEPLOY_REV=$REV
  if [ "$MODE" = unhealthy ]; then
    export STANDIN_BROKEN=1
    rollout() { # the same call rollout makes, with a short wait
      export SWAP_ID
      SWAP_ID="$(date +%s)"
      COMPOSE=docker-compose bash "$GAPLESS_SWAP" --service "$SERVICE" --name "$API_NAME" \
        --health-timeout 40 --traefik "$TRAEFIK_CONTAINER" --probe-url "https://${PUBLIC_HOST}/ready"
    }
  fi
  rollout node:20-alpine
}

targets() {
  cat <<JSON
[
 {"name":"GET /health","url":"$EDGE/health","host":"brain.inite.ai","rps":$RPS},
 {"name":"GET /ready","url":"$EDGE/ready","host":"brain.inite.ai","rps":$RPS},
 {"name":"POST /v1/search (300 ms)","url":"$EDGE/v1/slow","host":"brain.inite.ai","method":"POST","rps":$RPS},
 {"name":"GET /mcp","url":"$EDGE/mcp","host":"brain.inite.ai","rps":$RPS}
]
JSON
}

# The landing's admin BFF reaches the api inside the docker network by its
# compose alias (BRAIN_API_URL=http://inite-brain-service:3000). During a swap
# the alias resolves to both containers, also to the one still starting.
internal_targets() {
  echo '[{"name":"internal, by alias http://inite-brain-service:3000/health","url":"http://inite-brain-service:3000/health","rps":20,"keepAlive":false}]'
}
