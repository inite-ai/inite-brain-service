import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { PackToolsReaderService } from './pack-tools-reader.service';
import { PackToolProxyService } from './pack-tool-proxy.service';
import { SearchModule } from '../search/search.module';
import { EntitiesModule } from '../entities/entities.module';
import { IngestModule } from '../ingest/ingest.module';
import { FactsModule } from '../facts/facts.module';
import { MultiHopModule } from '../multi-hop/multi-hop.module';
import { SynthesizeModule } from '../synthesize/synthesize.module';
import { DiffModule } from '../diff/diff.module';
import { SummarizeEntityModule } from '../summarize-entity/summarize-entity.module';
import { ProceduralModule } from '../procedural/procedural.module';
import { CommunityModule } from '../communities/community.module';
import { CodeMemoryModule } from '../code-memory/code-memory.module';
import { SourcesModule } from '../sources/sources.module';
import { DocumentsModule } from '../documents/documents.module';
import { FeedbackModule } from '../feedback/feedback.module';
import { OutcomesModule } from '../outcomes/outcomes.module';
import { StatsModule } from '../stats/stats.module';
import { WorkspaceStatusService } from './workspace-status.service';
import { ApiKeyGuard } from '../auth/api-key.guard';
import { McpOptionalAuthGuard } from './mcp-optional-auth.guard';
import { DreamsModule } from '../dreams/dreams.module';
import { BeliefsModule } from '../beliefs/beliefs.module';
import { ScenesModule } from '../scenes/scenes.module';
import { MCP_TOOL_DEPS } from './tool-deps';
import { RunsModule } from '../runs/runs.module';
import { StrategyModule } from '../strategy/strategy.module';

@Module({
  imports: [
    SearchModule,
    EntitiesModule,
    IngestModule,
    FactsModule,
    MultiHopModule,
    SynthesizeModule,
    DiffModule,
    SummarizeEntityModule,
    ProceduralModule,
    CommunityModule,
    CodeMemoryModule,
    SourcesModule,
    DocumentsModule,
    DreamsModule,
    FeedbackModule,
    OutcomesModule,
    StatsModule,
    BeliefsModule,
    ScenesModule,
    RunsModule,
    StrategyModule,
  ],
  controllers: [McpController],
  providers: [
    McpService,
    // McpService's per-family dependency bundles (#1002).
    ...MCP_TOOL_DEPS,
    PackToolsReaderService,
    PackToolProxyService,
    WorkspaceStatusService,
    // The optional-auth guard wraps ApiKeyGuard, so both are providers
    // here; the wrapper grants nothing on its own — see its header.
    ApiKeyGuard,
    McpOptionalAuthGuard,
  ],
  // Exported for DomainPackInstallService's cache invalidation hook
  // (AdminModule imports McpModule).
  exports: [PackToolsReaderService],
})
export class McpModule {}
