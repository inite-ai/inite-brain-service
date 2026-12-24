import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { createHash, randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { EmbedderService } from '../src/ai/embedder.service';
import { ExtractorService } from '../src/ai/extractor.service';
import { LocalCrossEncoderProvider } from '../src/ai/cross-encoder/local-cross-encoder.provider';
import { correlationIdMiddleware } from '../src/common/correlation-id.middleware';
import { debugTraceMiddleware } from '../src/common/debug-trace';
import { TenantRegistryService } from '../src/auth/tenant-registry.service';
import { ExtractionBatchService } from '../src/documents/extraction-batch.service';
import { MetricsService } from '../src/metrics/metrics.service';
import { httpMetrics, httpMetricsMiddleware } from '../src/metrics/http-metrics';
import {
  InlineExtractionBatch,
  StubEmbedder,
  StubExtractor,
  StubLocalCrossEncoder,
} from './test-doubles';

export interface AppFixture {
  app: INestApplication;
  http: ReturnType<typeof request>;
  apiKey: string;
  /** Plaintext keys for opts.extraKeys, in order. */
  extraApiKeys: string[];
  companyId: string;
  extractor: StubExtractor;
  close: () => Promise<void>;
}

export async function createApp(
  opts: {
    companyId?: string;
    scopes?: string[];
    /**
     * When true, configure the scoped pool (SURREALDB_SCOPED_USER/PASS).
     * Migration 0005 defines `brain_caller` user with a known default
     * password — fixture wires those env vars so the pool boots in
     * scoped mode. Caller-facing endpoints then route through scoped
     * connections and DB-level PERMISSIONS apply.
     */
    enableScopedPool?: boolean;
    /**
     * Read captured documents on the queue, as production does. Off by
     * default: a spec asserts on what a write committed, so the fixture
     * swaps in InlineExtractionBatch and every write extracts before it
     * answers (test/extraction-background.e2e-spec.ts opts in).
     */
    backgroundExtraction?: boolean;
    /**
     * Additional static keys for the SAME tenant — the ABAC suites need a
     * privileged admin key plus a policy-restricted caller key in one
     * boot (BRAIN_API_KEYS is parsed once at module init). `policies`
     * maps to the entry's ABAC attachment field.
     */
    extraKeys?: Array<{
      scopes: string[];
      policies?: string[];
      packIds?: string[];
      /**
       * End-user identity for a USER-BOUND token (ApiKeyRecord.userId).
       * The guard stamps it into ALS as authUserId, so pinUserScope()
       * fences this key to one user's slice — the seam the per-user
       * scope + retract-ownership suites need to exercise.
       */
      userId?: string;
      /**
       * A key for ANOTHER tenant (default: the fixture's own). The
       * tenancy suites need a second tenant's credential in the same boot
       * to prove one tenant's key never reaches the other's database.
       */
      companyId?: string;
    }>;
  } = {},
): Promise<AppFixture> {
  const companyId = opts.companyId ?? `co_test_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const apiKey = `key_${randomUUID()}`;
  const keyHash = 'sha256:' + createHash('sha256').update(apiKey).digest('hex');
  const extraApiKeys = (opts.extraKeys ?? []).map(() => `key_${randomUUID()}`);
  process.env.BRAIN_API_KEYS = JSON.stringify([
    {
      keyHash,
      companyId,
      scopes: opts.scopes ?? ['brain:read', 'brain:write', 'brain:admin', 'brain:read_pii'],
    },
    ...(opts.extraKeys ?? []).map((k, i) => ({
      keyHash: 'sha256:' + createHash('sha256').update(extraApiKeys[i]!).digest('hex'),
      companyId: k.companyId ?? companyId,
      scopes: k.scopes,
      ...(k.policies ? { policies: k.policies } : {}),
      ...(k.packIds ? { packIds: k.packIds } : {}),
      ...(k.userId ? { userId: k.userId } : {}),
    })),
  ]);
  // Bypass real OpenAI calls.
  // The fixture's own tenant is this deployment's operator, as a
  // single-tenant install's is: the platform-wide admin routes need it
  // (auth/platform-operator.ts). Extra keys for other tenants are not.
  process.env.BRAIN_OPERATOR_TENANTS = companyId;
  process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'sk-test-stub';
  // Disable throttling in e2e — the test suites fire FANOUT bursts of
  // ingest/search per spec to exercise concurrency invariants, and the
  // prod-default 120/60s + expensive 10/60s caps trip them at 429.
  // The throttler itself is covered by `test/throttler.unit-spec.ts`.
  process.env.THROTTLE_LIMIT = '1000000';
  process.env.THROTTLE_EXPENSIVE_LIMIT = '1000000';
  // The env limits above only reach the named-bucket defaults; per-route
  // @Throttle decorators hardcode their own (e.g. search/synthesize at
  // 10/min). Hard-disable throttling in e2e so a suite firing >10
  // expensive calls doesn't 429. See TenantThrottlerGuard.shouldSkip.
  process.env.THROTTLE_DISABLED = '1';
  // No ONNX model loads in the e2e process — the same policy the
  // EmbedderService / ExtractorService stubs below already apply, now
  // extended to the two models AppModule boots on its own. This is the
  // NLI one: IntentClassifierService.onModuleInit fire-and-forgets a
  // warmup that spawns a worker_thread and pulls ~340MB of weights
  // (Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7) on EVERY
  // createApp(). No e2e spec asserts on NLI intent (the wire contract is
  // covered by test/contracts-admin-health-components.unit-spec.ts, the
  // classifier by test/chat-router-intent.unit-spec.ts), and the model
  // never finished warming inside a spec anyway, so classify() already
  // served the punctuation fallback — this only makes that deterministic
  // and stops the load/teardown churn. See test/jest-e2e.json.
  process.env.CHAT_ROUTE_NLI_ENABLED = 'false';
  // The capability probe is on by default in production; a spec that wants
  // its timer (test/capability-probe.e2e-spec.ts) arms it explicitly.
  process.env.CAPABILITY_PROBE_ENABLED = '0';
  // A registry spec sees only the packs it publishes itself.
  process.env.REGISTRY_SEED_FIRST_PARTY = '0';
  if (opts.enableScopedPool) {
    process.env.SURREALDB_SCOPED_USER = 'brain_caller';
    process.env.SURREALDB_SCOPED_PASS = 'brain-caller-password-must-be-overridden-via-env';
  } else {
    delete process.env.SURREALDB_SCOPED_USER;
    delete process.env.SURREALDB_SCOPED_PASS;
  }

  const stubExtractor = new StubExtractor();

  const builder = Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(EmbedderService)
    .useValue(new StubEmbedder())
    .overrideProvider(ExtractorService)
    .useValue(stubExtractor)
    // The other model AppModule boots (see CHAT_ROUTE_NLI_ENABLED above):
    // the ~279MB reranker. CrossEncoderService takes this provider
    // @Optional(), so the stub keeps isLocalOnly()/isEnabled() true and
    // the rerank stage is still entered — it just resolves to the
    // identity permutation instead of spawning an ONNX worker thread.
    .overrideProvider(LocalCrossEncoderProvider)
    .useValue(new StubLocalCrossEncoder());
  if (!opts.backgroundExtraction) {
    builder.overrideProvider(ExtractionBatchService).useValue(new InlineExtractionBatch());
  }
  const moduleRef = await builder.compile();

  // Mirror main.ts: the raw body is what a webhook signature is checked over.
  const app = moduleRef.createNestApplication({ rawBody: true });
  // Mirror main.ts: the correlation middleware also carries the
  // AsyncLocalStorage request context that ABAC row filtering reads
  // (getPolicyContext) — without it the row gate is silently inactive
  // and the abac e2e suites would pass vacuously.
  app.use(correlationIdMiddleware());
  // Mirror main.ts again: X-Brain-Debug opens the per-request trace
  // context. Without it no e2e could exercise a trace, which is how the
  // debug_trace write-through stayed broken on 3.x unobserved.
  app.use(debugTraceMiddleware());
  // Mirror main.ts: request RED metrics on the service's own registry.
  app.use(httpMetricsMiddleware(httpMetrics(app.get(MetricsService).registry)));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  // Provision the fixture tenant the way production does (register()), so it
  // is on the FAN-OUT roster. Background loops walk registry-active tenants
  // only — a static key alone is not membership — and the shared e2e
  // container's tenant_registry already holds every earlier suite's tenant,
  // so a sweep a spec invokes directly (before any request has touched the
  // tenant) would otherwise walk those and never this one.
  await app.get(TenantRegistryService).register(companyId);

  const http = request(app.getHttpServer());
  return {
    app,
    http,
    apiKey,
    extraApiKeys,
    companyId,
    extractor: stubExtractor,
    close: () => app.close(),
  };
}
