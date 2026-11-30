/**
 * The model host's request path (ModelHostService) and its per-model
 * adapters (hosted-models.ts), with every model service faked — no ONNX,
 * no worker_thread. Pinned:
 *   - /ready gates on the embedder only (the lifecycle — cold, failed,
 *     idle unload — is pinned in model-host-lifecycle.unit-spec.ts);
 *   - admission is bounded (a full queue answers 503 at once) and every
 *     call has a deadline (504); a request whose deadline passed while it
 *     waited never reaches the model;
 *   - a request for another embedding model is refused (400), never
 *     answered in the host's space; "cannot answer now" is 503.
 */
import {
  BadRequestException,
  GatewayTimeoutException,
  NotFoundException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PriorityLimiter } from '../src/ai/model-service/priority-limiter';
import type { ConfigService } from '@nestjs/config';
import { ModelHostAuthGuard } from '../src/ai/model-service/model-host-auth.guard';
import { ModelHostService } from '../src/ai/model-service/model-host.service';
import { RequestRejected, type HostedModel } from '../src/ai/model-service/hosted-model';
import { EmbedHostedModel } from '../src/ai/model-service/embed-hosted-model';
import { NerHostedModel } from '../src/ai/model-service/ner-hosted-model';
import { NliHostedModel } from '../src/ai/model-service/nli-hosted-model';
import { RerankHostedModel } from '../src/ai/model-service/rerank-hosted-model';
import type { ModelKind, ModelStatus } from '../src/ai/model-service/model-service.protocol';
import {
  declaredSpace,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
} from '../src/ai/embedder/embedding-space';

const BGE_SPACE = embeddingSpaceIdFromProviderId(providerIdOf(declaredSpace('bge-m3')), 'l2')!;

function fake(
  kind: ModelKind,
  opts: {
    status?: Partial<ModelStatus>;
    serve?: (req: unknown) => Promise<unknown>;
    maxConcurrent?: number;
  } = {},
): HostedModel & { served: jest.Mock } {
  const served = jest.fn(opts.serve ?? (async () => ({ ok: true })));
  return {
    kind,
    maxConcurrent: opts.maxConcurrent ?? 1,
    status: () => ({ enabled: true, ready: true, model: kind, ...opts.status }),
    load: async () => undefined,
    unload: async () => undefined,
    loadBlocked: () => false,
    parse: (body: unknown) => {
      if (typeof body !== 'object' || body === null) throw new RequestRejected('bad');
      return body as { budgetMs?: number };
    },
    serve: served,
    served,
  };
}

const deferred = () => {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

describe('ModelHostService', () => {
  it('is ready iff the embedder can serve; other models only report', () => {
    const host = new ModelHostService([
      fake('embed'),
      fake('ner', { status: { enabled: false, ready: false } }),
    ]);
    const r = host.readiness();
    expect(r.ready).toBe(true);
    expect(r.role).toBe('models');
    // A kind with no adapter at all reports disabled.
    expect(r.models.rerank).toEqual({ enabled: false, ready: false, model: '' });
    // NLI / NER / rerank failing to load degrade; they do not fail the gate.
    const nliCold = new ModelHostService([
      fake('embed'),
      fake('nli', { status: { ready: false } }),
    ]);
    expect(nliCold.readiness().ready).toBe(true);
    expect(nliCold.readiness().models.nli.ready).toBe(false);
    const embedCold = new ModelHostService([fake('embed', { status: { ready: false } })]);
    expect(embedCold.readiness().ready).toBe(false);
    // No embeddings on this deploy (EMBEDDER_PROVIDER=openai): nothing to wait for.
    const noEmbed = new ModelHostService([fake('embed', { status: { enabled: false } })]);
    expect(noEmbed.readiness().ready).toBe(true);
  });

  it('retries a FAILED model from readiness reads, but never reloads a cold one that way', async () => {
    const failing = fake('ner', { status: { ready: false } });
    const load = jest.spyOn(failing, 'load');
    const host = new ModelHostService([failing]);
    // Boot: the load ends not warm → failed.
    host.onApplicationBootstrap();
    await new Promise((r) => setImmediate(r));
    expect(load).toHaveBeenCalledTimes(1);
    expect(host.readiness().models.ner.state).toBe('failed');
    // Retries are spaced (30 s); a burst of readiness reads is one retry at most.
    host.readiness();
    host.readiness();
    expect(load.mock.calls.length).toBeLessThanOrEqual(2);
    host.onModuleDestroy();

    const idle = fake('nli', { status: { ready: false } });
    const idleLoad = jest.spyOn(idle, 'load');
    const quiet = new ModelHostService([idle]);
    expect(quiet.readiness().models.nli.state).toBe('cold');
    quiet.readiness();
    expect(idleLoad).not.toHaveBeenCalled();
  });

  it('publishes brain_model_host_ready per enabled model', () => {
    const metrics = {
      modelHostReady: { set: jest.fn(), remove: jest.fn() },
      modelHost: { state: { set: jest.fn(), remove: jest.fn() } },
    };
    const host = new ModelHostService(
      [
        fake('embed'),
        fake('ner', { status: { ready: false } }),
        fake('nli', { status: { enabled: false } }),
      ],
      metrics as never,
    );
    host.readiness();
    expect(metrics.modelHostReady.set).toHaveBeenCalledWith({ model: 'embed' }, 1);
    // Cold is usable (a call loads it): 1. Only failed / unreachable is 0.
    expect(metrics.modelHostReady.set).toHaveBeenCalledWith({ model: 'ner' }, 1);
    expect(metrics.modelHostReady.remove).toHaveBeenCalledWith({ model: 'nli' });
    expect(metrics.modelHost.state.set).toHaveBeenCalledWith({ model: 'embed', state: 'warm' }, 1);
    expect(metrics.modelHost.state.set).toHaveBeenCalledWith({ model: 'ner', state: 'cold' }, 1);
    expect(metrics.modelHost.state.set).toHaveBeenCalledWith({ model: 'ner', state: 'warm' }, 0);
  });

  it('maps unknown kinds, bad bodies, disabled models and "not now" onto 404/400/503', async () => {
    const host = new ModelHostService([
      fake('ner', { serve: async () => null }),
      fake('nli', { status: { enabled: false } }),
    ]);
    await expect(host.serve('whisper', {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(host.serve('embed', {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(host.serve('ner', null)).rejects.toBeInstanceOf(BadRequestException);
    await expect(host.serve('nli', {})).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(host.serve('ner', {})).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('bounds the wait queue per priority: past it, 429 at once', async () => {
    const gate = deferred();
    const m = fake('rerank', { serve: () => gate.promise, maxConcurrent: 1 });
    const host = new ModelHostService([m]);
    const running = host.serve('rerank', { budgetMs: 5_000 });
    const waiting = Array.from({ length: 64 }, () => host.serve('rerank', { budgetMs: 5_000 }));
    const full = (await host
      .serve('rerank', { budgetMs: 5_000 })
      .catch((e: unknown) => e)) as HttpException;
    expect(full).toBeInstanceOf(HttpException);
    expect(full.getStatus()).toBe(429);
    expect(host.readiness().models.rerank.queued).toBe(64);
    gate.resolve({ scores: [] });
    await Promise.all([running, ...waiting]);
  });

  it('enforces the deadline, and never runs a request that expired while it waited', async () => {
    const gate = deferred();
    const m = fake('nli', { serve: () => gate.promise, maxConcurrent: 1 });
    const host = new ModelHostService([m]);
    const first = host.serve('nli', { budgetMs: 40 });
    const second = host.serve('nli', { budgetMs: 20 });
    await expect(first).rejects.toBeInstanceOf(GatewayTimeoutException);
    await expect(second).rejects.toBeInstanceOf(GatewayTimeoutException);
    gate.resolve({});
    await new Promise((r) => setTimeout(r, 10));
    expect(m.served).toHaveBeenCalledTimes(1);
  });

  it('keeps an unexpected failure’s message out of the answer', async () => {
    const host = new ModelHostService([
      fake('ner', {
        serve: async () => {
          throw new Error('secret text in the message');
        },
      }),
    ]);
    const err = (await host.serve('ner', {}).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('ner failed');
  });
});

describe('hosted-model adapters', () => {
  function embedder(over: { ready?: boolean; space?: string } = {}) {
    return {
      primarySpaceId: () => over.space ?? BGE_SPACE,
      primaryDimensions: () => 1024,
      isReady: () => over.ready ?? true,
      warmupStatus: () => ({ ready: over.ready ?? true, failures: 0, inFlight: false }),
      embedManyUncachedForWrite: jest.fn(async (t: string[]) => t.map(() => [0.1, 0.2])),
    };
  }

  it('embed reports its space, serves only its own model, and is off for another provider', async () => {
    const e = embedder();
    const m = new EmbedHostedModel(e as never, 4);
    expect(m.status()).toMatchObject({ enabled: true, ready: true, spaceId: BGE_SPACE, dim: 1024 });
    const out = await m.serve(m.parse({ model: declaredSpace('bge-m3').model, input: ['a', 'b'] }));
    expect(out).toEqual({
      model: declaredSpace('bge-m3').model,
      spaceId: BGE_SPACE,
      data: [
        { index: 0, embedding: [0.1, 0.2] },
        { index: 1, embedding: [0.1, 0.2] },
      ],
    });
    await expect(m.serve({ model: 'text-embedding-3-small', input: ['a'] })).rejects.toBeInstanceOf(
      RequestRejected,
    );
    expect(() => m.parse({ model: 'x', input: [] })).toThrow(RequestRejected);
    const openai = new EmbedHostedModel(
      embedder({ space: 'openai:text-embedding-3-small:1536:l2' }) as never,
      4,
    );
    expect(openai.status().enabled).toBe(false);
    expect(await new EmbedHostedModel(embedder({ ready: false }) as never, 4).serve({})).toBeNull();
  });

  it('nli classifies and entails; all-undefined entailment is "not now"', async () => {
    const runtime = {
      isReady: () => true,
      stats: () => ({ enabled: true, model: 'mdeberta' }),
      warmupStatus: () => ({}),
      load: jest.fn(async () => undefined),
      unload: jest.fn(async () => undefined),
      loadBlocked: () => false,
      zeroShot: jest.fn(async () => ({ labels: ['question'], scores: [0.8] })),
      nli: jest.fn(async (_p: string, h: string[]) => h.map(() => 'neutral' as const)),
    };
    const m = new NliHostedModel(runtime, 2);
    const classify = m.parse({
      op: 'classify',
      text: 't',
      labels: ['question'],
      hypothesisTemplate: 'This is a {}.',
      budgetMs: 100,
    });
    expect(await m.serve(classify)).toEqual({ labels: ['question'], scores: [0.8] });
    const entail = m.parse({ op: 'entail', premise: 'p', hypotheses: ['a'], budgetMs: 100 });
    expect(await m.serve(entail)).toEqual({ labels: ['neutral'] });
    runtime.nli.mockResolvedValueOnce([undefined] as never);
    expect(await m.serve(entail)).toBeNull();
  });

  it('ner and rerank map their services’ "unavailable" onto null, -Infinity onto null', async () => {
    const ner = {
      stats: () => ({ enabled: true, ready: true, model: 'bert-ner' }),
      extractUncached: jest.fn(async () => null),
    };
    const nerModel = new NerHostedModel(ner as never, 2);
    expect(await nerModel.serve(nerModel.parse({ text: 'x', budgetMs: 10 }))).toBeNull();

    const scorer = {
      modelId: 'bge-reranker',
      isReady: () => true,
      score: jest.fn(async () => [1.5, Number.NEGATIVE_INFINITY]),
    };
    const rerank = new RerankHostedModel({ isLocalOnly: () => true } as never, scorer as never, 2);
    const req = rerank.parse({ query: 'q', documents: ['a', 'b'], budgetMs: 500 });
    expect(await rerank.serve(req)).toEqual({ scores: [1.5, null] });
    const deadline = (scorer.score.mock.calls[0] as unknown[])[2] as number;
    expect(deadline).toBeGreaterThan(Date.now());
    scorer.score.mockResolvedValueOnce([]);
    expect(await rerank.serve(req)).toBeNull();
    // Cohere configured: the host's local reranker is not this deploy's path.
    const cohere = new RerankHostedModel({ isLocalOnly: () => false } as never, scorer as never, 2);
    expect(cohere.status().enabled).toBe(false);
  });
});

describe('ModelHostAuthGuard', () => {
  const ctx = (authorization?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: authorization ? { authorization } : {} }),
      }),
    }) as never;
  const guard = (token?: string) =>
    new ModelHostAuthGuard({ get: () => token } as unknown as ConfigService);

  it('is open when MODEL_SERVICE_TOKEN is unset', () => {
    expect(guard().canActivate(ctx())).toBe(true);
  });

  it('requires the exact bearer token when it is set', () => {
    expect(guard('t0k').canActivate(ctx('Bearer t0k'))).toBe(true);
    expect(() => guard('t0k').canActivate(ctx())).toThrow(UnauthorizedException);
    expect(() => guard('t0k').canActivate(ctx('Bearer t0'))).toThrow(UnauthorizedException);
    expect(() => guard('t0k').canActivate(ctx('t0k'))).toThrow(UnauthorizedException);
  });
});

describe('PriorityLimiter', () => {
  const tick = () => new Promise((r) => setImmediate(r));

  it('serves a waiting request before waiting background work', async () => {
    const lim = new PriorityLimiter(1, 10);
    const order: string[] = [];
    const first = deferred();
    const running = lim.tryRun('background', () => first.promise)!;
    const bg = lim.tryRun('background', async () => void order.push('background'))!;
    const req = lim.tryRun('request', async () => void order.push('request'))!;
    first.resolve(undefined);
    await Promise.all([running, bg, req]);
    expect(order).toEqual(['request', 'background']);
  });

  it('caps background to its share of the slots, leaving room for requests', async () => {
    const lim = new PriorityLimiter(4, 10);
    const gates = Array.from({ length: 4 }, () => deferred());
    let started = 0;
    const bg = gates.map((g) =>
      lim.tryRun('background', () => {
        started++;
        return g.promise;
      })!,
    );
    await tick();
    expect(started).toBe(2); // 4 slots × 0.5
    let reqStarted = false;
    const req = lim.tryRun('request', async () => {
      reqStarted = true;
    })!;
    await req;
    expect(reqStarted).toBe(true);
    for (const g of gates) g.resolve(undefined);
    await Promise.all(bg);
    expect(started).toBe(4);
  });

  it('refuses past the per-priority queue bound, but a request still queues behind full background', async () => {
    const lim = new PriorityLimiter(1, 1);
    const gate = deferred();
    const running = lim.tryRun('background', () => gate.promise)!;
    const queued = lim.tryRun('background', async () => undefined)!;
    expect(lim.tryRun('background', async () => undefined)).toBeNull();
    const req = lim.tryRun('request', async () => undefined);
    expect(req).not.toBeNull();
    gate.resolve(undefined);
    await Promise.all([running, queued, req]);
  });
});
