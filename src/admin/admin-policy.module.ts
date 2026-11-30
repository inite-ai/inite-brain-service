import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module';
import { SourcesModule } from '../sources/sources.module';
import { PolicyRegistryService } from './policy-registry.service';
import { PolicySimulationService } from './policy-simulation.service';

/**
 * The operator policy tooling behind /v1/admin/policy (AdminPolicyController):
 * simulation runs the real search pipeline under a hypothetical subject, the
 * registry feeds the editor's attribute/vertical autocomplete. Both used to
 * sit in the @Global PolicyModule, which made the module ApiKeyGuard resolves
 * on every request import SearchModule and SourcesModule (#1002). The
 * controller stays registered in AdminModule so the route table is unchanged.
 */
@Module({
  imports: [SearchModule, SourcesModule],
  providers: [PolicyRegistryService, PolicySimulationService],
  exports: [PolicyRegistryService, PolicySimulationService],
})
export class AdminPolicyModule {}
