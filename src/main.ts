// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2025 INITE — see LICENSE in the repository root.

// OTel bootstrap MUST run before any code that imports `http`,
// `express`, or other auto-instrumented modules. The instrumentations
// patch via require-hooks; late init silently misses every prior
// require. No-op when OTEL_ENABLED!=1.
import { initTracing } from './common/tracing';
// Record ids keep their public string form across driver versions.
import './db/record-id-format';
initTracing();

import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ModelHostModule } from './model-host.module';
import { MODEL_HOST_BODY_LIMIT_BYTES } from './ai/model-service/model-service.protocol';
import { validateEnv } from './common/env-validation';
import { applyProcessRole, normalizeProcessRole } from './common/process-role';
import { applyStoredSettings, loadStoredSettings } from './common/platform-settings';
import { requestLogger } from './common/request-logger';
import { debugTraceMiddleware } from './common/debug-trace';
import { correlationIdMiddleware } from './common/correlation-id.middleware';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { applyProxyTrust } from './common/proxy-trust';
import { appLogger } from './common/app-logger';
import { httpMetrics, httpMetricsMiddleware } from './metrics/http-metrics';
import { MetricsService } from './metrics/metrics.service';

async function bootstrap() {
  // One logger for the process (app-logger.ts): JSON with a level field
  // where the request logger writes JSON, and no debug chatter in
  // production. Installed before the first line is written so env
  // validation and the role log come out in the same format as the rest.
  const logger = appLogger();
  Logger.overrideLogger(logger);

  // The operator's own configuration (migration 0161), applied over the
  // environment BEFORE anything reads it — including validateEnv below
  // and every constructor that captures a flag at module init. The
  // deploy's environment is the floor; a store that cannot be read
  // leaves it standing.
  const settingsLog = new Logger('PlatformSettings');
  const stored = await loadStoredSettings(process.env);
  if (stored.warning) {
    settingsLog.warn(`store unreadable, the deploy's environment stands: ${stored.warning}`);
  }
  for (const line of applyStoredSettings(process.env, stored.rows, (w) => settingsLog.warn(w))) {
    settingsLog.log(line);
  }

  // Fail fast on missing/invalid env before NestJS or Surreal even start.
  validateEnv();

  // PROCESS_ROLE=api|worker|all → per-role flag defaults. MUST run before
  // NestFactory.create: WORKER_LOOP_ENABLED / JOB_WORKER_POOL_SIZE /
  // CHAT_ROUTE_NLI_ENABLED are captured from the environment during module
  // init. Explicitly-set flags always win; the role fills in unset ones.
  const roleLog = new Logger('ProcessRole');
  for (const line of applyProcessRole(process.env)) roleLog.log(line);

  // Process-level crash safety. This is a long-lived worker pod with many
  // un-awaited background promises (worker poll loop, cron ticks, lease
  // renew intervals).
  //   - unhandledRejection: log and keep serving. A stray rejected promise
  //     in a background loop is usually benign and must not take the pod
  //     down (modern Node would otherwise crash on it).
  //   - uncaughtException: use the MONITOR variant — log the structured
  //     trace but DON'T swallow it, so Node still applies its default
  //     crash. After an uncaught throw the process state is undefined
  //     (a half-mutated invariant); a clean restart (restart:unless-stopped)
  //     is safer than continuing on corrupt state.
  const procLog = new Logger('Process');
  process.on('unhandledRejection', (reason) => {
    const e = reason as Error;
    procLog.error(`unhandledRejection: ${e?.message ?? reason}`, e?.stack);
  });
  process.on('uncaughtExceptionMonitor', (err) => {
    procLog.error(`uncaughtException: ${err?.message ?? err}`, err?.stack);
  });

  if (normalizeProcessRole(process.env.PROCESS_ROLE) === 'models') {
    await bootstrapModelHost(logger);
    return;
  }

  // rawBody: the source plane's inbound webhooks verify a vendor's
  // signature over the bytes it sent (HubSpot v3 signs method + URL +
  // body + timestamp); the parsers below keep them on `req.rawBody` for
  // the request's lifetime, bounded by the same body cap.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger,
  });

  // Rate limits on unauthenticated callers key on the client IP, and
  // behind a reverse proxy every request arrives from the proxy's
  // address — so without this, every anonymous caller in the world
  // shares one bucket. That is the mechanism behind the 2026-09-10
  // outage, where the health probe and the internet were counted
  // together until the edge pulled the only replica out of rotation.
  //
  // Off by default: trusting X-Forwarded-For wrongly turns a
  // client-settable header into the rate-limit key, which is worse than
  // the shared bucket. TRUST_PROXY is the operator saying how many
  // proxies are actually in front of this deployment.
  new Logger('Http').log(applyProxyTrust(app));
  // The ONLY signal handling in the process: Nest runs its shutdown
  // lifecycle once per signal and re-raises the signal when it is done.
  // GracefulShutdownService (root module) owns the readiness flip, the
  // drain, the hard-stop deadline and the OTel flush inside that
  // lifecycle — a second SIGTERM listener here ran app.close()
  // concurrently with Nest's own run of the same hooks.
  app.enableShutdownHooks();
  const configService = app.get(ConfigService);
  const bootLog = new Logger('Bootstrap');

  // Bound the JSON body. Express defaults to 100kb, but the app installs its
  // own parser; set an explicit cap so a hostile client can't post a huge
  // payload that pins memory before any handler runs. Ingest text fits well
  // under 1mb; override via MAX_BODY_SIZE for unusual workloads.
  const maxBody = configService.get<string>('MAX_BODY_SIZE', '1mb');
  app.useBodyParser('json', { limit: maxBody });
  app.useBodyParser('urlencoded', { limit: maxBody, extended: true });

  // The only HTML this service serves is the server-rendered pack registry
  // catalogue (src/registry/registry-ui.ts) — one inline <style> block, no
  // inline scripts; everything else is JSON. Enforce a CSP that allows that
  // one page's inline styles, pins scripts/objects to same-origin/none, and
  // forbids framing. (Leaving CSP off entirely is what CodeQL flagged.)
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
    }),
  );

  // correlationIdMiddleware runs FIRST so the ALS store is set before
  // any other middleware (request-logger, debug-trace) reads it. The
  // emitted x-request-id header lets the caller quote the id when
  // filing a bug.
  app.use(correlationIdMiddleware());
  app.use(debugTraceMiddleware());
  app.use(requestLogger());
  // Request RED metrics (docs/slo.md), on the service's own registry.
  app.use(httpMetricsMiddleware(httpMetrics(app.get(MetricsService).registry)));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Catch-all filter: attaches the correlation id to every error
  // response and prevents non-HttpException internals from leaking.
  app.useGlobalFilters(new AllExceptionsFilter());

  app.enableCors({
    origin: false,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  const port = configService.get<number>('PORT', 3000);
  await app.listen(port);

  bootLog.log(`INITE Brain Service running on port ${port}`);
  bootLog.log(`SurrealDB: ${configService.get<string>('SURREALDB_URL')}`);
}

/**
 * PROCESS_ROLE=models: the model host (src/model-host.module.ts) — the
 * local ONNX models and their internal routes, nothing else. No helmet,
 * CORS or throttler: it has no edge route, and its content routes take
 * MODEL_SERVICE_TOKEN (model-host-auth.guard.ts). The body limit is the
 * protocol's, which the callers size their batches under.
 */
async function bootstrapModelHost(logger: ReturnType<typeof appLogger>): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(ModelHostModule, { logger });
  // Terminates every model's worker_thread on SIGTERM (each service's
  // shutdown hook), inside compose's stop_grace_period.
  app.enableShutdownHooks();
  const configService = app.get(ConfigService);
  // An explicit limit the callers size their batches under
  // (model-service.protocol.ts), not the public API's MAX_BODY_SIZE.
  app.useBodyParser('json', { limit: MODEL_HOST_BODY_LIMIT_BYTES });
  app.useGlobalFilters(new AllExceptionsFilter());
  const port = configService.get<number>('PORT', 3000);
  await app.listen(port);
  new Logger('Bootstrap').log(`INITE Brain model host running on port ${port}`);
}

bootstrap().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
