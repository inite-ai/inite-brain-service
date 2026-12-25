import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Truth test for "the service is N identical replicas".
 *
 * Every property here is one a single-replica assumption silently
 * reintroduces: a `container_name` makes `--scale` an error, a published
 * host port makes the second container fail to bind, a `/health`
 * load-balancer probe keeps a degraded replica in rotation (it answers 200
 * while reporting itself degraded), a check that asks "is something up"
 * passes with one container out of three, and a per-replica model download
 * cannot finish inside the readiness gate.
 *
 * It also pins the five env pins that were deleted for restating a
 * default: a deploy file that restates defaults invites the next reader to
 * treat the value as deliberate.
 */

const ROOT = join(__dirname, '..');
const DEPLOY = readFileSync(join(ROOT, '.github', 'workflows', 'deploy-brain.yml'), 'utf8');
const COMPOSE = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');

/** The compose file the deploy generates on the box, as workflow source. */
const HEREDOC = (() => {
  const start = DEPLOY.indexOf('tee docker-compose.yml > /dev/null << EOF');
  const end = DEPLOY.indexOf('\n          EOF\n', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return DEPLOY.slice(start, end);
})();

describe('the generated compose can run N replicas', () => {
  it('does not name the container', () => {
    // container_name pins the service to exactly one container: compose
    // refuses `--scale` and `deploy.replicas` outright.
    expect(HEREDOC).not.toMatch(/^\s*container_name:/m);
  });

  it('declares the replica count and also passes it to --scale', () => {
    // deploy.replicas is honoured by compose v2 and ignored by v1; the
    // flag is honoured by both. The box runs `docker-compose`, so both.
    expect(HEREDOC).toMatch(/deploy:\s*\n\s*replicas: \$\{BRAIN_REPLICAS:-1\}/);
    expect(DEPLOY).toMatch(/up -d --no-deps --scale "\$SERVICE=\$DESIRED_REPLICAS" "\$SERVICE"/);
  });

  it('publishes no host port — Traefik reaches it over the network', () => {
    expect(HEREDOC).toMatch(/expose:/);
    expect(HEREDOC).not.toMatch(/^\s+ports:/m);
  });

  it('shares one model cache so replica 2 does not re-download 700MB', () => {
    expect(HEREDOC).toMatch(/brain-model-cache:\/app\/\.cache/);
    // And the named volume is declared, or compose refuses the file.
    expect(HEREDOC).toMatch(/volumes:\s*\n\s*brain-model-cache:/);
  });

  it('refuses a malformed replica count instead of quietly scaling to 1', () => {
    expect(DEPLOY).toMatch(/BRAIN_REPLICAS must be a positive integer/);
  });
});

describe('the edge routes on readiness', () => {
  it('points the load-balancer healthcheck at /ready', () => {
    expect(HEREDOC).toMatch(/loadbalancer\.healthcheck\.path=\/ready/);
    expect(HEREDOC).not.toMatch(/loadbalancer\.healthcheck\.path=\/health/);
    // A slow probe is a slow rotation; keep it seconds, not a quarter minute.
    expect(HEREDOC).toMatch(/loadbalancer\.healthcheck\.interval=3s/);
    expect(HEREDOC).toMatch(/loadbalancer\.healthcheck\.timeout=2s/);
  });

  it('routes /ready through the domain on BOTH routers', () => {
    // Without the router rule the healthcheck 404s and Traefik takes
    // every replica out of rotation — the failure mode is total.
    const rules = [
      ...HEREDOC.matchAll(/routers\.\$\{PROJECT_NAME\}(-http)?-\\\$\{SWAP_ID:-0\}\.rule=([^\n]+)/g),
    ];
    expect(rules).toHaveLength(2);
    for (const rule of rules) {
      expect(rule[2]).toContain('PathPrefix(\\`/ready\\`)');
    }
  });

  it('keeps the container healthcheck on liveness', () => {
    // Docker restarts on this one: recycling a container because its
    // embedder is still warming is a restart loop, not a repair. The api
    // asks /ready only until it answered once (the moment a deploy hands
    // it the traffic), and /health from then on; see the rollout suite.
    expect(HEREDOC).toMatch(/healthcheck:\s*\n\s*test:.*\/health/);
  });
});

describe('post-deploy checks count replicas instead of assuming one', () => {
  it('waits for the full desired count, not for "something is up"', () => {
    expect(DEPLOY).not.toMatch(/docker-compose ps \| grep -q "Up"/);
    expect(DEPLOY).toMatch(/running_replicas/);
    expect(DEPLOY).toMatch(/\[ "\$up" -ge "\$\{BRAIN_REPLICAS\}" \]/);
  });

  it('probes health, readiness and the rolled-back image on every replica', () => {
    expect(DEPLOY).toMatch(/await_all_replicas 90 \/health/);
    expect(DEPLOY).toMatch(/await_all_replicas 300 \/ready/);
    // The rollback verification is the third caller; it is the one that
    // used to accept a single ready container as a verified rollback.
    expect([...DEPLOY.matchAll(/await_all_replicas/g)].length).toBeGreaterThanOrEqual(4);
    // The n-th container of the service by id: a swapped api container is
    // not compose's number 1, so `exec --index` would miss it.
    expect(DEPLOY).toMatch(/cid="\$\(nth_container "\$\{3:-\$SERVICE\}" "\$1"\)"/);
    expect(DEPLOY).not.toMatch(/--index=/);
  });

  it('asserts the running replicas are this run’s image', () => {
    expect(DEPLOY).toMatch(/all_replicas_run_image "\$\{IMAGE_REF\}"/);
  });
});

describe('the deploy env restates no defaults', () => {
  // Each was cross-checked against the reader in src/: provisioning
  // follows SEARCH_HNSW_ENABLED (hnsw-provision.service.ts), the probe and
  // the worker loop read envFlagNotDisabled (on unless =0), the lease
  // manager defaults to '1', and JOBS_QUEUE_MODE defaults to 'enqueue'.
  for (const pin of [
    'HNSW_PROVISION_ENABLED=1',
    'CAPABILITY_PROBE_ENABLED=1',
    'WORKER_LOOP_ENABLED=1',
    'LEASE_MANAGER_ENABLED=1',
    'JOBS_QUEUE_MODE=enqueue',
  ]) {
    it(`does not pin ${pin}`, () => {
      expect(DEPLOY).not.toContain(`\n          ${pin}\n`);
      expect(DEPLOY).not.toContain(`- ${pin}\n`);
    });
  }
});

describe('the repo compose is scalable too', () => {
  it('does not publish a fixed host port for the app', () => {
    const brain = COMPOSE.slice(
      COMPOSE.indexOf('\n  brain:'),
      COMPOSE.indexOf('\n  brain-worker:'),
    );
    expect(brain).toMatch(/expose:/);
    expect(brain).not.toMatch(/^\s+ports:/m);
  });

  it('documents the local-dev port mapping instead of deleting it', () => {
    expect(existsSync(join(ROOT, 'docker-compose.override.yml.example'))).toBe(true);
    const example = readFileSync(join(ROOT, 'docker-compose.override.yml.example'), 'utf8');
    expect(example).toMatch(/ports:/);
    expect(example).toMatch(/BRAIN_HOST_PORT/);
  });

  it('mounts the shared model cache', () => {
    expect(COMPOSE).toMatch(/brain-model-cache:\/app\/\.cache/);
    expect(COMPOSE).toMatch(/^volumes:\n(?:.*\n)*?  brain-model-cache:/m);
  });
});

describe('production runs the API / worker split', () => {
  /** One service block of the generated compose, by its key line. */
  const service = (keyLine: string): string => {
    const start = HEREDOC.indexOf(`\n            ${keyLine}\n`);
    expect(start).toBeGreaterThan(-1);
    const rest = HEREDOC.slice(start + 1);
    const end = rest.search(/\n {12}\S|\n {10}\S/);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const api = (): string => service('${PROJECT_NAME}: &brain');
  const worker = (): string => service('${PROJECT_NAME}-worker:');

  it('the HTTP replicas take their role from role-api.env, the worker from role-worker.env', () => {
    expect(api()).toMatch(
      /env_file:\s*\n\s*- \.\/enablement\.env\s*\n(?:\s*#.*\n)*\s*- \.\/role-api\.env/,
    );
    expect(worker()).toMatch(/<<: \*brain/);
    expect(worker()).toMatch(
      /env_file:\s*\n\s*- \.\/enablement\.env\s*\n\s*- \.\/role-worker\.env/,
    );
    expect(DEPLOY).toMatch(/printf 'PROCESS_ROLE=worker\\n' > role-worker\.env/);
  });

  it('never runs api replicas with nobody claiming jobs', () => {
    // 0 workers is the escape hatch back to one do-everything process.
    expect(DEPLOY).toMatch(
      /if \[ "\$\{BRAIN_WORKER_REPLICAS\}" -ge 1 \]; then API_ROLE=api; else API_ROLE=all; fi/,
    );
    expect(DEPLOY).toMatch(/BRAIN_WORKER_REPLICAS must be a non-negative integer/);
  });

  it('gives the worker no edge route', () => {
    expect(worker()).toMatch(/labels:\s*\n\s*- "traefik\.enable=false"/);
    expect(worker()).not.toMatch(/traefik\.http\.routers/);
  });

  it('keeps role-sensitive flags out of the shared environment', () => {
    // environment: beats env_file, so a pin here would override the role.
    expect(HEREDOC).not.toMatch(/- (PROCESS_ROLE|JOB_WORKER_POOL_SIZE|WORKER_LOOP_ENABLED)=/);
    // Extraction on the worker grounds values through the NLI model.
    expect(HEREDOC).toMatch(/- CHAT_ROUTE_NLI_ENABLED=true/);
  });

  it('scales, gates and rolls back the workers with the HTTP replicas', () => {
    expect(DEPLOY).toMatch(
      /--scale "\$WORKER_SERVICE=\$\{DESIRED_WORKERS:-0\}" "\$WORKER_SERVICE"/,
    );
    expect(DEPLOY).toMatch(/--scale "\$\{PROJECT_NAME\}-worker=\$\{DESIRED_WORKERS:-0\}"/);
    expect(DEPLOY).toMatch(/running_workers/);
    // The readiness gate and the image identity check cover workers.
    expect(DEPLOY).toMatch(/probe_replica "\$\{i#w\}" "\$path" "\$WORKER_SERVICE"/);
    expect(DEPLOY).toMatch(/\[err\] worker \$cid does not run \$want/);
  });
});

/**
 * The rollout replaces the api beside the old container (the family's
 * gapless swap, deploy/gapless-swap.sh) and never doubles the worker. Each property is one a
 * later edit silently undoes: a router name without the deploy's id makes
 * two containers define one router (Traefik drops it), a whole-stack `up`
 * recreates the swapped container in place, a worker started before the
 * old one stopped runs every cron twice.
 */
describe('the rollout swaps the api side by side and restarts the worker', () => {
  it('carries the family script unedited below its header', () => {
    // deploy/gapless-swap.sh is inite-shared's swap.sh from `set -euo
    // pipefail` down. A fix belongs there first; then copy the body here
    // and update this hash.
    const script = readFileSync(join(ROOT, 'deploy', 'gapless-swap.sh'), 'utf8');
    const body = script.slice(script.indexOf('set -euo pipefail\n'));
    expect(createHash('sha256').update(body).digest('hex')).toBe(
      '0f08d5a09396dd11126e0800a6454c6aa70cf08d26b0f477b216106abf8f4d6e',
    );
  });

  const ROLLOUT = (() => {
    const start = DEPLOY.indexOf('          rollout() {');
    const end = DEPLOY.indexOf('\n          }\n', start);
    expect(start).toBeGreaterThan(-1);
    return DEPLOY.slice(start, end);
  })();

  it('names every router and service after the deploy, with a priority that grows', () => {
    const labels = HEREDOC.split('\n').filter((l) =>
      /"traefik\.http\.(routers|services)\./.test(l),
    );
    expect(labels.length).toBeGreaterThanOrEqual(14);
    for (const l of labels) {
      expect(l).toMatch(
        /traefik\.http\.(routers|services)\.\$\{PROJECT_NAME\}(-http)?-\\\$\{SWAP_ID:-0\}\./,
      );
    }
    const priorities = labels.filter((l) => l.includes('.priority='));
    expect(priorities).toHaveLength(2);
    for (const l of priorities) expect(l).toContain('.priority=1\\${SWAP_ID:-000000000}"');
  });

  it('gates the api container on /ready once, and keeps liveness for the others', () => {
    expect(HEREDOC).toMatch(
      /test -f \/tmp\/\.ready-once && exec wget -qO- http:\/\/localhost:\$\{PORT\}\/health; wget -qO- http:\/\/localhost:\$\{PORT\}\/ready && touch \/tmp\/\.ready-once/,
    );
    expect(
      HEREDOC.match(/test: \["CMD", "wget", "-qO-", "http:\/\/localhost:\$\{PORT\}\/health"\]/g),
    ).toHaveLength(2);
  });

  it('swaps one replica through the shared script and never runs a whole-stack up', () => {
    // The script is the repository's own file: a public repository cannot
    // use an action from the private inite-shared.
    expect(DEPLOY).not.toMatch(/uses: inite-ai\/inite-shared/);
    expect(DEPLOY.match(/sparse-checkout: deploy\/gapless-swap\.sh/g)).toHaveLength(2);
    expect(DEPLOY.match(/GAPLESS_SWAP=\$GITHUB_WORKSPACE\/deploy\/gapless-swap\.sh/g)).toHaveLength(
      2,
    );
    expect(ROLLOUT).toMatch(/bash "\$GAPLESS_SWAP" --service "\$SERVICE" --name "\$API_NAME"/);
    expect(ROLLOUT).toContain('--probe-url "https://${PUBLIC_HOST}/ready"');
    for (const up of ROLLOUT.split('\n').filter((l) => /docker-compose up /.test(l))) {
      expect(up).toContain('--no-deps');
    }
    expect(ROLLOUT).not.toContain('--remove-orphans');
  });

  it('stops the old worker before it starts the new one', () => {
    const stop = ROLLOUT.indexOf('docker-compose stop "$WORKER_SERVICE"');
    const start = ROLLOUT.indexOf('docker-compose up -d --no-deps --scale "$WORKER_SERVICE=');
    const swap = ROLLOUT.indexOf('"$GAPLESS_SWAP"');
    expect(swap).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(swap);
    expect(start).toBeGreaterThan(stop);
  });
});
