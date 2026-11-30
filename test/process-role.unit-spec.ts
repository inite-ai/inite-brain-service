/**
 * PROCESS_ROLE — role → flag-bundle mapping (common/process-role.ts) and
 * its boot-time validation (common/env-validation.ts).
 *
 * The mapping is applied in main.ts BEFORE NestFactory.create, mutating
 * process.env only for flags the operator left unset. These tests run the
 * pure function against plain objects — no Nest app, no DB.
 *
 * Load-bearing literals (each matches how the reader parses the flag):
 *   - WORKER_LOOP_ENABLED: WorkerLoopService disables ONLY on '0'.
 *   - JOB_WORKER_POOL_SIZE: JobWorkerPool sizes on parseInt(...); 0 disables.
 */
import { applyProcessRole, roleWarmsAtBoot } from '../src/common/process-role';
import { validateEnv } from '../src/common/env-validation';

function baseDevEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    SURREALDB_URL: 'ws://db:8000',
    SURREALDB_USERNAME: 'root',
    SURREALDB_PASSWORD: 'root',
    OPENAI_API_KEY: 'sk-test',
    BRAIN_API_KEYS: '[]',
  };
}

describe('applyProcessRole — role → flag mapping', () => {
  it('all (explicit) applies nothing and touches no flags', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: 'all' };
    const lines = applyProcessRole(env);
    expect(lines).toEqual([]);
    expect(env).toEqual({ PROCESS_ROLE: 'all' });
  });

  it('unset PROCESS_ROLE behaves as all — byte-identical env', () => {
    const env: NodeJS.ProcessEnv = { WORKER_LOOP_ENABLED: '1' };
    const before = { ...env };
    expect(applyProcessRole(env)).toEqual([]);
    expect(env).toEqual(before);
  });

  it('api stops claiming jobs and keeps one pool thread for request-path offloads', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: 'api' };
    const lines = applyProcessRole(env);
    expect(env.WORKER_LOOP_ENABLED).toBe('0');
    // search tokenBudget shaping runs on the pool from the request path:
    // 0 would put it back on the event loop.
    expect(env.JOB_WORKER_POOL_SIZE).toBe('1');
    expect(env.CHAT_ROUTE_NLI_ENABLED).toBeUndefined();
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).toContain('WORKER_LOOP_ENABLED=0');
    expect(lines.join('\n')).toContain('JOB_WORKER_POOL_SIZE=1');
  });

  it('worker changes no flags — extraction there needs the NLI model', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: 'worker' };
    const lines = applyProcessRole(env);
    // Extraction grounds open values through the NLI model, so the worker
    // must not switch it off; queue loop and pool keep their defaults.
    expect(env.CHAT_ROUTE_NLI_ENABLED).toBeUndefined();
    expect(env.WORKER_LOOP_ENABLED).toBeUndefined();
    expect(env.JOB_WORKER_POOL_SIZE).toBeUndefined();
    expect(lines).toEqual([]);
  });

  it('explicit env always wins over the role default', () => {
    const env: NodeJS.ProcessEnv = {
      PROCESS_ROLE: 'api',
      WORKER_LOOP_ENABLED: '1',
      JOB_WORKER_POOL_SIZE: '4',
    };
    const lines = applyProcessRole(env);
    expect(env.WORKER_LOOP_ENABLED).toBe('1');
    expect(env.JOB_WORKER_POOL_SIZE).toBe('4');
    // Skips are still reported so the operator sees the decision.
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toContain('not applied');
  });

  it('normalizes case and surrounding whitespace', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: '  API ' };
    applyProcessRole(env);
    expect(env.WORKER_LOOP_ENABLED).toBe('0');
    expect(env.JOB_WORKER_POOL_SIZE).toBe('1');
  });

  it('unknown role applies nothing (validation rejects it at boot)', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: 'apy' };
    expect(applyProcessRole(env)).toEqual([]);
    expect(env).toEqual({ PROCESS_ROLE: 'apy' });
  });
});

describe('validateEnv — PROCESS_ROLE', () => {
  it('accepts api/worker/all', () => {
    for (const role of ['api', 'worker', 'all']) {
      const env = baseDevEnv();
      env.PROCESS_ROLE = role;
      expect(() => validateEnv(env)).not.toThrow();
    }
  });

  it('accepts unset PROCESS_ROLE', () => {
    expect(() => validateEnv(baseDevEnv())).not.toThrow();
  });

  it('rejects an unknown role', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'apy';
    expect(() => validateEnv(env)).toThrow(/PROCESS_ROLE must be one of/);
  });

  it('rejects api role with JOBS_QUEUE_MODE=inline', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'api';
    env.JOBS_QUEUE_MODE = 'inline';
    expect(() => validateEnv(env)).toThrow(/JOBS_QUEUE_MODE=enqueue/);
  });

  it('rejects worker role with JOBS_QUEUE_MODE=inline', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'worker';
    env.JOBS_QUEUE_MODE = 'inline';
    expect(() => validateEnv(env)).toThrow(/inline mode executes/);
  });

  it('rejects api role with a typo queue mode (parses as inline)', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'api';
    env.JOBS_QUEUE_MODE = 'enqueu';
    expect(() => validateEnv(env)).toThrow(/JOBS_QUEUE_MODE=enqueue/);
  });

  it('allows role=all with JOBS_QUEUE_MODE=inline (single-process kill switch)', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'all';
    env.JOBS_QUEUE_MODE = 'inline';
    expect(() => validateEnv(env)).not.toThrow();
  });

  it('allows api role with explicit JOBS_QUEUE_MODE=enqueue', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'api';
    env.JOBS_QUEUE_MODE = 'enqueue';
    expect(() => validateEnv(env)).not.toThrow();
  });
});

describe('PROCESS_ROLE=models — the model host', () => {
  it('applies no queue flags (it boots no job loop) and warms every model', () => {
    const env: NodeJS.ProcessEnv = { PROCESS_ROLE: 'models' };
    expect(applyProcessRole(env)).toEqual([]);
    expect(env).toEqual({ PROCESS_ROLE: 'models' });
    expect(roleWarmsAtBoot('cross-encoder', 'models')).toBe(true);
    expect(roleWarmsAtBoot('local-ner', 'models')).toBe(true);
  });

  it('validates without the queue-mode requirement (it runs no jobs)', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'models';
    env.JOBS_QUEUE_MODE = 'inline';
    expect(() => validateEnv(env)).not.toThrow();
  });

  it('refuses MODEL_SERVICE_URL on the host itself', () => {
    const env = baseDevEnv();
    env.PROCESS_ROLE = 'models';
    env.MODEL_SERVICE_URL = 'http://brain-models:3000';
    expect(() => validateEnv(env)).toThrow(/must not be set on PROCESS_ROLE=models/);
  });
});

describe('validateEnv — MODEL_SERVICE_URL', () => {
  it('accepts an http(s) URL on api, worker and all', () => {
    for (const role of ['api', 'worker', 'all', undefined]) {
      const env = baseDevEnv();
      if (role) env.PROCESS_ROLE = role;
      env.MODEL_SERVICE_URL = 'http://brain-models:3000';
      expect(() => validateEnv(env)).not.toThrow();
    }
  });

  it('refuses a value that is not an absolute http(s) URL', () => {
    for (const bad of ['brain-models:3000', 'ftp://brain-models', 'not a url']) {
      const env = baseDevEnv();
      env.MODEL_SERVICE_URL = bad;
      expect(() => validateEnv(env)).toThrow(/MODEL_SERVICE_URL must be an absolute http\(s\) URL/);
    }
  });
});

describe('roleWarmsAtBoot — each role warms only the models it calls', () => {
  it('all (default and unset) warms everything', () => {
    for (const role of [undefined, 'all', ' ALL ']) {
      expect(roleWarmsAtBoot('cross-encoder', role)).toBe(true);
      expect(roleWarmsAtBoot('local-ner', role)).toBe(true);
    }
  });

  it('worker leaves the reranker cold: no job calls it', () => {
    expect(roleWarmsAtBoot('cross-encoder', 'worker')).toBe(false);
    expect(roleWarmsAtBoot('local-ner', 'worker')).toBe(true);
  });

  it('api leaves NER cold: extraction is queued', () => {
    expect(roleWarmsAtBoot('local-ner', 'api')).toBe(false);
    expect(roleWarmsAtBoot('cross-encoder', 'api')).toBe(true);
  });

  it('an unknown role warms everything (boot validation rejects it anyway)', () => {
    expect(roleWarmsAtBoot('cross-encoder', 'apy')).toBe(true);
    expect(roleWarmsAtBoot('local-ner', 'apy')).toBe(true);
  });
});
