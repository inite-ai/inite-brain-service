import { Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { ChangefeedConsumerService } from '../audit/changefeed-consumer.service';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenantScope } from '../auth/tenant-scope';
import type { ChangefeedStateResponse } from '../contracts/admin/changefeed-state.schema';
import type { ChangefeedDrainResponse } from '../contracts/admin/write-responses.schema';

/**
 * /v1/admin/changefeed — consumer lag + cursor table, and a manual drain.
 * Split out of AdminJobsController (#1002), same paths, guards and scopes.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminChangefeedController {
  constructor(
    private readonly changefeed: ChangefeedConsumerService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  @Get('changefeed/state')
  @RequireScopes('brain:admin')
  async changefeedState(@Req() req: AuthenticatedRequest): Promise<ChangefeedStateResponse> {
    // stats() is synchronous (a plain snapshot getter); only cursorState() is
    // async — so read stats() directly and await the one Promise rather than
    // wrapping a non-Thenable in Promise.all.
    const stats = this.changefeed.stats();
    const allCursors = await this.changefeed.cursorState();
    // Tenant isolation: the per-tenant cursors are scoped to the caller —
    // a plain brain:admin sees only its own tenant's watermarks; a
    // platform operator (scope + gate) keeps the all-tenant view. stats
    // are process-wide consumer counters (no tenant dimension), shown as-is.
    const scope = new Set(
      resolvePlatformTenantScope(req, undefined, {
        knownTenants: () => this.apiKeys.knownCompanyIds(),
        fanOutTenants: () => this.apiKeys.fanOutRoster(),
      }),
    );
    const cursors = allCursors.filter((c) => scope.has(c.companyId));
    // sources is readonly string[] on the service to keep callers from
    // mutating the constant; on the wire it's just an array.
    return {
      stats: { ...stats, sources: [...stats.sources] },
      cursors,
    } satisfies ChangefeedStateResponse;
  }

  @Post('changefeed/drain')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async drainChangefeed(): Promise<ChangefeedDrainResponse> {
    return (await this.changefeed.drainNow()) satisfies ChangefeedDrainResponse;
  }
}
