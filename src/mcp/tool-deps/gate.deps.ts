import { Injectable, Optional } from '@nestjs/common';
import { PolicyGateService } from '../../policy/policy-gate.service';
import { MetricsService } from '../../metrics/metrics.service';
import { ToolObservationService } from '../../outcomes/tool-observation.service';

/** What wraps every tool: the ABAC gate, the per-tool metrics, the observation recorder. */
@Injectable()
export class McpGateDeps {
  constructor(
    readonly policyGate: PolicyGateService,
    @Optional() readonly metrics?: MetricsService,
    // @Optional so hand-built fixtures stay valid
    // (the OutcomesModule injection discipline).
    @Optional() readonly toolObservations?: ToolObservationService,
  ) {}
}
