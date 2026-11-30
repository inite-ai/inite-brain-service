import { Module } from '@nestjs/common';
import { ScenesModule } from '../scenes/scenes.module';
import { BeliefsController } from './beliefs.controller';
import { BeliefsService } from './beliefs.service';
import { BeliefPromotionService } from './belief-promotion.service';
import { BeliefStatementWorkService } from './belief-statement-work.service';

/**
 * The belief plane: the read surface (controller + BeliefsService) and the
 * writers — scene → belief promotion and the harness statement work. The
 * writers lived in admin/ until #1002. Promotion reads the effective scene
 * world (SceneVersionService), so this module sits above ScenesModule.
 */
@Module({
  imports: [ScenesModule],
  controllers: [BeliefsController],
  providers: [BeliefsService, BeliefPromotionService, BeliefStatementWorkService],
  exports: [BeliefsService, BeliefPromotionService, BeliefStatementWorkService],
})
export class BeliefsModule {}
