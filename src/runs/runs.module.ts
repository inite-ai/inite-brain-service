import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { IngestCoreModule } from '../ingest/ingest-core.module';
import { RunContextInterceptor } from './run-context.interceptor';
import { RunJobs } from './run-jobs';
import { RunPromotionService } from './run-promotion.service';
import { RunRetentionService } from './run-retention.service';
import { RunStoreService } from './run-store.service';
import { RunsController } from './runs.controller';

/**
 * Per-run memory for orchestrated subagents (#1043, release N+1): the
 * agent_run table, promotion, the run_retention job, the REST routes and
 * the interceptor that puts a connection's run on the request context.
 * SurrealService, ApiKeyService and the job services come from global
 * modules; IngestCoreModule gives the fact resolver promotion settles
 * through.
 */
@Module({
  imports: [IngestCoreModule],
  controllers: [RunsController],
  providers: [
    RunStoreService,
    RunPromotionService,
    RunRetentionService,
    RunJobs,
    { provide: APP_INTERCEPTOR, useClass: RunContextInterceptor },
  ],
  exports: [RunStoreService, RunPromotionService],
})
export class RunsModule {}
