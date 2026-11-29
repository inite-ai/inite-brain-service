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
