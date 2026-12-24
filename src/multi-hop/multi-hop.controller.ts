import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { PolicyAction } from '../policy/action-registry';
import { MultiHopService } from './multi-hop.service';
import { MultiHopDto } from './dto/multi-hop.dto';
import { AuthenticatedRequest } from '../auth/api-key.types';
import { withOperatorModelOnly } from '../synthesize/operator-model';

@Controller('v1/search/multi-hop')
@UseGuards(ApiKeyGuard)
export class MultiHopController {
  constructor(private readonly multiHop: MultiHopService) {}

  @Post()
  @RequireScopes('brain:read')
  @PolicyAction('search_multi_hop')
  // Planner + up to maxHops sub-searches + optional synthesize → expensive.
  @Throttle({ expensive: { limit: 10, ttl: 60_000 } })
  async run(@Req() req: AuthenticatedRequest, @Body() body: MultiHopDto) {
    return this.multiHop.run({
      companyId: req.brainAuth.companyId,
      dto: withOperatorModelOnly(body, req.brainAuth.platformOperator === true),
      callerScopes: req.brainAuth.scopes,
    });
  }
}
