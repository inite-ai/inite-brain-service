import { Global, Module } from '@nestjs/common';
import { PolicyDecisionSink } from './policy-decision.sink';
import { PolicyDecisionsService } from './policy-decisions.service';
import { PolicyGateService } from './policy-gate.service';
import { PolicyKeysService } from './policy-keys.service';
import { PolicyResolverService } from './policy-resolver.service';
import { PolicyStoreService } from './policy-store.service';

/**
 * ABAC wiring. Global because the resolver is consumed by ApiKeyGuard
 * (every guarded request) and the sink/store by admin + read surfaces
 * across modules — mirroring AuthModule/MetricsModule.
 *
 * Imports nothing above it: the operator-only simulation (runs the real
 * search pipeline) and registry (sources autocomplete) services live in
 * AdminPolicyModule (src/admin/admin-policy.module.ts), so resolving the
 * guard no longer pulls in SearchModule and SourcesModule (#1002).
 */
@Global()
@Module({
  providers: [
    PolicyResolverService,
    PolicyStoreService,
    PolicyDecisionSink,
    PolicyGateService,
    PolicyKeysService,
    PolicyDecisionsService,
  ],
  exports: [
    PolicyResolverService,
    PolicyStoreService,
    PolicyDecisionSink,
    PolicyGateService,
    PolicyKeysService,
    PolicyDecisionsService,
  ],
})
export class PolicyModule {}
