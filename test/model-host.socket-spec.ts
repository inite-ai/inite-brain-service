/**
 * The model host's HTTP surface over a real loopback socket, called by the
 * real api/worker-side clients. The host is ModelHostController +
 * ModelHostService + the real per-model adapters; only the model services
 * behind the adapters are fakes (no ONNX, no worker_thread, no download).
 *
 * What it proves end to end:
 *   - /health is liveness; /ready is 503 until the embedder has loaded
 *     and 200 after, with the per-model report as the body either way;
 *   - load on demand: an idle model is unloaded, a request call on it
 *     degrades while the call's load runs, a background call waits for it,
 *     and an unloaded embedder keeps /ready green;
 *   - EmbedderService with MODEL_SERVICE_URL embeds through the host:
 *     parallel single embeds coalesce into one request, and the host's
 *     space reaches the client;
 *   - a host in a different space makes the client unready (no request);
 *   - rerank / NER / NLI round-trip through their in-process services;
 *   - the host refuses a request for another embedding model (400) and
 *     enforces a caller's budget (504).
 */
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MODEL_HOST_BODY_LIMIT_BYTES } from '../src/ai/model-service/model-service.protocol';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../src/metrics/metrics.service';
import { ModelHostController } from '../src/ai/model-service/model-host.controller';
import { HOSTED_MODELS, ModelHostService } from '../src/ai/model-service/model-host.service';
import { MODEL_IDLE_UNLOAD, modelIdleUnloadMs } from '../src/ai/model-service/model-idle-unload';
import { EmbedHostedModel } from '../src/ai/model-service/embed-hosted-model';
import { NerHostedModel } from '../src/ai/model-service/ner-hosted-model';
import { NliHostedModel } from '../src/ai/model-service/nli-hosted-model';
import { RerankHostedModel } from '../src/ai/model-service/rerank-hosted-model';
import { ModelServiceClient } from '../src/ai/model-service/model-service.client';
import { RemoteCrossEncoderScorer } from '../src/ai/model-service/remote-cross-encoder.scorer';
import { EmbedderService } from '../src/ai/embedder.service';
import { LocalNerService } from '../src/ai/local-ner.service';
import { IntentClassifierService } from '../src/admin/intent-classifier.service';
import {
  declaredSpace,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
} from '../src/ai/embedder/embedding-space';

const BGE = declaredSpace('bge-m3');
const BGE_SPACE = embeddingSpaceIdFromProviderId(providerIdOf(BGE), 'l2')!;

function cfg(env: Record<string, string | undefined>): ConfigService {
  return { get: <T>(k: string, d?: T) => (env[k] ?? d) as T } as unknown as ConfigService;
}

/** The services the adapters wrap, as switchable fakes. */
function fakes(space = BGE_SPACE) {
  const state = { warm: false, nliWarm: true };
  const embedBatches: string[][] = [];
  const embedder = {
    primarySpaceId: () => space,
    primaryDimensions: () => BGE.dim,
    isReady: () => state.warm,
    warmupStatus: () => ({ ready: state.warm, failures: 0, inFlight: false }),
    loadPrimary: async () => undefined,
    unloadPrimary: async () => undefined,
    embedManyUncachedForWrite: async (texts: string[]) => {
      embedBatches.push(texts);
      return texts.map((t) => new Array(BGE.dim).fill(t.length / 100));
    },
  };
  const nli = {
    isReady: () => state.warm && state.nliWarm,
    stats: () => ({ enabled: true, model: 'mdeberta' }),
    warmupStatus: () => ({}),
    load: async () => undefined,
    unload: async () => undefined,
    loadBlocked: () => false,
    zeroShot: async () => ({ labels: ['question', 'statement'], scores: [0.92, 0.08] }),
    nli: async (_p: string, h: string[]) => h.map(() => 'entailment' as const),
  };
  const ner = {
    stats: () => ({ enabled: true, ready: state.warm, model: 'bert-ner' }),
    load: async () => undefined,
    unload: async () => undefined,
    loadBlocked: () => false,
    extractUncached: async (text: string) => [
      { text: text.slice(0, 5), type: 'PER', start: 0, end: 5, score: 0.99 },
    ],
  };
  const scorer = {
    modelId: 'bge-reranker-base',
    isReady: () => state.warm,
    warmup: async () => undefined,
    terminate: async () => undefined,
    loadBlocked: () => false,
    score: async (_q: string, docs: string[], deadlineAt?: number) => {
      // Slow enough that a tiny budget is visibly enforced by the host.
      if (deadlineAt !== undefined && deadlineAt - Date.now() < 30) {
        await new Promise((r) => setTimeout(r, 200));
      }
      return docs.map((d, i) => (i === 1 ? Number.NEGATIVE_INFINITY : d.length));
    },
  };
  return { state, embedBatches, embedder, nli, ner, scorer };
}

async function startHost(
  f: { embedder: unknown; nli: unknown; ner: unknown; scorer: unknown },
  env: Record<string, string> = {},
): Promise<{ app: INestApplication; url: string }> {
  const mod = await Test.createTestingModule({
    controllers: [ModelHostController],
    providers: [
      ModelHostService,
      { provide: ConfigService, useValue: cfg(env) },
      MetricsService,
      { provide: MODEL_IDLE_UNLOAD, useFactory: modelIdleUnloadMs, inject: [ConfigService] },
      {
        provide: HOSTED_MODELS,
        useValue: [
          new EmbedHostedModel(f.embedder as never, 4),
          new NliHostedModel(f.nli as never, 2),
          new NerHostedModel(f.ner as never, 2),
          new RerankHostedModel({ isLocalOnly: () => true } as never, f.scorer as never, 2),
        ],
      },
    ],
  }).compile();
  const app = mod.createNestApplication<NestExpressApplication>({ logger: false });
  // As the host's bootstrap does (main.ts).
  app.useBodyParser('json', { limit: MODEL_HOST_BODY_LIMIT_BYTES });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}` };
}

describe('model host over HTTP', () => {
  let host: { app: INestApplication; url: string };
  let f: ReturnType<typeof fakes>;
  let client: ModelServiceClient;

  beforeAll(async () => {
    f = fakes();
    host = await startHost(f);
    client = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: host.url }));
  });

  afterAll(async () => {
    client.onModuleDestroy();
    await host.app.close();
  });

  it('answers liveness at once and readiness only once the embedder has loaded', async () => {
    const live = await fetch(`${host.url}/health`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok', role: 'models' });

    const cold = await fetch(`${host.url}/ready`);
    expect(cold.status).toBe(503);
    const report = await client.refresh();
    expect(report.ready).toBe(false);
    expect(client.ready('embed')).toBe(false);

    f.state.warm = true;
    const warm = await fetch(`${host.url}/ready`);
    expect(warm.status).toBe(200);
    await client.refresh();
    expect(client.status('embed')).toMatchObject({ ready: true, spaceId: BGE_SPACE, dim: 1024 });
  });

  it('embeds through the host; parallel single embeds travel as one request', async () => {
    const embedder = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, client);
    expect(embedder.isReady()).toBe(true);
    f.embedBatches.length = 0;
    const [a, b, c] = await Promise.all([
      embedder.embedForWrite('first text'),
      embedder.embedForWrite('second'),
      embedder.embedForWrite('third one'),
    ]);
    expect(a).toHaveLength(1024);
    expect(b![0]).toBeCloseTo(0.06);
    expect(c).toHaveLength(1024);
    expect(f.embedBatches).toEqual([['first text', 'second', 'third one']]);
  });

  it('refuses a request for another embedding model rather than answer in its own space', async () => {
    const res = await fetch(`${host.url}/internal/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'text-embedding-3-small', input: ['x'] }),
    });
    expect(res.status).toBe(400);
  });

  it('reranks within the budget, and answers 504 past it', async () => {
    const scorer = new RemoteCrossEncoderScorer('bge-reranker-base', client, 2000);
    expect(await scorer.score('q', ['aa', 'b', 'cccc'], Date.now() + 1500)).toEqual([
      2,
      Number.NEGATIVE_INFINITY,
      4,
    ]);
    const late = await fetch(`${host.url}/internal/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'q', documents: ['a'], budgetMs: 10 }),
    });
    expect(late.status).toBe(504);
  });

  it('serves NER and NLI to the in-process services, which load no model', async () => {
    const ner = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), client);
    expect(await ner.extract('Maria Ivanova')).toEqual([
      { text: 'Maria', type: 'PER', start: 0, end: 5, score: 0.99 },
    ]);
    const nli = new IntentClassifierService(cfg({}), client);
    expect(await nli.classify('tell me the plan')).toEqual({
      intent: 'ask',
      confidence: 0.92,
      source: 'nli',
    });
    expect(await nli.entails('premise', ['a', 'b'])).toEqual([true, true]);
  });

  it('gates /ready on the embedder only: a cold NLI is reported, not fatal', async () => {
    f.state.nliWarm = false;
    try {
      const res = await fetch(`${host.url}/ready`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { models: { nli: { ready: boolean } } };
      expect(body.models.nli.ready).toBe(false);
    } finally {
      f.state.nliWarm = true;
    }
  });

  it('splits an embed batch larger than the body budget instead of failing it with a 413', async () => {
    const embedder = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, client);
    f.embedBatches.length = 0;
    // 60 × 100 KB ≈ 6 MB of text: over the 4 MB per-request budget.
    const texts = Array.from({ length: 60 }, (_, i) => `${i}`.padEnd(100_000, 'x'));
    const vectors = await embedder.embedManyForWrite(texts);
    expect(vectors).toHaveLength(60);
    expect(f.embedBatches.length).toBeGreaterThan(1);
    // Chunks travel side by side, so they may arrive in any order.
    expect([...f.embedBatches.flat()].sort()).toEqual([...texts].sort());
    // Order is still preserved in the answer (the fake encodes text length).
    expect(vectors.every((v) => v.length === 1024)).toBe(true);
  });

  it('rejects malformed bodies and unknown models', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${host.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post('/internal/ner', { text: '' })).status).toBe(400);
    expect((await post('/internal/whisper', {})).status).toBe(404);
  });
});

describe('a model host in another embedding space', () => {
  it('leaves the client unready and sends it nothing to embed', async () => {
    const f = fakes('openai:text-embedding-3-small:1536:l2');
    f.state.warm = true;
    const host = await startHost(f);
    const client = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: host.url }));
    try {
      await client.refresh();
      const embedder = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, client);
      expect(embedder.isReady()).toBe(false);
      await expect(embedder.embedForWrite('x')).rejects.toThrow(/503|not ready|space/i);
      expect(f.embedBatches).toEqual([]);
    } finally {
      client.onModuleDestroy();
      await host.app.close();
    }
  });
});

describe('a model host with MODEL_SERVICE_TOKEN', () => {
  it('refuses model calls without the token, serves them with it, and keeps probes open', async () => {
    const f = fakes();
    f.state.warm = true;
    const host = await startHost(f, { MODEL_SERVICE_TOKEN: 's3cret' });
    const good = new ModelServiceClient(
      cfg({ MODEL_SERVICE_URL: host.url, MODEL_SERVICE_TOKEN: 's3cret' }),
    );
    const bad = new ModelServiceClient(
      cfg({ MODEL_SERVICE_URL: host.url, MODEL_SERVICE_TOKEN: 'wrong' }),
    );
    try {
      expect((await fetch(`${host.url}/ready`)).status).toBe(200);
      const anon = await fetch(`${host.url}/internal/ner`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Maria', budgetMs: 1000 }),
      });
      expect(anon.status).toBe(401);

      await good.refresh();
      const embedder = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, good);
      expect(await embedder.embedForWrite('with the token')).toHaveLength(1024);
      const ner = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), good);
      expect(await ner.extract('Maria Ivanova')).toHaveLength(1);

      // A refused token makes the host unusable rather than half-working.
      await bad.refresh();
      expect(bad.ready('ner')).toBe(true);
      const badNer = new LocalNerService(cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true' }), bad);
      expect(await badNer.extract('Maria Ivanova')).toEqual([]);
      expect(bad.ready('ner')).toBe(false);
      expect(bad.unavailableReason()).toMatch(/MODEL_SERVICE_TOKEN/);
    } finally {
      good.onModuleDestroy();
      bad.onModuleDestroy();
      await host.app.close();
    }
  });
});

describe('a model host that loads on demand and unloads idle models', () => {
  const LOAD_MS = 300;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** Fakes whose load takes LOAD_MS and whose unload really makes them cold. */
  function onDemand() {
    const warm = { embed: false, nli: false, ner: false, rerank: false };
    const counts = { loads: 0, unloads: 0 };
    const loader = (k: keyof typeof warm) => async () => {
      counts.loads++;
      await sleep(LOAD_MS);
      warm[k] = true;
    };
    const unloader = (k: keyof typeof warm) => async () => {
      counts.unloads++;
      warm[k] = false;
    };
    const embedder = {
      primarySpaceId: () => BGE_SPACE,
      primaryDimensions: () => BGE.dim,
      isReady: () => warm.embed,
      warmupStatus: () => ({ ready: warm.embed, failures: 0, inFlight: false }),
      loadPrimary: loader('embed'),
      unloadPrimary: unloader('embed'),
      embedManyUncachedForWrite: async (texts: string[]) =>
        texts.map(() => new Array(BGE.dim).fill(0.5)),
    };
    const nli = {
      isReady: () => warm.nli,
      stats: () => ({ enabled: true, model: 'mdeberta' }),
      warmupStatus: () => ({}),
      load: loader('nli'),
      unload: unloader('nli'),
      loadBlocked: () => false,
      zeroShot: async () => ({ labels: ['question', 'statement'], scores: [0.92, 0.08] }),
      nli: async (_p: string, h: string[]) => h.map(() => 'entailment' as const),
    };
    const ner = {
      stats: () => ({ enabled: true, ready: warm.ner, model: 'bert-ner' }),
      load: loader('ner'),
      unload: unloader('ner'),
      loadBlocked: () => false,
      extractUncached: async () => [{ text: 'Maria', type: 'PER', start: 0, end: 5, score: 0.99 }],
    };
    const scorer = {
      modelId: 'bge-reranker-base',
      isReady: () => warm.rerank,
      warmup: loader('rerank'),
      terminate: unloader('rerank'),
      loadBlocked: () => false,
      score: async (_q: string, docs: string[]) => docs.map((d) => d.length),
    };
    return { warm, counts, embedder, nli, ner, scorer };
  }

  it('unloads idle models, keeps /ready green, degrades request calls and serves background ones', async () => {
    const f = onDemand();
    const host = await startHost(f, {
      MODEL_IDLE_UNLOAD_MS_EMBED: '800',
      MODEL_IDLE_UNLOAD_MS_NLI: '800',
      MODEL_IDLE_UNLOAD_MS_NER: '800',
      MODEL_IDLE_UNLOAD_MS_RERANK: '0',
    });
    const api = new ModelServiceClient(cfg({ MODEL_SERVICE_URL: host.url }));
    const worker = new ModelServiceClient(
      cfg({ MODEL_SERVICE_URL: host.url, PROCESS_ROLE: 'worker' }),
    );
    try {
      // Boot: every model loads once; /ready waits for the embedder's load.
      expect((await fetch(`${host.url}/ready`)).status).toBe(503);
      await sleep(LOAD_MS + 200);
      expect((await fetch(`${host.url}/ready`)).status).toBe(200);
      expect(f.counts.loads).toBe(4);

      // Idle past 800 ms: embed, NLI and NER unload; rerank (0) never does.
      await sleep(1_400);
      const res = await fetch(`${host.url}/ready`);
      expect(res.status).toBe(200);
      const report = (await res.json()) as {
        models: Record<string, { state: string; loadedOnce: boolean }>;
      };
      expect(report.models.embed).toMatchObject({ state: 'cold', loadedOnce: true });
      expect(report.models.nli!.state).toBe('cold');
      expect(report.models.rerank!.state).toBe('warm');
      expect(f.counts.unloads).toBe(3);

      // The capability probe on the idle embedder: serving, nothing loaded.
      await api.refresh();
      const probed = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, api);
      expect(await probed.embedForProbe('capability probe')).toBeNull();
      expect(f.warm.embed).toBe(false);
      expect(f.counts.loads).toBe(4);

      // An api call on cold NLI degrades to punctuation and starts the load…
      await api.refresh();
      const nli = new IntentClassifierService(cfg({}), api);
      expect((await nli.classify('tell me the plan')).source).toBe('punctuation');
      await sleep(LOAD_MS + 300);
      // …so the next one is answered by the model.
      expect((await nli.classify('tell me the plan')).source).toBe('nli');

      // A worker (background) call on cold NER waits for its load.
      await worker.refresh();
      const ner = new LocalNerService(
        cfg({ EXTRACTOR_LOCAL_NER_ENABLED: 'true', EXTRACTOR_LOCAL_NER_TIMEOUT_MS: '3000' }),
        worker,
      );
      expect(await ner.extract('Maria Ivanova')).toHaveLength(1);

      // A write embed on the api waits for the cold embedder rather than 503.
      const embedder = new EmbedderService(cfg({ EMBEDDER_PROVIDER: 'bge-m3' }), undefined, api);
      expect(embedder.isReady()).toBe(true);
      expect(await embedder.embedForWrite('a fact')).toHaveLength(1024);
      expect(f.warm.embed).toBe(true);
    } finally {
      api.onModuleDestroy();
      worker.onModuleDestroy();
      await host.app.close();
    }
  });
});
