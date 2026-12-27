#!/usr/bin/env bash
# Replaces the running container of ONE compose service with a new one
# without a request failing: the new container starts beside the old one,
# takes the traffic once it is healthy, and only then is the old one stopped.
#
# Nothing in this file is specific to one product. It needs docker, a compose
# CLI and bash; it builds nothing and pulls only what the compose file names.
#
#   gapless-swap.sh --service inite-brain-service --name inite-brain-service-api \
#       --project-dir /opt/projects/inite-brain-service \
#       --traefik traefik-global --probe-url https://brain.inite.ai/ready
#
# Called by deploy-lib.sh's rollout (.github/workflows/deploy-brain.yml);
# docs/DEPLOY.md has the steps and the rules it puts on a change.
#
# This is the family's script (inite-shared .github/actions/gapless-swap/swap.sh,
# first written for inite-auth-service's deploy/gapless-swap.sh), carried here
# because this repository is public and cannot use an action from a private
# one. From `set -euo pipefail` down it is that file byte for byte:
# test/deploy-replicas-truth.unit-spec.ts pins its hash, so an edit here fails
# the unit tests. To take a newer version, copy the body over and update the
# hash in the test.
#
# WHAT THE COMPOSE SERVICE MUST LOOK LIKE
#   - a healthcheck. Traefik's docker provider leaves out a container whose
#     health is "starting" or "unhealthy", and routes at once to a container
#     that has no healthcheck at all; this script refuses such a service.
#   - no `container_name:` and no fixed host `ports:`: two containers of the
#     service exist for a while. The script gives the live one the name
#     passed as --name, so `docker exec <name>` and other containers that
#     reach it as http://<name>:<port> keep working.
#   - Traefik router and service names that end in `-${SWAP_ID:-0}`, and a
#     router priority that grows with it, e.g. `priority=1${SWAP_ID:-0}`.
#     The script exports SWAP_ID (the start time in seconds, ten digits) to
#     compose. Each deploy therefore has routers of its own that outrank the
#     previous deploy's: the switch is one change of Traefik's configuration,
#     the old container gets no new request before it is stopped, and two
#     containers never define one router twice with different settings (which
#     makes Traefik drop the router).
#   - the process handles SIGTERM (finishes requests in flight, then exits)
#     and is PID 1 or behind an init that forwards signals.
#   - two versions run side by side for a minute: no state in the process or
#     on the container's disk that the other one needs, and a database change
#     the previous version can still work with.
#
# THE STEPS
#   1. --pre, if given, runs once in a one-off container of the new image
#      (Traefik told to ignore it). A failure stops here: nothing changed.
#   2. The new container is created beside the live one, checked to have a
#      healthcheck (and to run --image, if given), then started.
#   3. Wait until Docker reports it healthy (--health-timeout).
#   4. With --traefik: wait until Traefik's access log shows a request served
#      through a router of this SWAP_ID (--edge-timeout), sending the
#      --probe-url requests meanwhile. Then every --probe-url must answer
#      below 400. Without --traefik: wait --settle seconds.
#   5. Until here any failure removes the new container; the old one never
#      stopped serving and keeps its name.
#   6. The old container gives up the name, the new one takes it.
#   7. The old container gets SIGTERM and --stop-grace seconds, then the
#      --probe-url requests run once more; if one fails the old container is
#      started again and the new one removed. Otherwise the old one is
#      removed.
#
# Exit status: 0 the new container serves; 1 the swap failed and the old one
# serves; 2 usage.
set -euo pipefail

SERVICE=""
NAME=""
PROJECT_DIR=""
PROJECT=""
IMAGE=""
PRE=""
TRAEFIK=""
HEALTH_TIMEOUT=180
EDGE_TIMEOUT=45
STOP_GRACE=30
SETTLE=5
COMPOSE_FILES=()
PROBE_URLS=()

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

  --service S          compose service to replace (required)
  --name N             name the live container carries (required)
  --project-dir D      directory compose runs in (default: the current one)
  --project P          compose project name (default: compose's own)
  --compose-file F     compose file, repeatable (default: compose's own)
  --image REF          the image the new container must run (checked by id)
  --pre CMD            one-off `sh -c CMD` in the new image before the swap
  --health-timeout S   seconds to wait for "healthy" (default 180)
  --stop-grace S       seconds between SIGTERM and SIGKILL (default 30)
  --settle S           seconds to wait where nothing can be observed (default 5)
  --traefik C          Traefik's container: confirm the switch in its access log
  --edge-timeout S     seconds to wait for that confirmation (default 45)
  --probe-url URL      must answer below 400 before and after, repeatable

Environment: COMPOSE (the compose CLI, e.g. "docker-compose"), SWAP_ID,
PROBE_CURL_ARGS (more arguments for the probes' curl).
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --service) SERVICE=$2; shift 2 ;;
    --name) NAME=$2; shift 2 ;;
    --project-dir) PROJECT_DIR=$2; shift 2 ;;
    --project) PROJECT=$2; shift 2 ;;
    --compose-file) COMPOSE_FILES+=("$2"); shift 2 ;;
    --image) IMAGE=$2; shift 2 ;;
    --pre) PRE=$2; shift 2 ;;
    --health-timeout) HEALTH_TIMEOUT=$2; shift 2 ;;
    --stop-grace) STOP_GRACE=$2; shift 2 ;;
    --settle) SETTLE=$2; shift 2 ;;
    --traefik) TRAEFIK=$2; shift 2 ;;
    --edge-timeout) EDGE_TIMEOUT=$2; shift 2 ;;
    --probe-url) PROBE_URLS+=("$2"); shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done
[ -n "$SERVICE" ] && [ -n "$NAME" ] || { usage >&2; exit 2; }

say() { printf '%s\n' "$*"; }
warn() { printf '::warning::%s\n' "$*"; }
fail() { printf '::error::%s\n' "$*"; exit 1; }

if [ -n "${COMPOSE:-}" ]; then
  read -r -a DC <<<"$COMPOSE"
elif docker compose version >/dev/null 2>&1; then
  DC=(docker compose)
else
  DC=(docker-compose)
fi
[ -z "$PROJECT" ] || DC+=(-p "$PROJECT")
if [ "${#COMPOSE_FILES[@]}" -gt 0 ]; then
  for f in "${COMPOSE_FILES[@]}"; do DC+=(-f "$f"); done
fi
[ -z "$PROJECT_DIR" ] || cd "$PROJECT_DIR"

# Ten digits until the year 2286, so `priority=1${SWAP_ID}` keeps its order.
export SWAP_ID="${SWAP_ID:-$(date +%s)}"
case "$SWAP_ID" in *[!0-9]* | "") fail "SWAP_ID must be digits, not \"$SWAP_ID\"" ;; esac

service_ids() { "${DC[@]}" ps -aq "$SERVICE" 2>/dev/null || true; }
is_running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }
full_id() { docker inspect -f '{{.Id}}' "$1" 2>/dev/null || true; }
health_of() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1" 2>/dev/null || echo gone; }

# Every probe URL answers below 400 (three tries each).
probes_pass() {
  local url code
  [ "${#PROBE_URLS[@]}" -gt 0 ] || return 0
  for url in "${PROBE_URLS[@]}"; do
    code=000
    for _ in 1 2 3; do
      # shellcheck disable=SC2086 # PROBE_CURL_ARGS is a list of curl arguments
      code=$(curl -sS -o /dev/null -m 10 -w '%{http_code}' ${PROBE_CURL_ARGS:-} "$url" 2>/dev/null || true)
      case "$code" in 2?? | 3?? | 429) break ;; esac
      sleep 1
    done
    case "$code" in
      # 429 is the app's own rate limit answering: it is up and routed.
      2?? | 3?? | 429) ;;
      *) say "::error::$url answered ${code:-nothing}"; return 1 ;;
    esac
  done
}

fire_probes() {
  local url
  [ "${#PROBE_URLS[@]}" -gt 0 ] || return 0
  # shellcheck disable=SC2086
  for url in "${PROBE_URLS[@]}"; do curl -s -o /dev/null -m 5 ${PROBE_CURL_ARGS:-} "$url" 2>/dev/null || true; done
}

# Traefik served a request through a router named ...-<SWAP_ID>@docker.
# 0 = seen, 1 = not seen in time, 2 = cannot be observed on this host.
edge_switched() {
  local log deadline
  log=$(docker inspect -f '{{range .Config.Cmd}}{{println .}}{{end}}{{range .Args}}{{println .}}{{end}}' "$TRAEFIK" 2>/dev/null |
    sed -n 's/^--accesslog\.filepath=//Ip' | head -n 1)
  [ -n "$log" ] || return 2
  docker exec "$TRAEFIK" test -r "$log" 2>/dev/null || return 2
  deadline=$(($(date +%s) + EDGE_TIMEOUT))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    fire_probes
    # By bytes, not lines: counting lines back through a log of hundreds of
    # megabytes took longer than EDGE_TIMEOUT, so the check never got a second look.
    if docker exec "$TRAEFIK" sh -c "tail -c 8388608 '$log' | grep -qF -- '-$SWAP_ID@docker'" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# --- what is there now -------------------------------------------------------
LIVE=""
candidate=$(full_id "$NAME")
before=$(service_ids)
if [ -n "$candidate" ] && is_running "$candidate" && grep -q "^${candidate:0:12}" <<<"$before"; then
  LIVE=$candidate
else
  # The name is free (a first install, or a run that died between the two
  # renames): the newest running container of the service is the live one.
  newest=0
  for id in $before; do
    is_running "$id" || continue
    created=$(docker inspect -f '{{.Created}}' "$id")
    created=$(date -d "$created" +%s 2>/dev/null || date -j -u -f '%Y-%m-%dT%H:%M:%S' "${created%%.*}" +%s 2>/dev/null || echo 1)
    if [ "$created" -ge "$newest" ]; then newest=$created; LIVE=$(full_id "$id"); fi
  done
fi
# Leftovers of an earlier run that did not finish: this service's containers
# that are not the live one. Listed by compose for this project and service.
for id in $before; do
  id=$(full_id "$id")
  [ -n "$id" ] && [ "$id" != "$LIVE" ] || continue
  warn "removing a leftover container of $SERVICE: $(docker inspect -f '{{.Name}}' "$id")"
  docker stop -t "$STOP_GRACE" "$id" >/dev/null 2>&1 || true
  # deploy-owns: id is a container of this compose project and service, listed by compose above
  docker rm "$id" >/dev/null 2>&1 || true
done
if [ -n "$LIVE" ]; then
  say "→ $SERVICE is served by $(docker inspect -f '{{.Name}}' "$LIVE") (${LIVE:0:12})"
else
  say "→ $SERVICE has no running container: this is a first start"
fi

# --- 1. the one-off step -----------------------------------------------------
if [ -n "$PRE" ]; then
  say "→ one-off in the new image: $PRE"
  if ! "${DC[@]}" run --rm --no-deps -T -l traefik.enable=false "$SERVICE" sh -c "$PRE"; then
    fail "the one-off step failed; nothing was changed${LIVE:+, ${LIVE:0:12} keeps serving}"
  fi
fi

# --- 2. the new container, beside the live one -------------------------------
count=0
[ -z "$LIVE" ] || count=1
NEW=""
discard_new() {
  [ -n "$NEW" ] || return 0
  say "--- last log lines of the new container ---"
  docker logs --tail 80 "$NEW" 2>&1 || true
  # deploy-owns: NEW is the container this run created for the service a moment ago
  docker rm -f "$NEW" >/dev/null 2>&1 || true
  NEW=""
}
abort() { # message
  discard_new
  fail "$1${LIVE:+; the previous container (${LIVE:0:12}) kept serving}"
}

if ! "${DC[@]}" up --no-start --no-deps --no-recreate --scale "$SERVICE=$((count + 1))" "$SERVICE"; then
  fail "compose could not create a second container of $SERVICE (a fixed container_name or host port on the service?)"
fi
for id in $(service_ids); do
  id=$(full_id "$id")
  [ "$id" = "$LIVE" ] || NEW=$id
done
[ -n "$NEW" ] || fail "compose created no new container of $SERVICE"

if [ "$(docker inspect -f '{{if .Config.Healthcheck}}{{len .Config.Healthcheck.Test}}{{else}}0{{end}}' "$NEW")" -lt 2 ]; then
  abort "$SERVICE has no healthcheck: Traefik would route to the new container before it can answer"
fi
if [ -n "$IMAGE" ]; then
  want=$(docker image inspect -f '{{.Id}}' "$IMAGE" 2>/dev/null || true)
  [ -n "$want" ] || abort "the image $IMAGE is not on this host (pull it first)"
  [ "$(docker inspect -f '{{.Image}}' "$NEW")" = "$want" ] || abort "the compose file does not start $IMAGE for $SERVICE"
fi

say "→ starting ${NEW:0:12} (SWAP_ID $SWAP_ID)"
docker start "$NEW" >/dev/null || abort "the new container did not start"

# --- 3. healthy --------------------------------------------------------------
deadline=$(($(date +%s) + HEALTH_TIMEOUT))
state=starting
while [ "$(date +%s)" -lt "$deadline" ]; do
  state=$(health_of "$NEW")
  [ "$state" != healthy ] || break
  [ "$state" != gone ] || break
  sleep 1
done
[ "$state" = healthy ] || abort "the new container of $SERVICE is \"$state\" after ${HEALTH_TIMEOUT}s"
say "✓ ${NEW:0:12} is healthy"

# --- 4. Traefik switched -----------------------------------------------------
if [ -n "$TRAEFIK" ]; then
  rc=0
  edge_switched || rc=$?
  case "$rc" in
    0) say "✓ Traefik serves through the routers of $SWAP_ID" ;;
    2)
      warn "$TRAEFIK has no readable access log; waiting ${SETTLE}s instead of confirming the switch"
      sleep "$SETTLE"
      ;;
    *) abort "Traefik served no request through a router of $SWAP_ID in ${EDGE_TIMEOUT}s (router names must end in -\${SWAP_ID}; are the new labels valid?)" ;;
  esac
else
  sleep "$SETTLE"
fi
probes_pass || abort "a probe failed while both containers were up"

# --- 6. the name moves -------------------------------------------------------
RETIRING=""
if [ -n "$LIVE" ]; then
  RETIRING="$NAME-retiring-$SWAP_ID"
  docker rename "$LIVE" "$RETIRING"
fi
if ! docker rename "$NEW" "$NAME"; then
  [ -z "$LIVE" ] || docker rename "$LIVE" "$NAME" || true
  abort "the new container could not take the name $NAME"
fi

# --- 7. the old one retires --------------------------------------------------
if [ -n "$LIVE" ]; then
  # Requests it accepted before the switch finish first.
  sleep "$SETTLE"
  say "→ stopping ${LIVE:0:12} (SIGTERM, ${STOP_GRACE}s)"
  docker stop -t "$STOP_GRACE" "$LIVE" >/dev/null
  if ! probes_pass; then
    say "::error::a probe failed after the previous container stopped; starting it again"
    docker rename "$NAME" "$NAME-failed-$SWAP_ID" || true
    docker rename "$LIVE" "$NAME" || true
    docker start "$LIVE" >/dev/null || true
    discard_new
    fail "$SERVICE was swapped back to the previous container (${LIVE:0:12})"
  fi
  # deploy-owns: LIVE is this service's previous container, stopped above after the new one took over
  docker rm "$LIVE" >/dev/null
fi
say "✓ $SERVICE runs as $NAME (${NEW:0:12})"
