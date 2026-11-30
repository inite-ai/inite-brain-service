/**
 * The model host's load-on-demand / idle-unload lifecycle
 * (model-lifecycle.ts through ModelHostService), with fake models and fake
 * timers — no ONNX, no worker_thread, no download. Pinned:
 *   - a model idle for its MODEL_IDLE_UNLOAD_MS_<KIND> is unloaded; a call
 *     pushes the clock back; a busy model is never unloaded; 0 = never;
 *   - a call on a cold model starts the load: a request call degrades at
 *     once (503) unless it asked for a cold wait, a background call waits;
 *   - concurrent calls on a cold model share ONE load (no load storm);
 *   - a failed load latches `failed` until a load succeeds, and calls do
 *     not re-arm it faster than its retry gap;
 *   - /ready: the embedder must have loaded once; cold after that is ready.
 */
import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { HostedModel } from '../src/ai/model-service/hosted-model';
import { ModelHostService } from '../src/ai/model-service/model-host.service';
import { modelIdleUnloadMs } from '../src/ai/model-service/model-idle-unload';
import type { ModelKind } from '../src/ai/model-service/model-service.protocol';

interface FakeModel extends HostedModel {
  st: { warm: boolean; loadOk: boolean; blocked: boolean; loads: number; unloads: number };
  served: jest.Mock;
}

function model(kind: ModelKind, loadMs = 5_000): FakeModel {
  const st = { warm: false, loadOk: true, blocked: false, loads: 0, unloads: 0 };
  const served = jest.fn(async () => ({ ok: true }));
  return {
    kind,
    maxConcurrent: 2,
    st,
    served,
    status: () => ({ enabled: true, ready: st.warm, model: `${kind}-model` }),
    parse: (body: unknown) => body as { budgetMs?: number },
    serve: served,
    load: () => {
      st.loads++;
      return new Promise<void>((resolve) =>
        setTimeout(() => {
          st.warm = st.loadOk;
          resolve();
        }, loadMs),
      );
    },
    unload: async () => {
      st.unloads++;
      st.warm = false;
    },
    loadBlocked: () => st.blocked,
  };
}

const IDLE = { embed: 30 * 60_000, nli: 10 * 60_000, ner: 10 * 60_000, rerank: 10 * 60_000 };

function metricsFake() {
  const fn = () => ({ set: jest.fn(), remove: jest.fn(), inc: jest.fn(), observe: jest.fn() });
  return {
    modelHostReady: fn(),
    modelHost: { state: fn(), loads: fn(), unloads: fn(), coldStart: fn() },
  };
}

describe('model host lifecycle', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function bootWarm(models: FakeModel[], idle = IDLE, metrics = metricsFake()) {
    const host = new ModelHostService(models, metrics as never, idle);
    host.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    return { host, metrics };
  }

  it('unloads a model after its idle time, and a call pushes the clock back', async () => {
    const nli = model('nli');
    const { host, metrics } = await bootWarm([nli]);
    expect(host.readiness().models.nli).toMatchObject({ state: 'warm', loadedOnce: true });

    await jest.advanceTimersByTimeAsync(9 * 60_000);
    await host.serve('nli', { budgetMs: 1_000 });
    // 10 min after the boot load, but only 1 min after the call: still warm.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(nli.st.unloads).toBe(0);
    await jest.advanceTimersByTimeAsync(9 * 60_000 + 1);
    expect(nli.st.unloads).toBe(1);
    expect(host.readiness().models.nli.state).toBe('cold');
    expect(metrics.modelHost.unloads.inc).toHaveBeenCalledWith({ model: 'nli' });
    expect(metrics.modelHost.loads.inc).toHaveBeenCalledWith({ model: 'nli', result: 'warm' });
    expect(metrics.modelHost.coldStart.observe).toHaveBeenCalledWith({ model: 'nli' }, 5);
    // A readiness read does not load it back; only a call does.
    host.readiness();
    expect(nli.st.loads).toBe(1);
    host.onModuleDestroy();
  });

  it('never unloads with an idle time of 0, nor while a call runs', async () => {
    const ner = model('ner');
    const rerank = model('rerank');
    let release!: () => void;
    rerank.served.mockImplementationOnce(
      () => new Promise((r) => (release = () => r({ scores: [] }))),
    );
    const { host } = await bootWarm([ner, rerank], { ...IDLE, ner: 0, rerank: 60_000 });
    const running = host.serve('rerank', { budgetMs: 120_000 });
    await jest.advanceTimersByTimeAsync(90_000);
    expect(rerank.st.unloads).toBe(0);
    release();
    await running;
    await jest.advanceTimersByTimeAsync(60_001);
    expect(rerank.st.unloads).toBe(1);
    await jest.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(ner.st.unloads).toBe(0);
    host.onModuleDestroy();
  });

  it('a request call on a cold model degrades at once and starts the load', async () => {
    const rerank = model('rerank');
    const host = new ModelHostService([rerank], undefined, IDLE);
    await expect(host.serve('rerank', { budgetMs: 2_000 })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(rerank.served).not.toHaveBeenCalled();
    expect(rerank.st.loads).toBe(1);
    expect(host.readiness().models.rerank).toMatchObject({ state: 'cold', loading: true });
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(host.serve('rerank', { budgetMs: 2_000 })).resolves.toEqual({ ok: true });
    expect(rerank.st.loads).toBe(1);
    host.onModuleDestroy();
  });

  it('a background call waits for the load; a request waits only as long as it asked', async () => {
    const embed = model('embed', 5_000);
    const host = new ModelHostService([embed], undefined, IDLE);
    // The query lane asks ~2 s: not enough for a 5 s load → 503 at 2 s.
    const query = host.serve('embed', {}, { priority: 'request', coldWaitMs: 2_000 });
    const queryResult = query.catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(await queryResult).toBeInstanceOf(ServiceUnavailableException);
    // A background call joins the same load and is served when it lands.
    const bg = host.serve('embed', {}, { priority: 'background', coldWaitMs: 60_000 });
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(bg).resolves.toEqual({ ok: true });
    expect(embed.st.loads).toBe(1);
    host.onModuleDestroy();
  });

  it('concurrent calls on a cold model share one load', async () => {
    const ner = model('ner');
    const host = new ModelHostService([ner], undefined, IDLE);
    const calls = Array.from({ length: 20 }, () =>
      host.serve('ner', { budgetMs: 10_000 }, { priority: 'background' }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    await Promise.all(calls);
    expect(ner.st.loads).toBe(1);
    expect(ner.served).toHaveBeenCalledTimes(20);
    host.onModuleDestroy();
  });

  it('latches a failed load until a load succeeds, without a load per call', async () => {
    const nli = model('nli');
    nli.st.loadOk = false;
    const metrics = metricsFake();
    const host = new ModelHostService([nli], metrics as never, IDLE);
    host.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(host.readiness().models.nli.state).toBe('failed');
    expect(metrics.modelHost.loads.inc).toHaveBeenCalledWith({ model: 'nli', result: 'failed' });
    expect(metrics.modelHostReady.set).toHaveBeenCalledWith({ model: 'nli' }, 0);
    for (let i = 0; i < 5; i++) {
      await expect(
        host.serve('nli', { budgetMs: 1_000 }, { priority: 'background' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    }
    expect(nli.st.loads).toBe(1);
    // The 30 s retry gap: the next readiness read retries, and this one works.
    nli.st.loadOk = true;
    await jest.advanceTimersByTimeAsync(30_000);
    host.readiness();
    expect(nli.st.loads).toBe(2);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(host.readiness().models.nli.state).toBe('warm');
    host.onModuleDestroy();
  });

  it('/ready: the embedder must load once; idle-unloaded after that is still ready', async () => {
    const embed = model('embed');
    const host = new ModelHostService([embed], undefined, { ...IDLE, embed: 60_000 });
    host.onApplicationBootstrap();
    expect(host.readiness().ready).toBe(false); // loading, never loaded
    await jest.advanceTimersByTimeAsync(5_000);
    expect(host.readiness().ready).toBe(true);
    await jest.advanceTimersByTimeAsync(60_001);
    expect(embed.st.unloads).toBe(1);
    const r = host.readiness();
    expect(r.models.embed).toMatchObject({ state: 'cold', loadedOnce: true });
    expect(r.ready).toBe(true);
    host.onModuleDestroy();
  });

  it('a probe is not a use: it neither pushes the idle clock back nor loads a cold model', async () => {
    const embed = model('embed');
    const { host } = await bootWarm([embed], { ...IDLE, embed: 60_000 });
    // Probes every 20 s while warm: served, but the model still unloads on time.
    for (let t = 0; t < 2; t++) {
      await jest.advanceTimersByTimeAsync(25_000);
      await expect(host.serve('embed', {}, { probe: true })).resolves.toEqual({ ok: true });
    }
    // 60 s after the load (50 s of it probed): unloaded, as if never probed.
    await jest.advanceTimersByTimeAsync(10_001);
    expect(embed.st.unloads).toBe(1);
    // Cold after a load: the probe answers standby and loads nothing.
    await expect(host.serve('embed', {}, { probe: true })).resolves.toEqual({ standby: true });
    expect(embed.st.loads).toBe(1);
    // Never loaded, or failed: the probe fails (it must stay meaningful).
    const fresh = model('embed');
    fresh.st.loadOk = false;
    const bad = new ModelHostService([fresh], undefined, IDLE);
    await expect(bad.serve('embed', {}, { probe: true })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(fresh.st.loads).toBe(0);
    host.onModuleDestroy();
  });

  it('bounds the calls waiting on a load: past 64, 429 at once', async () => {
    const ner = model('ner');
    const host = new ModelHostService([ner], undefined, IDLE);
    const waiting = Array.from({ length: 64 }, () =>
      host.serve('ner', { budgetMs: 10_000 }, { priority: 'background' }),
    );
    const full = (await host
      .serve('ner', { budgetMs: 10_000 }, { priority: 'background' })
      .catch((e: unknown) => e)) as HttpException;
    expect(full).toBeInstanceOf(HttpException);
    expect(full.getStatus()).toBe(429);
    await jest.advanceTimersByTimeAsync(5_000);
    await Promise.all(waiting);
    expect(ner.st.loads).toBe(1);
    host.onModuleDestroy();
  });

  it('counts a load the model’s own latch refused as skipped, not failed', async () => {
    const nli = model('nli');
    nli.st.loadOk = false;
    nli.st.blocked = true;
    const metrics = metricsFake();
    const host = new ModelHostService([nli], metrics as never, IDLE);
    host.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(metrics.modelHost.loads.inc).toHaveBeenCalledWith({ model: 'nli', result: 'skipped' });
    expect(metrics.modelHost.loads.inc).not.toHaveBeenCalledWith({
      model: 'nli',
      result: 'failed',
    });
    host.onModuleDestroy();
  });

  it('a host whose embedder never loads stays unready', async () => {
    const embed = model('embed');
    embed.st.loadOk = false;
    const host = new ModelHostService([embed], undefined, IDLE);
    host.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(host.readiness()).toMatchObject({ ready: false });
    expect(host.readiness().models.embed.state).toBe('failed');
    host.onModuleDestroy();
  });
});

describe('MODEL_IDLE_UNLOAD_MS_<KIND>', () => {
  const cfg = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;

  it('defaults to 30 min for the embedder and 10 min for the rest; 0 means never', () => {
    expect(modelIdleUnloadMs(cfg({}))).toEqual(IDLE);
    expect(
      modelIdleUnloadMs(cfg({ MODEL_IDLE_UNLOAD_MS_NER: '0', MODEL_IDLE_UNLOAD_MS_EMBED: '5000' })),
    ).toMatchObject({ ner: 0, embed: 5_000 });
  });

  it('treats a value setTimeout cannot hold as never (no 1 ms overflow loop)', () => {
    expect(modelIdleUnloadMs(cfg({ MODEL_IDLE_UNLOAD_MS_EMBED: String(2 ** 31) })).embed).toBe(0);
    expect(modelIdleUnloadMs(cfg({ MODEL_IDLE_UNLOAD_MS_EMBED: String(2 ** 31 - 1) })).embed).toBe(
      2 ** 31 - 1,
    );
  });

  it('falls back to the default for a value that is not a non-negative integer', () => {
    expect(
      modelIdleUnloadMs(
        cfg({ MODEL_IDLE_UNLOAD_MS_NLI: 'soon', MODEL_IDLE_UNLOAD_MS_RERANK: '-1' }),
      ),
    ).toMatchObject({ nli: IDLE.nli, rerank: IDLE.rerank });
  });
});
