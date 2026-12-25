import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Truth test for "the models load once per host" (PROCESS_ROLE=models,
 * src/model-host.module.ts) in the generated production compose.
 *
 * Pinned, because each one is a way back to the 2026-11-29 incident (two
 * processes each warming all four ONNX models; the worker crash-looped on
 * its limit) or to a silent mis-wiring:
 *   - the model host is its own service off the same anchor, with its own
 *     role file, no edge route and its own budget; api and worker get
 *     MODEL_SERVICE_URL from THEIR role files — never from the shared
 *     `environment:` list, which beats env_file;
 *   - api/worker budgets are Node-sized only when the host exists; with 0
 *     workers (the escape hatch) there is no host and the in-process budget
 *     stands;
 *   - the host starts first, is counted, probed and image-checked like the
 *     other services, and a rollback onto a release from before the model
 *     host gives the models back to the processes.
 * The topology fragment and the generated deploy-lib.sh helpers are run,
 * not re-typed.
 */

const ROOT = join(__dirname, '..');
const WORKFLOW = readFileSync(join(ROOT, '.github', 'workflows', 'deploy-brain.yml'), 'utf8');

function stepScript(name: string): string {
  const start = WORKFLOW.indexOf(`      - name: ${name}\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = WORKFLOW.slice(start + 1);
  const end = rest.search(/\n {6}(?:- name:|#)/);
  const block = end < 0 ? rest : rest.slice(0, end);
  const runIdx = block.indexOf('run: |\n');
  expect(runIdx).toBeGreaterThan(-1);
  return block.slice(runIdx + 'run: |\n'.length).replace(/^ {10}/gm, '');
}

const DEPLOY = stepScript('Deploy to server');
const ROLLBACK = stepScript('Roll back to the previous image');

function between(text: string, from: string, to: string): string {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

/** The generated compose, as script source. */
const HEREDOC = between(DEPLOY, 'tee docker-compose.yml > /dev/null << EOF', '\nEOF\n');

/** One service block of the generated compose, by its key line. */
function service(keyLine: string): string {
  const start = HEREDOC.indexOf(`\n  ${keyLine}\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = HEREDOC.slice(start + 1);
  const end = rest.search(/\n {2}\S|\n\S/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Run the role/topology fragment for `workers` and return what it wrote. */
function topology(workers: number) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-models-'));
  const fragment = between(
    DEPLOY,
    'if [ "${BRAIN_WORKER_REPLICAS}" -ge 1 ]; then API_ROLE=api',
    '# What the host has',
  );
  const script = `${fragment}
printf 'MODELS_REPLICAS=%s\\nAPI_MEM_LIMIT=%s\\nWORKER_MEM_LIMIT=%s\\nAPI_DEPENDS_ON=%s\\n' \\
  "$MODELS_REPLICAS" "$API_MEM_LIMIT" "$WORKER_MEM_LIMIT" "$API_DEPENDS_ON" > vars.out`;
  const env = {
    PATH: process.env.PATH ?? '',
    PROJECT_NAME: 'inite-brain-service',
    PORT: '3000',
    BRAIN_WORKER_REPLICAS: String(workers),
    GITHUB_ENV: join(dir, 'gh.env'),
  };
  execFileSync('bash', ['-ec', script], { cwd: dir, env });
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  return { dir, read };
}

describe('the generated compose runs a model host', () => {
  const models = () => service('${PROJECT_NAME}-models:');

  it('is the same image under its own role, with no edge route', () => {
    expect(models()).toMatch(/<<: \*brain/);
    expect(models()).toMatch(
      /env_file:\s*\n\s*- \.\/enablement\.env\s*\n\s*- \.\/role-models\.env/,
    );
    expect(models()).toMatch(/labels:\s*\n\s*- "traefik\.enable=false"/);
    expect(models()).not.toMatch(/traefik\.http\.routers/);
    expect(models()).toMatch(/replicas: \$\{MODELS_REPLICAS\}/);
    expect(DEPLOY).toMatch(/printf 'PROCESS_ROLE=models\\n' > role-models\.env/);
  });

  it('caps glibc malloc arenas on the model host only, so idle unloads return memory', () => {
    expect(DEPLOY).toMatch(/printf 'MALLOC_ARENA_MAX=2\\n' >> role-models\.env/);
    expect(DEPLOY).not.toMatch(/MALLOC_ARENA_MAX=2\\n' >> role-(api|worker)\.env/);
    // memory_report shows anon memory (no page cache), the figure an unload moves.
    expect(DEPLOY).toMatch(/memory\.stat/);
  });

  it('has its own budget and depends on nothing (the api’s dependency on it is not merged in)', () => {
    expect(models()).toMatch(/mem_limit: \$\{MODELS_MEM_LIMIT\}/);
    expect(models()).toMatch(/depends_on: \[\]/);
  });

  it('gives the model host at least 5g: the floor is a measurement, not an estimate', () => {
    // 2026-11-29: a process warming these four models was OOM-killed at 3g
    // every ~35 s before /ready, while the api warming the same four became
    // ready under 4g; on the 2.14.0 rollout the warm host sat at 94% of 4g
    // with memory.peak at the limit before any traffic. Weight-size arithmetic (~1.3 GB of int8 on disk)
    // misses one ORT arena per worker_thread. Lower this only with a
    // memory_report showing the warm host's peak well under the new limit.
    const limit = /^MODELS_MEM_LIMIT=(\d+)([mg])$/m.exec(DEPLOY);
    expect(limit).not.toBeNull();
    const mib = Number(limit![1]) * (limit![2] === 'g' ? 1024 : 1);
    expect(mib).toBeGreaterThanOrEqual(5120);
  });

  it('memory_report prints what the budgets are tuned from', () => {
    expect(DEPLOY).toMatch(/\{\{\.MemUsage\}\} \(\{\{\.MemPerc\}\}\)/);
    expect(DEPLOY).toMatch(/\/sys\/fs\/cgroup\/memory\.peak/);
    expect(DEPLOY).toMatch(/oom_killed=\{\{\.State\.OOMKilled\}\}/);
  });

  it('starts first: the api (and through the anchor, the worker) waits for it to be healthy', () => {
    const api = service('${PROJECT_NAME}: &brain');
    expect(api).toMatch(/depends_on: \$\{API_DEPENDS_ON\} {2}# brain-models-dep/);
    expect(service('${PROJECT_NAME}-worker:')).not.toMatch(/depends_on:/);
    expect(DEPLOY).toContain(
      'API_DEPENDS_ON="{ \\"${PROJECT_NAME}-models\\": { condition: service_healthy } }"',
    );
  });

  it('never puts the model topology in the shared environment (it beats env_file)', () => {
    expect(HEREDOC).not.toMatch(/- MODEL_SERVICE_(URL|TOKEN)=/);
  });

  it('keeps the model cache on the host, where the models load', () => {
    // Inherited from the anchor: the host is the process that downloads.
    expect(service('${PROJECT_NAME}: &brain')).toMatch(/brain-model-cache:\/app\/\.cache/);
    expect(models()).not.toMatch(/volumes:/);
  });
});

describe('the topology the deploy writes', () => {
  it('with workers: api and worker call the host with a stable per-host token, on Node budgets', () => {
    const first = topology(1);
    const vars = first.read('vars.out');
    expect(vars).toContain('MODELS_REPLICAS=1');
    expect(vars).toContain('API_MEM_LIMIT=1g');
    expect(vars).toContain('WORKER_MEM_LIMIT=1280m');
    expect(vars).toContain('condition: service_healthy');
    const token = first.read('.model-service-token').trim();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    for (const f of ['role-api.env', 'role-worker.env']) {
      expect(first.read(f)).toContain('MODEL_SERVICE_URL=http://inite-brain-service-models:3000\n');
      expect(first.read(f)).toContain(`MODEL_SERVICE_TOKEN=${token}\n`);
      expect(statSync(join(first.dir, f)).mode & 0o077).toBe(0);
    }
    expect(first.read('role-api.env')).toMatch(/^PROCESS_ROLE=api\n/);
    expect(first.read('role-models.env')).toBe(
      `PROCESS_ROLE=models\nMALLOC_ARENA_MAX=2\nMODEL_SERVICE_TOKEN=${token}\n`,
    );
    expect(statSync(join(first.dir, '.model-service-token')).mode & 0o077).toBe(0);
    // A second deploy on the same host keeps the token.
    execFileSync(
      'bash',
      [
        '-ec',
        between(
          DEPLOY,
          'if [ "${BRAIN_WORKER_REPLICAS}" -ge 1 ]; then API_ROLE=api',
          '# What the host has',
        ),
      ],
      {
        cwd: first.dir,
        env: {
          PATH: process.env.PATH ?? '',
          PROJECT_NAME: 'inite-brain-service',
          PORT: '3000',
          BRAIN_WORKER_REPLICAS: '1',
          GITHUB_ENV: join(first.dir, 'gh.env'),
        },
      },
    );
    expect(first.read('.model-service-token').trim()).toBe(token);
  });

  it('with 0 workers: no host, no URL, nothing to wait on, the in-process budget', () => {
    const t = topology(0);
    const vars = t.read('vars.out');
    expect(vars).toContain('MODELS_REPLICAS=0');
    expect(vars).toContain('API_MEM_LIMIT=4g');
    expect(vars).toContain('API_DEPENDS_ON=[]');
    expect(t.read('role-api.env')).toBe('PROCESS_ROLE=all\n');
    expect(t.read('role-worker.env')).toBe('PROCESS_ROLE=worker\n');
  });

  it('creates every role file 600 before writing it (they carry the token)', () => {
    expect(DEPLOY).toMatch(
      /for f in role-api\.env role-worker\.env role-models\.env; do install -m 600 \/dev\/null "\$f"; done\n\s*printf 'PROCESS_ROLE=%s\\n' "\$\{API_ROLE\}" > role-api\.env/,
    );
    for (const workers of [0, 1]) {
      const t = topology(workers);
      for (const f of ['role-api.env', 'role-worker.env', 'role-models.env']) {
        expect(statSync(join(t.dir, f)).mode & 0o077).toBe(0);
      }
    }
  });
});

describe('the deploy and its rollback cover the model host', () => {
  it('scales, counts, probes and image-checks it with the other services', () => {
    expect(DEPLOY).toMatch(/--scale "\$MODELS_SERVICE=\$DESIRED_MODELS" "\$MODELS_SERVICE"/);
    expect(ROLLBACK).toMatch(/--scale "\$\{PROJECT_NAME\}-models=\$\{DESIRED_MODELS:-0\}"/);
    expect(DEPLOY).toMatch(
      /\[err\] only \$\{models\}\/\$\{DESIRED_MODELS\} model host\(s\) started/,
    );
    expect(DEPLOY).toMatch(/probe_replica "\$\{i#m\}" "\$path" "\$MODELS_SERVICE"/);
    expect(DEPLOY).toMatch(/\[err\] model host \$cid does not run \$want/);
    expect(DEPLOY).toMatch(/echo "\[mem\] budget: \$\{MEM_BUDGET\}"/);
  });

  it('checks the target can host models before bringing it up, on deploy and on rollback', () => {
    const deployUp = DEPLOY.indexOf('rollout "${IMAGE_REF}"');
    expect(DEPLOY.lastIndexOf('match_models_topology "${IMAGE_REF}"', deployUp)).toBeGreaterThan(
      -1,
    );
    const rollbackUp = ROLLBACK.indexOf('rollout "${TARGET}"');
    expect(ROLLBACK.lastIndexOf('match_models_topology "${TARGET}"', rollbackUp)).toBeGreaterThan(
      -1,
    );
  });

  it('stages a change of topology before bringing everything up, on deploy and on rollback', () => {
    const deployUp = DEPLOY.indexOf('rollout "${IMAGE_REF}"');
    const deployStage = DEPLOY.lastIndexOf('stage_topology_change\n', deployUp);
    expect(deployStage).toBeGreaterThan(
      DEPLOY.lastIndexOf('match_models_topology "${IMAGE_REF}"', deployUp),
    );
    const rollbackUp = ROLLBACK.indexOf('rollout "${TARGET}"');
    const rollbackStage = ROLLBACK.lastIndexOf('stage_topology_change\n', rollbackUp);
    expect(rollbackStage).toBeGreaterThan(
      ROLLBACK.lastIndexOf('match_models_topology "${TARGET}"', rollbackUp),
    );
  });

  it('restart matches the pinned image’s topology before restarting anything', () => {
    const restart = between(DEPLOY, 'echo "[deploy] restart only"', '\nelse\n');
    expect(restart.indexOf('match_models_topology "${IMAGE_REF}"')).toBeGreaterThan(-1);
    expect(restart.indexOf('match_models_topology')).toBeLessThan(
      restart.indexOf('docker-compose restart'),
    );
  });

  it('never loads two sets of models side by side when the topology changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deploy-models-stage-'));
    const env = {
      PATH: process.env.PATH ?? '',
      PROJECT_NAME: 'inite-brain-service',
      PORT: '3000',
      BRAIN_REPLICAS: '1',
      BRAIN_WORKER_REPLICAS: '1',
      MODELS_REPLICAS: '1',
    };
    execFileSync('bash', ['-ec', between(DEPLOY, 'tee deploy-lib.sh', '. ./deploy-lib.sh')], {
      cwd: dir,
      env,
    });
    // docker-compose stubbed: records every call; `ps -q <models>` answers
    // a running container when MODELS_UP=1 or once an `up` named the
    // service, `ps -q` of another service always does; every probe (a
    // `docker exec` into the container `ps` named) succeeds.
    const stub = (modelsUp: boolean, desired: number) => `
      timeout() { shift; "$@"; }
      docker() { echo running; }
      docker-compose() {
        case "$1" in
          ps)
            if [ "$3" != "inite-brain-service-models" ]; then echo c1
            elif ${modelsUp ? 'true' : 'grep -q "^CALL up .* $3\$" calls.log'}; then echo m1; fi
            return 0 ;;
          exec) return 0 ;;
          *) echo "CALL $*" >> calls.log ;;
        esac
      }
      . ./deploy-lib.sh
      DESIRED_MODELS=${desired}
      stage_topology_change
    `;
    const run = (modelsUp: boolean, desired: number): string[] => {
      writeFileSync(join(dir, 'calls.log'), '');
      execFileSync('bash', ['-ec', stub(modelsUp, desired)], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '' },
      });
      return readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean);
    };

    // Entering: the old worker (its own models) stops before the host starts.
    expect(run(false, 1)).toEqual([
      'CALL stop inite-brain-service-worker',
      'CALL up -d --no-deps --scale inite-brain-service-models=1 inite-brain-service-models',
    ]);
    // Leaving: host and worker stop before the in-process api starts.
    expect(run(true, 0)).toEqual([
      'CALL stop inite-brain-service-models inite-brain-service-worker',
      'CALL up -d --no-deps --scale inite-brain-service=1 inite-brain-service',
    ]);
    // No change of topology: nothing staged.
    expect(run(true, 1)).toEqual([]);
    expect(run(false, 0)).toEqual([]);
  });

  it('a target from before the model host gets in-process models and their budget back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deploy-models-lib-'));
    const env = {
      PATH: process.env.PATH ?? '',
      PROJECT_NAME: 'inite-brain-service',
      PORT: '3000',
      BRAIN_REPLICAS: '1',
      BRAIN_WORKER_REPLICAS: '1',
      MODELS_REPLICAS: '1',
      INPROC_MEM_LIMIT: '4g',
      INPROC_MEM_RESERVATION: '1536m',
      API_MEM_LIMIT: '1536m',
      API_MEM_RESERVATION: '512m',
      WORKER_MEM_LIMIT: '2560m',
      WORKER_MEM_RESERVATION: '768m',
      MODELS_MEM_LIMIT: '3g',
      MODELS_MEM_RESERVATION: '2g',
    };
    execFileSync('bash', ['-ec', between(DEPLOY, 'tee deploy-lib.sh', '. ./deploy-lib.sh')], {
      cwd: dir,
      env,
    });
    writeFileSync(
      join(dir, 'docker-compose.yml'),
      [
        '    depends_on: { "inite-brain-service-models": { condition: service_healthy } }  # brain-models-dep',
        '    mem_limit: 1536m  # brain-mem:inproc',
        '    mem_reservation: 512m  # brain-mem:inproc',
        '    mem_limit: 2560m  # brain-mem:inproc',
        '    depends_on: []',
        '    mem_limit: 3g',
        '',
      ].join('\n'),
    );
    for (const f of ['role-api.env', 'role-worker.env']) {
      writeFileSync(
        join(dir, f),
        `PROCESS_ROLE=${f === 'role-api.env' ? 'api' : 'worker'}\nMODEL_SERVICE_URL=http://x:3000\nMODEL_SERVICE_TOKEN=t\n`,
      );
    }
    // `docker` stubbed: the old image refuses PROCESS_ROLE=models.
    const out = execFileSync(
      'bash',
      [
        '-ec',
        'docker() { return 1; }; . ./deploy-lib.sh; match_models_topology old@sha256:1; echo "desired=$DESIRED_MODELS"',
      ],
      { cwd: dir, env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8' },
    );
    expect(out).toMatch(/predates PROCESS_ROLE=models/);
    expect(out).toContain('desired=0');
    const compose = readFileSync(join(dir, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('depends_on: []  # brain-models-dep');
    expect(compose.match(/mem_limit: 4g {2}# brain-mem:inproc/g)).toHaveLength(2);
    expect(compose).toContain('mem_reservation: 1536m  # brain-mem:inproc');
    expect(compose).toContain('    mem_limit: 3g\n');
    expect(readFileSync(join(dir, 'role-api.env'), 'utf8')).toBe('PROCESS_ROLE=api\n');
    expect(readFileSync(join(dir, 'role-worker.env'), 'utf8')).toBe('PROCESS_ROLE=worker\n');
    const lib = readFileSync(join(dir, 'deploy-lib.sh'), 'utf8');
    expect(lib).toContain('DESIRED_MODELS="0"');
    // Later steps print the budget that actually applies.
    expect(lib).toContain(
      'MEM_BUDGET="api and worker 4g each (reserved 1536m), in-process models; no model host"',
    );

    // A target that hosts models changes nothing.
    const kept = execFileSync(
      'bash',
      [
        '-ec',
        'docker() { return 0; }; DESIRED_MODELS=1; . ./deploy-lib.sh; DESIRED_MODELS=1; match_models_topology new@sha256:2; echo "desired=$DESIRED_MODELS"',
      ],
      { cwd: dir, env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8' },
    );
    expect(kept).toContain('desired=1');
  });
});
