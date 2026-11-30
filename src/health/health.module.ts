import { Global, Module } from '@nestjs/common';
import { CapabilityProbeService } from './capability-probe.service';
import { HealthService } from './health.service';

/**
 * Readiness and the continuous capability probe. Both ask the embedder
 * (ai/) and the blob store (evidence/) whether they can serve, so they sit
 * above those, not in common/ or metrics/ (#1002). HealthController and
 * GracefulShutdownService stay registered on the root module (shutdown
 * order), and read HealthService from here.
 *
 * @Global: the admin cockpit reads the same report `/ready` answers from
 * and the probe's last results, instead of probing on its own.
 * EmbedderService (global AiModule) and the blob-adapter registry (global
 * EvidenceStorageModule) come in without imports; the probe takes both
 * @Optional() so a process without them still probes the read path.
 */
@Global()
@Module({
  providers: [HealthService, CapabilityProbeService],
  exports: [HealthService, CapabilityProbeService],
})
export class HealthModule {}
