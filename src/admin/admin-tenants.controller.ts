import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { ApiKeyStoreService } from '../auth/api-key-store.service';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { RequirePlatformOperator } from '../auth/platform-operator';
import { TenantRegistryService } from '../auth/tenant-registry.service';
import type { TenantSuspensionResponse } from '../contracts/admin/write-responses.schema';

const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Suspending a tenant — the operator's stop switch for one workspace.
 *
 *   POST /v1/admin/tenants/:companyId/suspend
 *   POST /v1/admin/tenants/:companyId/resume
 *   GET  /v1/admin/tenants/:companyId/status
 *
 * A suspended tenant's every request is refused at credential resolution
 * (401, REST and MCP alike), whatever issued the credential: brain cannot
 * revoke a token the auth-service signed, so it stops honouring the
 * tenant instead. The keys brain itself issued for the tenant are revoked
 * for good. The tenant leaves the fan-out roster, so the worker claims
 * none of its queued jobs and the scheduler enqueues none of its source
 * syncs. Nothing is deleted: resume puts the tenant back (its revoked
 * keys stay revoked).
 *
 * Each pod learns the status from the registry: this pod at once, the
 * others at their next roster refresh (within a minute).
 */
@Controller('v1/admin/tenants')
@UseGuards(ApiKeyGuard)
@RequireScopes('brain:admin')
@RequirePlatformOperator()
export class AdminTenantsController {
  constructor(
    private readonly registry: TenantRegistryService,
    private readonly keys: ApiKeyStoreService,
  ) {}

  @Post(':companyId/suspend')
  @HttpCode(200)
  async suspend(
    @Req() req: AuthenticatedRequest,
    @Param('companyId') companyId: string,
  ): Promise<TenantSuspensionResponse> {
    assertTenantId(companyId);
    if (companyId === req.brainAuth.companyId) {
      throw new BadRequestException('the operator cannot suspend its own tenant');
    }
    await this.registry.register(companyId, { status: 'suspended' });
    const keysRevoked = await this.keys.revokeAll(companyId);
    return { companyId, status: 'suspended', keysRevoked } satisfies TenantSuspensionResponse;
  }

  @Post(':companyId/resume')
  @HttpCode(200)
  async resume(@Param('companyId') companyId: string): Promise<TenantSuspensionResponse> {
    assertTenantId(companyId);
    await this.registry.register(companyId, { status: 'active' });
    return { companyId, status: 'active', keysRevoked: 0 } satisfies TenantSuspensionResponse;
  }

  @Get(':companyId/status')
  status(@Param('companyId') companyId: string): { companyId: string; status: string } {
    assertTenantId(companyId);
    return { companyId, status: this.registry.statusOf(companyId) ?? 'unknown' };
  }
}

function assertTenantId(companyId: string): void {
  if (!TENANT_ID.test(companyId)) throw new BadRequestException('invalid companyId');
}
