import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_GUARD } from '@nestjs/core';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { CommonModule } from './common/common.module';
import { HealthController } from './health/health.controller';
import { GracefulShutdownService } from './health/graceful-shutdown.service';
import { HealthModule } from './health/health.module';
import { TenantThrottlerGuard } from './common/tenant-throttler.guard';
import { SurrealThrottlerStorage } from './common/surreal-throttler.storage';
import { SurrealModule } from './db/surreal.module';
import { LiveModule } from './live/live.module';
import { AuthModule } from './auth/auth.module';
import { PolicyModule } from './policy/policy.module';
import { AiModule } from './ai/ai.module';
import { IngestModule } from './ingest/ingest.module';
import { SearchModule } from './search/search.module';
import { SynthesizeModule } from './synthesize/synthesize.module';
import { EpisodesModule } from './episodes/episodes.module';
import { MultiHopModule } from './multi-hop/multi-hop.module';
import { AgentQaModule } from './agent-qa/agent-qa.module';
import { FactsModule } from './facts/facts.module';
import { BeliefsModule } from './beliefs/beliefs.module';
import { ScenesModule } from './scenes/scenes.module';
import { EntitiesModule } from './entities/entities.module';
import { TenantsModule } from './tenants/tenants.module';
import { ArtifactsModule } from './artifacts/artifacts.module';
import { McpModule } from './mcp/mcp.module';
import { RunsModule } from './runs/runs.module';
import { CompactionModule } from './compaction/compaction.module';
import { DreamsModule } from './dreams/dreams.module';
import { MetricsModule } from './metrics/metrics.module';
import { DecisionsModule } from './ai/decisions/decisions.module';
import { AdminModule } from './admin/admin.module';
import { AuditModule } from './audit/audit.module';
import { JobsModule } from './jobs/jobs.module';
import { CommunityModule } from './communities/community.module';
import { StatsModule } from './stats/stats.module';
import { RegistryModule } from './registry/registry.module';
import { SourcesModule } from './sources/sources.module';
import { MemoryFileModule } from './memory-files/memory-file.module';
import { DocumentsModule } from './documents/documents.module';
import { SourcePlaneModule } from './source-plane/source-plane.module';
import { FeedbackModule } from './feedback/feedback.module';
import { KeysModule } from './keys/keys.module';
import { UsersModule } from './users/users.module';
import { AffectModule } from './affect/affect.module';
import { StrategyModule } from './strategy/strategy.module';
import { MriModule } from './mri/mri.module';
import { DataMigrationRunnerModule } from './jobs/data-migration-runner.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),

    // Two named throttlers:
    //   default   — every route. Generous cap for cheap reads / writes.
    //   expensive — opt-in via @Throttle({ expensive: { … } }) on routes
    //               that fan out to OpenAI (synthesize, multi-hop, ingest-
    //               mention, demo-chat, dreams). Tight cap so a single
    //               compromised tenant can't drain the shared OpenAI
    //               token budget.
    // Both buckets key by Bearer token (see TenantThrottlerGuard), so the
    // expensive limit is per-credential, not per-IP — NAT'd tenants don't
    // shadow each other. Buckets live in SurrealDB (SurrealThrottlerStorage),
    // not process memory, so N replicas share one count per credential.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, SurrealThrottlerStorage],
      useFactory: (config: ConfigService, storage: SurrealThrottlerStorage) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: parseInt(config.get<string>('THROTTLE_TTL_MS', '60000'), 10),
            limit: parseInt(config.get<string>('THROTTLE_LIMIT', '120'), 10),
          },
          {
            name: 'expensive',
            ttl: parseInt(config.get<string>('THROTTLE_EXPENSIVE_TTL_MS', '60000'), 10),
            limit: parseInt(config.get<string>('THROTTLE_EXPENSIVE_LIMIT', '10'), 10),
          },
        ],
      }),
    }),

    // Registered once at the root. `@Cron`/`@Interval` providers in any
    // feature module are picked up by the global SchedulerOrchestrator —
    // feature modules must NOT call forRoot() again (duplicate registration).
    ScheduleModule.forRoot(),

    CommonModule,
    SurrealModule,
    LiveModule,
    AuthModule,
    PolicyModule,
    AiModule,
    IngestModule,
    SearchModule,
    SynthesizeModule,
    MultiHopModule,
    AgentQaModule,
    FactsModule,
    BeliefsModule,
    ScenesModule,
    EntitiesModule,
    TenantsModule,
    ArtifactsModule,
    FeedbackModule,
    KeysModule,
    McpModule,
    // Before IdempotencyModule: a connection's run is on the request
    // context before anything below pins the request's user (#1043).
    RunsModule,
    CompactionModule,
    DreamsModule,
    MetricsModule,
    HealthModule,
    IdempotencyModule,
    DecisionsModule,
    AdminModule,
    AuditModule,
    JobsModule,
    CommunityModule,
    StatsModule,
    RegistryModule,
    SourcesModule,
    MemoryFileModule,
    DocumentsModule,
    SourcePlaneModule,
    EpisodesModule,
    UsersModule,
    AffectModule,
    StrategyModule,
    MriModule,
    DataMigrationRunnerModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: TenantThrottlerGuard,
    },
    // On the root module on purpose: Nest calls each shutdown phase
    // root-module-first, so the readiness flip and drain precede every
    // feature module's own hook.
    GracefulShutdownService,
  ],
})
export class AppModule {}
