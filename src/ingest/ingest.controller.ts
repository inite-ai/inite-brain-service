import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { PolicyAction } from '../policy/action-registry';
import { IngestService } from './ingest.service';
import { IngestFactDto } from './dto/ingest-fact.dto';
import { IngestMentionDto } from './dto/ingest-mention.dto';
import { IngestLinkDto } from './dto/ingest-link.dto';
import { AuthenticatedRequest } from '../auth/api-key.types';
import { mentionIngestLimit } from '../common/ingest-throttle';
import { withRestRecorder } from './rest-recorder';
import { RunCapable } from '../runs/run-capable.decorator';

@Controller('v1/ingest')
@UseGuards(ApiKeyGuard)
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  @Post('fact')
  @RequireScopes('brain:write')
  @PolicyAction('record_fact')
  @RunCapable('write')
  async ingestFact(@Req() req: AuthenticatedRequest, @Body() body: IngestFactDto) {
    return this.ingest.ingestFact(req.brainAuth.companyId, {
      ...body,
      source: withRestRecorder(body.source, req.brainAuth.actorId),
    });
  }

  @Post('mention')
  @RequireScopes('brain:write')
  @PolicyAction('rest.ingest.mention')
  @RunCapable('write')
  // Queued (via the document pipeline): an enqueue, THROTTLE_INGEST_LIMIT
  // per credential. Direct: the LLM extractor runs in the request, 10/min.
  // See src/common/ingest-throttle.ts.
  @Throttle({ expensive: { limit: () => mentionIngestLimit(), ttl: 60_000 } })
  async ingestMention(@Req() req: AuthenticatedRequest, @Body() body: IngestMentionDto) {
    // Direct or through the document pipeline: IngestService decides
    // (INGEST_MENTION_VIA_DOCUMENT), for every caller alike.
    return this.ingest.ingestMention(req.brainAuth.companyId, body);
  }

  @Post('link')
  @RequireScopes('brain:write')
  @PolicyAction('link_entities')
  async ingestLink(@Req() req: AuthenticatedRequest, @Body() body: IngestLinkDto) {
    return this.ingest.ingestLink(req.brainAuth.companyId, body);
  }
}
