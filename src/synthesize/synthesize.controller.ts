import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { PolicyAction } from '../policy/action-registry';
import { SynthesizeService } from './synthesize.service';
import { SynthesizeDto } from './dto/synthesize.dto';
import { AuthenticatedRequest } from '../auth/api-key.types';
import { RunCapable } from '../runs/run-capable.decorator';
import { withOperatorModelOnly } from './operator-model';

@Controller('v1/synthesize')
@UseGuards(ApiKeyGuard)
export class SynthesizeController {
  constructor(private readonly synthesize: SynthesizeService) {}

  @Post()
  @RequireScopes('brain:read')
  @PolicyAction('synthesize')
  @RunCapable('read')
  // Generator + verifier each cost one chat completion; treat as expensive.
  @Throttle({ expensive: { limit: 10, ttl: 60_000 } })
  async run(@Req() req: AuthenticatedRequest, @Body() body: SynthesizeDto) {
    return this.synthesize.synthesize({
      companyId: req.brainAuth.companyId,
      dto: withOperatorModelOnly(body, req.brainAuth.platformOperator === true),
      callerScopes: req.brainAuth.scopes,
    });
  }
}
