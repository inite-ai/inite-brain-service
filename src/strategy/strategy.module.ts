import { Module } from '@nestjs/common';
import { StrategyMemoryService } from './strategy-memory.service';
import { StrategyDistillService } from './strategy-distill.service';
import { StrategyAdminController } from './strategy-admin.controller';
import { ExperienceStoreService } from './experience-store.service';
import { ClientStrategyStoreService } from './client-strategy-store.service';
import { ClientStrategyModelService } from './client-strategy-model.service';
import { ClientStrategyDistillService } from './client-strategy-distill.service';
import { ClientStrategyCronService } from './client-strategy-cron.service';
import { ExperienceService } from './experience.service';
import { ExperienceController } from './experience.controller';

/**
 * Strategy-memory lane (G4) + distill/lifecycle cron (G7 host), and the
 * client agents' experience memory (#1059): agent_experience, the
 * client_strategy store, its distill pass on the dreams cadence and the
 * /v1/experience routes. SurrealService / EmbedderService / ApiKeyService
 * arrive via the global modules; StrategyMemoryService is exported for the
 * synthesize-side evidence collector (@Optional dep), ExperienceService and
 * ClientStrategyDistillService for the MCP tools and the harness work.
 */
@Module({
  controllers: [StrategyAdminController, ExperienceController],
  providers: [
    StrategyMemoryService,
    StrategyDistillService,
    ExperienceStoreService,
    ClientStrategyStoreService,
    ClientStrategyModelService,
    ClientStrategyDistillService,
    ClientStrategyCronService,
    ExperienceService,
  ],
  exports: [StrategyMemoryService, ExperienceService, ClientStrategyDistillService],
})
export class StrategyModule {}
