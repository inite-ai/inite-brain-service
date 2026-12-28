import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiKeyService } from '../auth/api-key.service';
import { DistributedLeaseGuard, noteUnguarded } from '../common/distributed-lease.guard';
import { envFlagNotDisabled } from '../common/env-validation';
import { ClientStrategyDistillService } from './client-strategy-distill.service';

export interface ClientStrategyPassStats {
  tenants: number;
  experiences: number;
  harness: number;
  clusters: number;
  added: number;
  merged: number;
  deprecated: number;
  failed: number;
}

const LOCK_KEY = 'client_strategy_pass';
/** One bounded pass per tenant; an hour covers the roster. */
const LEASE_TTL_SECONDS = 60 * 60;

/**
 * The nightly experience pass (#1059 N+1) on the dreams cadence: at 04:20
 * UTC, after dreams (04:00), every tenant's client strategies are swept
 * (net harm ≥ 2 or 90 days unvalidated → deprecated), then its new
 * verified experiences are distilled. DREAMS_ENABLED, the dreams cadence's
 * own switch, turns it off with the rest of the night's consolidation; no
 * new flag (rule 5). One replica walks the roster under the distributed
 * lease; per-tenant failures are contained.
 */
@Injectable()
export class ClientStrategyCronService {
  private readonly logger = new Logger(ClientStrategyCronService.name);
  private readonly enabled = envFlagNotDisabled(process.env.DREAMS_ENABLED);
  private inFlight = false;

  constructor(
    private readonly distill: ClientStrategyDistillService,
    private readonly apiKeys: ApiKeyService,
    @Optional() private readonly guard?: DistributedLeaseGuard,
  ) {}

  @Cron('20 4 * * *', { timeZone: 'UTC' })
  async runNightly(): Promise<ClientStrategyPassStats> {
    const stats: ClientStrategyPassStats = {
      tenants: 0,
      experiences: 0,
      harness: 0,
      clusters: 0,
      added: 0,
      merged: 0,
      deprecated: 0,
      failed: 0,
    };
    if (!this.enabled) return stats;
    if (this.inFlight) {
      this.logger.warn('client strategy pass skipped: the previous run is still in flight');
      return stats;
    }
    const run = this.guard
      ? await this.guard.run(LOCK_KEY, () => this.runAll(stats), LEASE_TTL_SECONDS)
      : await this.runAll(stats);
    if (run === null) this.logger.warn('client strategy pass skipped: another run holds the lease');
    return stats;
  }

  /** The roster walk; fills `stats` in place. */
  async runAll(stats: ClientStrategyPassStats): Promise<ClientStrategyPassStats> {
    if (!this.guard) noteUnguarded(this.logger, 'client strategy pass');
    this.inFlight = true;
    try {
      const tenants = this.apiKeys.fanOutRoster();
      stats.tenants = tenants.length;
      for (const companyId of tenants) {
        try {
          const swept = await this.distill.sweep(companyId);
          stats.deprecated += swept.deprecated;
          const done = await this.distill.distillTenant(companyId);
          stats.experiences += done.experiences;
          if (done.harness) stats.harness++;
          stats.clusters += done.clusters;
          stats.added += done.added;
          stats.merged += done.merged;
          stats.failed += done.failed;
        } catch (e) {
          stats.failed += 1;
          this.logger.warn(`client strategy pass for ${companyId} failed: ${(e as Error).message}`);
        }
      }
      this.logger.log(`[client_strategy.pass] ${JSON.stringify(stats)}`);
      return stats;
    } finally {
      this.inFlight = false;
    }
  }
}
