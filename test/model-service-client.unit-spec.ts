/**
 * The api/worker side of the model host (MODEL_SERVICE_URL). Pinned here:
 *   - the client is inert unless the URL is set, and always inert on the
 *     model host itself (no process calls itself);
 *   - readiness per model follows the host's `/ready` report, and a
 *     network failure drops it at once (callers degrade without waiting
 *     for the next poll) while an HTTP error status does not;
 *   - each in-process model service, given an enabled client, loads NO
 *     local model and keeps its own degrade contract: embed → not ready /
 *     503 and a refused space mismatch, rerank → [] (identity order),
 *     NER → [], NLI → punctuation / undefined.
 */
import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { ModelServiceClient } from '../src/ai/model-service/model-service.client';
import { ModelServiceError } from '../src/ai/model-service/model-service.error';
import type {
  ModelHostReadiness,
  ModelKind,
  ModelStatus,
} from '../src/ai/model-service/model-service.protocol';
import { EmbedderService } from '../src/ai/embedder.service';
import { BgeM3EmbedderProvider } from '../src/ai/embedder/bge-m3-embedder.provider';
import {
  declaredSpace,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
} from '../src/ai/embedder/embedding-space';
import { RemoteCrossEncoderScorer } from '../src/ai/model-service/remote-cross-encoder.scorer';
import { CROSS_ENCODER_SCORER_PROVIDER } from '../src/ai/cross-encoder/cross-encoder-scorer.provider';
import { LocalCrossEncoderProvider } from '../src/ai/cross-encoder/local-cross-encoder.provider';
import { CrossEncoderService } from '../src/ai/cross-encoder.service';
import { LocalNerService } from '../src/ai/local-ner.service';
import { IntentClassifierService } from '../src/admin/intent-classifier.service';
import { RemoteBgeM3 } from '../src/ai/embedder/bge-m3-remote';
import {
  EMBED_BATCH_MAX_BYTES,
  MODEL_HOST_BODY_LIMIT_BYTES,
} from '../src/ai/model-service/model-service.protocol';

const URL_ = 'http://brain-models:3000';
const BGE_SPACE = (() => {
  const id = providerIdOf(declaredSpace('bge-m3'));
  return embeddingSpaceIdFromProviderId(id, 'l2') ?? id;
})();

function cfg(env: Record<string, string | undefined>): ConfigService {
  return {
    get: <T>(key: string, dflt?: T) => (env[key] ?? dflt) as T,
  } as unknown as ConfigService;
}

function status(over: Partial<ModelStatus> = {}): ModelStatus {
  return { enabled: true, ready: true, model: 'm', ...over };
}

function report(models: Partial<Record<ModelKind, ModelStatus>>): ModelHostReadiness {
  const all = {
    embed: status({ spaceId: BGE_SPACE, dim: 1024 }),
    nli: status(),
    ner: status(),
    rerank: status(),
    ...models,
  };
  return {
    ready: Object.values(all).every((m) => !m.enabled || m.ready),
    role: 'models',
    models: all,
  };
}

interface Call {
  path: string;
  body: unknown;
}

/** A fake host: `/ready` answers `ready()`, POST paths answer `routes[path]`. */
function fakeHost(
  ready: () => ModelHostReadiness | Error,
  routes: Record<string, (body: never) => { status?: number; body: unknown } | Error> = {},
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === '/ready') {
      const r = ready();
      if (r instanceof Error) throw r;
      return new Response(JSON.stringify(r), { status: r.ready ? 200 : 503 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    const route = routes[path];
    if (!route) return new Response('not found', { status: 404 });
    const out = route(body as never);
    if (out instanceof Error) throw out;
    return new Response(JSON.stringify(out.body), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function client(
  host: ReturnType<typeof fakeHost>,
  env: Record<string, string> = {},
  workerLoop?: { registerClaimGate: jest.Mock },
): Promise<ModelServiceClient> {
  const c = new ModelServiceClient(
    cfg({ MODEL_SERVICE_URL: `${URL_}/`, ...env }),
    workerLoop as never,
  );
  c.setFetchForTesting(host.fetchImpl);
  await c.refresh().catch(() => undefined);
  return c;
}

describe('ModelServiceClient', () => {
  it('is inert without MODEL_SERVICE_URL, and on the model host itself', () => {
    expect(new ModelServiceClient(cfg({})).enabled).toBe(false);
    expect(new ModelServiceClient(cfg({ MODEL_SERVICE_URL: '  ' })).enabled).toBe(false);
    expect(
      new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, PROCESS_ROLE: 'models' })).enabled,
    ).toBe(false);
    const c = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: `${URL_}//` }));
    expect(c.enabled).toBe(true);
    expect(c.url).toBe(URL_);
  });

  it('reads per-model readiness from /ready, including a 503 report', async () => {
    let r = report({ ner: status({ ready: false }) });
    const c = await client(fakeHost(() => r));
    expect(c.ready('embed')).toBe(true);
    expect(c.ready('ner')).toBe(false);
    r = report({ rerank: status({ enabled: false, ready: false }) });
    await c.refresh();
    expect(c.ready('ner')).toBe(true);
    expect(c.ready('rerank')).toBe(false);
    expect(c.unavailableReason()).toBeUndefined();
  });

  it('drops every model the moment the host is unreachable', async () => {
    let down = false;
    const c = await client(fakeHost(() => (down ? new Error('ECONNREFUSED') : report({}))));
    expect(c.ready('nli')).toBe(true);
    down = true;
    await expect(c.refresh()).rejects.toThrow('ECONNREFUSED');
    expect(c.ready('nli')).toBe(false);
    expect(c.status('embed')).toBeNull();
    expect(c.unavailableReason()).toMatch(/unreachable/);
    c.onModuleDestroy();
  });

  it('an error status rejects the call but keeps the host reachable; a network error does not', async () => {
    const host = fakeHost(() => report({}), {
      '/internal/ner': () => ({ status: 503, body: { message: 'cold' } }),
      '/internal/nli': () => new TypeError('fetch failed'),
    });
    const c = await client(host);
    const err = await c.post('/internal/ner', {}, 1000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelServiceError);
    expect((err as ModelServiceError).status).toBe(503);
    expect(c.ready('ner')).toBe(true);
    await expect(c.post('/internal/nli', {}, 1000)).rejects.toThrow('fetch failed');
    expect(c.ready('nli')).toBe(false);
    c.onModuleDestroy();
  });

  it('forwards a claim gate to the job loop when there is one', async () => {
    const registerClaimGate = jest.fn();
    const c = await client(
      fakeHost(() => report({})),
      {},
      { registerClaimGate },
    );
    const gate = () => true;
    c.gateJobClaims('embedder', gate);
    expect(registerClaimGate).toHaveBeenCalledWith('embedder', gate);
    // No job loop (the host itself): a no-op, not a crash.
    expect(() => new ModelServiceClient(cfg({})).gateJobClaims('x', gate)).not.toThrow();
  });
});

describe('EmbedderService with MODEL_SERVICE_URL', () => {
  const vec = () => new Array(1024).fill(0.01);

  function embedder(c: ModelServiceClient): EmbedderService {
    return new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3', OPENAI_API_KEY: undefined }),
      undefined,
      c,
    );
  }

  it('loads no local bge-m3 when unset — today’s provider, unchanged', () => {
    const s = new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3' }),
      undefined,
      new ModelServiceClient(cfg({})),
    );
    expect((s as unknown as { primary: unknown }).primary).toBeInstanceOf(BgeM3EmbedderProvider);
  });

  it('embeds through the host, in the declared space, with no local model', async () => {
    const host = fakeHost(() => report({}), {
      '/internal/embed': (b: { model: string; input: string[] }) => ({
        body: {
          model: b.model,
          spaceId: BGE_SPACE,
          data: b.input.map((_, index) => ({ index, embedding: vec() })),
        },
      }),
    });
    const s = embedder(await client(host));
    expect((s as unknown as { primary: unknown }).primary).not.toBeInstanceOf(
      BgeM3EmbedderProvider,
    );
    expect(s.isReady()).toBe(true);
    expect(s.primarySpaceId()).toBe(BGE_SPACE);
    const [a, b] = await s.embedManyForWrite(['alpha', 'beta']);
    expect(a).toHaveLength(1024);
    expect(b).toHaveLength(1024);
    expect(host.calls[0]).toEqual({
      path: '/internal/embed',
      body: { model: declaredSpace('bge-m3').model, input: ['alpha', 'beta'] },
    });
  });

  it('is not ready while the host warms, and answers 503 rather than another space', async () => {
    const s = embedder(
      await client(fakeHost(() => report({ embed: status({ ready: false, spaceId: BGE_SPACE }) }))),
    );
    expect(s.isReady()).toBe(false);
    await expect(s.embed('q')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('refuses a host that embeds in a different space', async () => {
    const other = 'openai:text-embedding-3-small:1536:l2';
    const host = fakeHost(() => report({ embed: status({ spaceId: other, dim: 1536 }) }), {
      '/internal/embed': () => ({ body: {} }),
    });
    const s = embedder(await client(host));
    expect(s.isReady()).toBe(false);
    await expect(s.embedForWrite('x')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(host.calls).toHaveLength(0);
  });

  it('holds the job loop’s claims on its own readiness', async () => {
    const registerClaimGate = jest.fn();
    const s = embedder(
      await client(
        fakeHost(() => report({})),
        {},
        { registerClaimGate },
      ),
    );
    await s.onModuleInit();
    expect(registerClaimGate).toHaveBeenCalledTimes(1);
    const gate = registerClaimGate.mock.calls[0][1] as () => boolean;
    expect(gate()).toBe(true);
    await s.onModuleDestroy();
  });
});

describe('cross-encoder via the model host', () => {
  it('the provider factory builds the remote scorer only when the URL is set', () => {
    const local = CROSS_ENCODER_SCORER_PROVIDER.useFactory(
      cfg({}),
      new ModelServiceClient(cfg({})),
    );
    expect(local).toBeInstanceOf(LocalCrossEncoderProvider);
    const remote = CROSS_ENCODER_SCORER_PROVIDER.useFactory(
      cfg({}),
      new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_ })),
    );
    expect(remote).toBeInstanceOf(RemoteCrossEncoderScorer);
  });

  it('scores through the host inside the caller’s deadline; unscored → -Infinity', async () => {
    const host = fakeHost(() => report({}), {
      '/internal/rerank': () => ({ body: { scores: [2, null, -1] } }),
    });
    const scorer = new RemoteCrossEncoderScorer('bge-reranker', await client(host), 2000);
    const out = await scorer.score('q', ['a', 'b', 'c'], Date.now() + 1000);
    expect(out).toEqual([2, Number.NEGATIVE_INFINITY, -1]);
    const sent = host.calls[0]!.body as { budgetMs: number };
    expect(sent.budgetMs).toBeGreaterThan(0);
    expect(sent.budgetMs).toBeLessThan(1000);
    // Through CrossEncoderService: a real order, sigmoid relevance.
    const svc = new CrossEncoderService(cfg({}), scorer);
    expect(
      await svc.rerank('q', [
        { label: 'a', body: '' },
        { label: 'b', body: '' },
        { label: 'c', body: '' },
      ]),
    ).toEqual([0, 2, 1]);
  });

  it('keeps the fusion order when the host is cold, errors, or the deadline is spent', async () => {
    const cold = new RemoteCrossEncoderScorer(
      'm',
      await client(fakeHost(() => report({ rerank: status({ ready: false }) }))),
      2000,
    );
    expect(await cold.score('q', ['a'])).toEqual([]);
    const failing = new RemoteCrossEncoderScorer(
      'm',
      await client(
        fakeHost(() => report({}), { '/internal/rerank': () => ({ status: 500, body: {} }) }),
      ),
      2000,
    );
    expect(await failing.score('q', ['a'])).toEqual([]);
    expect(await failing.score('q', ['a'], Date.now() + 50)).toEqual([]);
    const svc = new CrossEncoderService(cfg({}), failing);
    expect(
      await svc.rerank('q', [
        { label: 'a', body: '' },
        { label: 'b', body: '' },
      ]),
    ).toEqual([0, 1]);
  });
});

describe('local NER via the model host', () => {
  it('loads nothing and returns the host’s spans above the minimum score', async () => {
    const host = fakeHost(() => report({}), {
      '/internal/ner': () => ({
        body: {
          entities: [
            { text: 'Maria', type: 'PER', start: 0, end: 5, score: 0.95 },
            { text: 'x', type: 'MISC', start: 6, end: 7, score: 0.2 },
          ],
        },
      }),
    });
    const svc = new LocalNerService(
      cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }),
      await client(host),
    );
    const warm = jest.spyOn(svc as unknown as { warmup: () => Promise<void> }, 'warmup');
    svc.onModuleInit();
    expect(warm).not.toHaveBeenCalled();
    expect(svc.isReady()).toBe(true);
    expect(await svc.extract('Maria x')).toEqual([
      { text: 'Maria', type: 'PER', start: 0, end: 5, score: 0.95 },
    ]);
    // Cached like a local answer: no second call.
    await svc.extract('Maria x');
    expect(host.calls).toHaveLength(1);
  });

  it('returns [] while the host’s NER is cold or failing', async () => {
    const cold = new LocalNerService(
      cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }),
      await client(fakeHost(() => report({ ner: status({ ready: false }) }))),
    );
    expect(await cold.extract('Maria')).toEqual([]);
    const failing = new LocalNerService(
      cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }),
      await client(
        fakeHost(() => report({}), { '/internal/ner': () => ({ status: 504, body: {} }) }),
      ),
    );
    expect(await failing.extract('Maria')).toEqual([]);
  });
});

describe('NLI via the model host', () => {
  it('classifies and entails through the host with no local model', async () => {
    const host = fakeHost(() => report({}), {
      '/internal/nli': (b: { op: string }) =>
        b.op === 'classify'
          ? { body: { labels: ['question', 'statement'], scores: [0.9, 0.1] } }
          : { body: { labels: ['entailment', null] } },
    });
    const svc = new IntentClassifierService(cfg({}), await client(host));
    svc.onModuleInit();
    expect(svc.isReady()).toBe(true);
    expect(await svc.classify('what is the plan')).toEqual({
      intent: 'ask',
      confidence: 0.9,
      source: 'nli',
    });
    expect(await svc.entails('p', ['h1', 'h2'])).toEqual([true, undefined]);
    expect(svc.warmupStatus()).toEqual({ ready: true, failures: 0, inFlight: false });
  });

  it('falls back to punctuation / undefined while the host is cold or unreachable', async () => {
    const svc = new IntentClassifierService(
      cfg({}),
      await client(fakeHost(() => new Error('ECONNREFUSED'))),
    );
    expect(svc.isReady()).toBe(false);
    expect((await svc.classify('what is the plan')).source).toBe('punctuation');
    expect(await svc.nli('p', ['h'])).toEqual([undefined]);
    expect(svc.warmupStatus().lastError).toMatch(/unreachable/);
  });
});

describe('ModelServiceClient — the /ready poll survives failures', () => {
  afterEach(() => jest.useRealTimers());

  it('resumes after a failed call clears a pending poll, and goes ready when the host recovers', async () => {
    jest.useFakeTimers();
    let up = true;
    const host = fakeHost(() => (up ? report({}) : new Error('ECONNREFUSED')), {
      '/internal/ner': () => new TypeError('fetch failed'),
    });
    const c = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_ }));
    c.setFetchForTesting(host.fetchImpl);
    c.onModuleInit(); // first poll
    await jest.advanceTimersByTimeAsync(0);
    expect(c.ready('embed')).toBe(true); // a slow (10 s) poll is now pending
    up = false;
    // A failed model call clears that pending poll and must re-arm a fast one.
    await expect(c.post('/internal/ner', {}, 1000)).rejects.toThrow('fetch failed');
    expect(c.ready('embed')).toBe(false);
    await jest.advanceTimersByTimeAsync(2_000); // fast poll: host still down
    expect(c.ready('embed')).toBe(false);
    up = true;
    await jest.advanceTimersByTimeAsync(2_000); // and again: host back
    expect(c.ready('embed')).toBe(true);
    c.onModuleDestroy();
  });

  it('publishes brain_model_host_ready for enabled models, 0 while unreachable', async () => {
    const set = jest.fn();
    const remove = jest.fn();
    const metrics = { modelHostReady: { set, remove } };
    let up = true;
    const c = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_ }), undefined, metrics as never);
    c.setFetchForTesting(
      fakeHost(() =>
        up ? report({ ner: status({ enabled: false, ready: false }) }) : new Error('down'),
      ).fetchImpl,
    );
    await c.refresh();
    expect(set).toHaveBeenCalledWith({ model: 'embed' }, 1);
    expect(remove).toHaveBeenCalledWith({ model: 'ner' });
    up = false;
    await c.refresh().catch(() => undefined);
    expect(set).toHaveBeenLastCalledWith({ model: 'rerank' }, 0);
    c.onModuleDestroy();
  });
});

describe('ModelServiceClient — priority and backpressure', () => {
  function seen() {
    const headers: Array<Record<string, string>> = [];
    let full = 0;
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === '/ready') return new Response(JSON.stringify(report({})), { status: 200 });
      headers.push(init?.headers as Record<string, string>);
      if (full > 0) {
        full--;
        return new Response('{"message":"queue is full"}', { status: 429 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;
    return {
      fetchImpl,
      headers,
      fill: (n: number) => {
        full = n;
      },
    };
  }

  it('labels api calls request and worker calls background', async () => {
    for (const [role, want] of [
      ['api', 'request'],
      ['all', 'request'],
      ['worker', 'background'],
    ] as const) {
      const h = seen();
      const c = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, PROCESS_ROLE: role }));
      c.setFetchForTesting(h.fetchImpl);
      await c.post('/internal/ner', {}, 1000);
      expect(h.headers[0]!['x-model-priority']).toBe(want);
    }
  });

  it('a background call waits out a full queue; a request call degrades at once', async () => {
    const bg = seen();
    const worker = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, PROCESS_ROLE: 'worker' }));
    worker.setFetchForTesting(bg.fetchImpl);
    bg.fill(2);
    await expect(worker.post('/internal/ner', {}, 5_000)).resolves.toEqual({ ok: true });
    expect(bg.headers).toHaveLength(3);

    const rq = seen();
    const api = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, PROCESS_ROLE: 'api' }));
    api.setFetchForTesting(rq.fetchImpl);
    rq.fill(1);
    const err = (await api
      .post('/internal/ner', {}, 5_000)
      .catch((e: unknown) => e)) as ModelServiceError;
    expect(err.status).toBe(429);
    expect(rq.headers).toHaveLength(1);
  });

  it('a background call gives up when its own deadline does', async () => {
    const bg = seen();
    const worker = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, PROCESS_ROLE: 'worker' }));
    worker.setFetchForTesting(bg.fetchImpl);
    bg.fill(1_000);
    const err = (await worker
      .post('/internal/ner', {}, 300)
      .catch((e: unknown) => e)) as ModelServiceError;
    expect(err.status).toBe(429);
  });
});

describe('embed batches stay under the host body limit', () => {
  it('splits a batch by bytes as well as by count, keeping order', async () => {
    const sizes: number[] = [];
    const fetchImpl = (async (_i: string, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body)) as { input: string[] };
      sizes.push(body.input.length);
      return new Response(
        JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: [t.length] })) }),
      );
    }) as unknown as typeof fetch;
    const r = new RemoteBgeM3({
      url: 'http://h/e',
      model: 'm',
      dim: 1,
      maxBatch: 96,
      maxBatchBytes: 10,
      fetchImpl,
    });
    const out = await r.embedBatch(['aaaa', 'bbbb', 'cccc', 'dd', 'eeeeeeeeeeeeeeee']);
    expect(out).toEqual([[4], [4], [4], [2], [16]]);
    // 4+4 fit 10; 4+2 fit; the 16-byte text travels alone rather than failing.
    expect(sizes).toEqual([2, 2, 1]);
  });

  it('the byte budget sits under the host body limit', () => {
    expect(EMBED_BATCH_MAX_BYTES).toBeLessThan(MODEL_HOST_BODY_LIMIT_BYTES);
  });
});

describe('the host re-warms a cold model without waiting for a request', () => {
  it('LocalNerService.load loads a cold model, respects its failure latch, and is off when disabled', () => {
    const svc = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }));
    const worker = jest
      .spyOn(svc as unknown as { warmupWorker: () => Promise<void> }, 'warmupWorker')
      .mockResolvedValue(undefined);
    (svc as unknown as { failedUntil: number }).failedUntil = Date.now() + 60_000;
    void svc.load();
    expect(worker).not.toHaveBeenCalled();
    (svc as unknown as { failedUntil: number }).failedUntil = 0;
    void svc.load();
    expect(worker).toHaveBeenCalledTimes(1);
    const off = new LocalNerService(cfg({}));
    const offWorker = jest
      .spyOn(off as unknown as { warmupWorker: () => Promise<void> }, 'warmupWorker')
      .mockResolvedValue(undefined);
    void off.load();
    expect(offWorker).not.toHaveBeenCalled();
  });

  it('IntentClassifierService.load loads a cold model and respects its backoff latch', async () => {
    const svc = new IntentClassifierService(cfg({}));
    const worker = jest
      .spyOn(svc as unknown as { warmupWorker: () => Promise<void> }, 'warmupWorker')
      .mockResolvedValue(undefined);
    (svc as unknown as { nextWarmupAt: number }).nextWarmupAt = Date.now() + 60_000;
    void svc.load();
    expect(worker).not.toHaveBeenCalled();
    (svc as unknown as { nextWarmupAt: number }).nextWarmupAt = 0;
    void svc.load();
    expect(worker).toHaveBeenCalledTimes(1);
    await svc.onApplicationShutdown();
  });
});

describe('a host that unloads idle models: cold is available', () => {
  const vec = () => new Array(1024).fill(0.01);

  /** A host whose models are in `state`, recording each call's headers. */
  function lifecycleHost(
    state: () => Partial<Record<ModelKind, Partial<ModelStatus>>>,
    answer: (path: string) => { status: number; body: unknown },
  ) {
    const calls: Array<{ path: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === '/ready') {
        const over = state();
        const models = Object.fromEntries(
          Object.entries(over).map(([k, v]) => [
            k,
            status({ ...(k === 'embed' ? { spaceId: BGE_SPACE, dim: 1024 } : {}), ...v }),
          ]),
        );
        return new Response(JSON.stringify(report(models)), { status: 200 });
      }
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, headers: init?.headers as Record<string, string>, body });
      const out = answer(path);
      return new Response(JSON.stringify(out.body), { status: out.status });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  const cold = { ready: false, state: 'cold' as const, loadedOnce: true };
  const failed = { ready: false, state: 'failed' as const };
  const allCold = { embed: cold, nli: cold, ner: cold, rerank: cold };
  const embedOk = (path: string) =>
    path === '/internal/embed'
      ? { status: 200, body: { data: [{ index: 0, embedding: vec() }] } }
      : { status: 503, body: { message: 'cold' } };

  async function boot(
    host: ReturnType<typeof lifecycleHost>,
    env: Record<string, string> = {},
    workerLoop?: { registerClaimGate: jest.Mock },
  ) {
    const c = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: URL_, ...env }), workerLoop as never);
    c.setFetchForTesting(host.fetchImpl);
    await c.refresh();
    return c;
  }

  it('available() is warm or cold; ready() stays warm-only; failed is neither', async () => {
    const c = await boot(lifecycleHost(() => ({ embed: cold, ner: failed }), embedOk));
    expect(c.available('embed')).toBe(true);
    expect(c.ready('embed')).toBe(false);
    expect(c.available('ner')).toBe(false);
    expect(c.available('nli')).toBe(true);
  });

  it('the worker’s claim gate opens on a cold embedder and closes on a failed one', async () => {
    let embed: Partial<ModelStatus> = cold;
    const registerClaimGate = jest.fn();
    const host = lifecycleHost(() => ({ embed }), embedOk);
    const c = await boot(host, { PROCESS_ROLE: 'worker' }, { registerClaimGate });
    const s = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, c);
    await s.onModuleInit();
    const gate = registerClaimGate.mock.calls[0][1] as () => boolean;
    expect(gate()).toBe(true);
    // The first job's embed is what warms it: background, waiting up to 60 s.
    await expect(s.embedForWrite('job text')).resolves.toHaveLength(1024);
    expect(host.calls[0]!.headers).toMatchObject({
      'x-model-priority': 'background',
      'x-model-cold-wait-ms': '60000',
    });
    embed = failed;
    await c.refresh();
    expect(gate()).toBe(false);
    await s.onModuleDestroy();
  });

  it('api embeds wait per purpose: a write waits for the load, a query ~2 s', async () => {
    const host = lifecycleHost(() => ({ embed: cold }), embedOk);
    const s = new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3' }),
      undefined,
      await boot(host),
    );
    expect(s.isReady()).toBe(true);
    await s.embedForWrite('a fact to persist');
    await s.embed('a query');
    expect(host.calls.map((c) => c.headers['x-model-cold-wait-ms'])).toEqual(['20000', '2000']);
    expect(host.calls.every((c) => c.headers['x-model-priority'] === 'request')).toBe(true);
  });

  it('a cold host past the wait is a 503 (the write contract), and queries share one window', async () => {
    const host = lifecycleHost(
      () => ({ embed: cold }),
      () => ({ status: 503, body: { message: 'embed is loading; not served now' } }),
    );
    const s = new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3' }),
      undefined,
      await boot(host),
    );
    await expect(s.embedForWrite('x')).rejects.toBeInstanceOf(ServiceUnavailableException);
    const t0 = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      await expect(s.embed('first query')).rejects.toBeInstanceOf(ServiceUnavailableException);
      now.mockReturnValue(t0 + 1_500);
      await expect(s.embed('second query')).rejects.toBeInstanceOf(ServiceUnavailableException);
      now.mockReturnValue(t0 + 5_000);
      await expect(s.embed('third query')).rejects.toBeInstanceOf(ServiceUnavailableException);
    } finally {
      now.mockRestore();
    }
    const waits = host.calls.slice(1).map((c) => c.headers['x-model-cold-wait-ms']);
    // One ~2 s window for the spell: 2000, then what is left of it, then nothing.
    expect(waits).toEqual(['2000', '500', '0']);
  });

  it('rerank, NER and NLI call a cold host (that call starts its load) and degrade on its 503', async () => {
    const host = lifecycleHost(() => allCold, embedOk);
    const c = await boot(host);
    const scorer = new RemoteCrossEncoderScorer('bge-reranker-base', c, 2000);
    expect(await scorer.score('q', ['a'], Date.now() + 1_000)).toEqual([]);
    const ner = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), c);
    expect(await ner.extract('Maria Ivanova')).toEqual([]);
    const nli = new IntentClassifierService(cfg({}), c);
    expect((await nli.classify('tell me the plan')).source).toBe('punctuation');
    expect(host.calls.map((x) => x.path)).toEqual([
      '/internal/rerank',
      '/internal/ner',
      '/internal/nli',
    ]);
  });

  it('a booting host (cold, never loaded) is not available, so the claim gate stays shut', async () => {
    const booting = { ready: false, state: 'cold' as const, loadedOnce: false };
    const c = await boot(lifecycleHost(() => ({ embed: booting }), embedOk));
    expect(c.available('embed')).toBe(false);
    // An older host reports no lifecycle fields: `ready` decides.
    const old = await boot(lifecycleHost(() => ({ embed: { ready: false } }), embedOk));
    expect(old.available('embed')).toBe(false);
  });

  it('the embed probe does not touch an idle host embedder, and still fails when it should', async () => {
    let embed: Partial<ModelStatus> = cold;
    let space = BGE_SPACE;
    const host = lifecycleHost(
      () => ({ embed: { ...embed, spaceId: space } }),
      () => ({ status: 200, body: { data: [{ index: 0, embedding: vec() }] } }),
    );
    const s = new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3' }),
      undefined,
      await boot(host),
    );
    // Idle (cold after a load): available, nothing sent, nothing loaded.
    expect(await s.embedForProbe('probe text')).toBeNull();
    expect(host.calls).toHaveLength(0);
    // Warm: one embed, marked as a probe so it is not counted as use.
    embed = { ready: true, state: 'warm', loadedOnce: true };
    expect(await s.embedForProbe('probe text')).toHaveLength(1024);
    expect(host.calls[0]!.headers).toMatchObject({ 'x-model-probe': '1' });
    // Failed, or another space: the probe fails.
    embed = failed;
    await (s as unknown as { modelService: ModelServiceClient }).modelService.refresh();
    await expect(s.embedForProbe('probe text')).rejects.toBeInstanceOf(ServiceUnavailableException);
    embed = cold;
    space = 'openai:text-embedding-3-small:1536:l2';
    await (s as unknown as { modelService: ModelServiceClient }).modelService.refresh();
    await expect(s.embedForProbe('probe text')).rejects.toThrow();
  });

  it("embed(text, 'write') takes the write lane (a write-deciding vector waits like a write)", async () => {
    const host = lifecycleHost(() => ({ embed: cold }), embedOk);
    const s = new EmbedderService(
      cfg({ EMBEDDER_PROVIDER: 'bge-m3' }),
      undefined,
      await boot(host),
    );
    await s.embed('name: Maria', 'write');
    expect(host.calls[0]!.headers['x-model-cold-wait-ms']).toBe('20000');
  });

  it('a worker’s NER call waits out a cold NER load; an api one does not', async () => {
    const host = lifecycleHost(
      () => allCold,
      () => ({ status: 200, body: { entities: [] } }),
    );
    const worker = await boot(host, { PROCESS_ROLE: 'worker' });
    await new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), worker).extract('A');
    const api = await boot(host);
    await new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), api).extract('B');
    const budgets = host.calls.map((c) => (c.body as { budgetMs: number }).budgetMs);
    expect(budgets).toEqual([63_000, 3_000]);
  });

  it('logs a cold-host degrade once per spell, every other failure each time', async () => {
    const c = await boot(lifecycleHost(() => allCold, embedOk));
    const cold503 = new ModelServiceError('model host /internal/nli answered 503: loading', 503);
    expect(c.shouldWarn('nli', cold503)).toBe(true);
    expect(c.shouldWarn('nli', cold503)).toBe(false);
    expect(c.shouldWarn('ner', cold503)).toBe(true);
    expect(c.shouldWarn('nli', new ModelServiceError('500', 500))).toBe(true);
    expect(c.shouldWarn('nli', new Error('network'))).toBe(true);
  });
});

describe('the model services unload on the host’s word', () => {
  it('IntentClassifierService.unload ends the worker and the next load starts cold', async () => {
    const svc = new IntentClassifierService(cfg({}));
    const terminate = jest.fn(async () => 0);
    Object.assign(svc as unknown as Record<string, unknown>, {
      worker: { terminate },
      workerReady: true,
    });
    expect(svc.isReady()).toBe(true);
    await svc.unload();
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(svc.isReady()).toBe(false);
    const warm = jest
      .spyOn(svc as unknown as { warmupWorker: () => Promise<void> }, 'warmupWorker')
      .mockResolvedValue(undefined);
    await svc.load();
    expect(warm).toHaveBeenCalledTimes(1);
    await svc.onApplicationShutdown();
  });

  it('LocalNerService.unload ends the worker', async () => {
    const svc = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }));
    const terminate = jest.fn(async () => 0);
    Object.assign(svc as unknown as Record<string, unknown>, {
      worker: { terminate },
      workerReady: true,
    });
    await svc.unload();
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(svc.isReady()).toBe(false);
  });

  it('EmbedderService.unloadPrimary parks it: nothing but loadPrimary warms it again', async () => {
    const s = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }));
    const primary = (s as unknown as { primary: BgeM3EmbedderProvider }).primary;
    let warm = true;
    jest.spyOn(primary, 'isReady').mockImplementation(() => warm);
    jest.spyOn(primary, 'needsWarmup').mockImplementation(() => !warm);
    const terminate = jest.spyOn(primary, 'terminate').mockImplementation(async () => {
      warm = false;
    });
    const warmup = jest.spyOn(primary, 'warmup').mockImplementation(async () => {
      warm = true;
    });
    await s.unloadPrimary();
    expect(terminate).toHaveBeenCalledTimes(1);
    // A readiness read and a refused embed would re-arm a warmup; parked, they do not.
    expect(s.isReady()).toBe(false);
    await expect(s.embed('q')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(warmup).not.toHaveBeenCalled();
    await s.loadPrimary();
    expect(warmup).toHaveBeenCalledTimes(1);
    expect(s.warmupStatus().ready).toBe(true);
    await s.onModuleDestroy();
  });
});
