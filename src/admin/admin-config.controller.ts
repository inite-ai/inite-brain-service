import {
  BadRequestException,
  Logger,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { ConfigInspectorService } from './config-inspector.service';
import { PlatformSettingsService } from './platform-settings.service';
import { SettingRefused, isSettingKey } from '../common/platform-settings';
import { credentialCipherReady } from '../common/secret-cipher';
import {
  ConfigSetRequestSchema,
  type ConfigResponse,
  type ConfigWriteResponse,
} from '../contracts/admin/config.schema';

/**
 * The operator's configuration.
 *
 *   GET    /v1/admin/config        — every catalogued knob, with the value
 *                                    in force and whether an override
 *                                    stands over the deploy's own
 *   PUT    /v1/admin/config/:key   — set that override
 *   DELETE /v1/admin/config/:key   — drop it; the deploy's value stands
 *
 * Its own controller rather than another corner of admin-ops: this is the
 * one admin surface that changes what the service IS, and it deserves to
 * be read on its own.
 *
 * Operator only, reads included (`RequirePlatformOperator`): these knobs
 * are the platform's, not a tenant's. `brain:admin` alone is every
 * tenant's own admin, so it cannot be the fence here; the operator is the
 * credential holding `brain:platform_admin`, or a `brain:admin` credential
 * of a tenant named in BRAIN_OPERATOR_TENANTS (which is how the admin
 * panel, whose token cannot carry the platform scope, still writes).
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
@RequirePlatformOperator()
export class AdminConfigController {
  private readonly logger = new Logger(AdminConfigController.name);

  constructor(
    private readonly config: ConfigInspectorService,
    private readonly settings: PlatformSettingsService,
  ) {}

  @Get('config')
  @RequireScopes('brain:admin')
  async configList(): Promise<ConfigResponse> {
    const overrides = new Map((await this.settings.rows()).map((r) => [r.key, r]));
    return {
      entries: this.config.list(overrides),
      secretsWritable: credentialCipherReady(),
    } satisfies ConfigResponse;
  }

  /**
   * Set an override. Beyond the operator fence: only a catalogued key can
   * be written, bootstrap and deploy-only keys are refused (isEnvOnlySetting), a
   * secret is stored encrypted and never read back, and every call lands
   * in the operator_action audit with the writer stamped on the row.
   */
  @Put('config/:key')
  @RequireScopes('brain:admin')
  async configSet(
    @Param('key') key: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<ConfigWriteResponse> {
    const parsed = ConfigSetRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'invalid body');
    }
    try {
      const restartRequired = await this.settings.set({
        key,
        value: parsed.data.value,
        actor: actorOf(req),
        note: parsed.data.note,
      });
      this.trail(req, { op: 'set', key, outcome: 'allowed' });
      return { key, outcome: 'set', restartRequired } satisfies ConfigWriteResponse;
    } catch (e) {
      this.trail(req, {
        op: 'set',
        key,
        outcome: e instanceof SettingRefused ? 'refused' : 'failed',
      });
      if (e instanceof SettingRefused) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Drop an override; the value the deploy itself set stands again. */
  @Delete('config/:key')
  @RequireScopes('brain:admin')
  async configClear(
    @Param('key') key: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ConfigWriteResponse> {
    try {
      const cleared = await this.settings.clear(key, actorOf(req));
      this.trail(req, { op: 'clear', key, outcome: cleared ? 'allowed' : 'absent' });
      return {
        key,
        outcome: cleared ? 'cleared' : 'absent',
        restartRequired: cleared && !this.settings.runtimeMutable(key),
      } satisfies ConfigWriteResponse;
    } catch (e) {
      this.trail(req, {
        op: 'clear',
        key,
        outcome: e instanceof SettingRefused ? 'refused' : 'failed',
      });
      if (e instanceof SettingRefused) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /**
   * One warn line per write attempt that reached the handler, allowed or
   * not: who (the credential's tenant and the actor stamped on the row),
   * which key, what happened. Never the value. An attempt the operator
   * fence turned away is logged by ApiKeyGuard, and every attempt that
   * got past it also lands in operator_action through the interceptor.
   */
  private trail(
    req: AuthenticatedRequest,
    { op, key, outcome }: { op: 'set' | 'clear'; key: string; outcome: string },
  ): void {
    this.logger.warn(
      `platform config ${op}: key=${isSettingKey(key) ? key : '(not a setting name)'} outcome=${outcome} tenant=${req.brainAuth.companyId} actor=${actorOf(req)}`,
    );
  }
}

/** Who to stamp on the row: the end user when the token names one, else the credential. */
function actorOf(req: AuthenticatedRequest): string {
  return req.brainAuth.userId ?? req.brainAuth.actorId ?? req.brainAuth.companyId;
}
