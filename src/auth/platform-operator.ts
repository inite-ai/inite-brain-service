import { ForbiddenException, SetMetadata } from '@nestjs/common';
import type { BrainScope } from './api-key.types';
import { PLATFORM_TENANT_SCOPE } from './tenant-scope';

/**
 * Who the platform operator is.
 *
 * `brain:admin` means "operate MY tenant", and a personal workspace's
 * owner holds it for the workspace the auth-service provisioned for them.
 * A route that reads or changes what every tenant shares (the platform
 * configuration, the tenant roster, the worker's leases) therefore cannot
 * be fenced by that scope: it needs the operator, and there are exactly
 * two ways to be one.
 *
 *   1. The credential carries `brain:platform_admin`. Never mintable
 *      through a token or an issued key (api-key.types.ts), so it is an
 *      operator-configured credential by construction.
 *   2. The credential holds `brain:admin` AND its own tenant is named in
 *      BRAIN_OPERATOR_TENANTS. This is how the operator's admin panel
 *      passes: its token is an auth-service JWT, which can never carry
 *      (1), but it is bound to the operator's own organisation.
 *
 * BRAIN_OPERATOR_TENANTS is read from the deploy's environment only
 * (SETTINGS_ENV_ONLY): the settings store is one of the things it fences,
 * so the store cannot be allowed to answer it. Unset means no tenant is
 * the operator and only (1) passes — fail closed.
 */
const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The tenants whose admins are the platform operator. Read at call time. */
export function operatorTenants(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.BRAIN_OPERATOR_TENANTS ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => TENANT_ID.test(t));
}

/**
 * `companyId` is the credential's OWN tenant (the record's), never one a
 * header or a body field selected.
 */
export function isPlatformOperator(credential: {
  companyId: string;
  scopes: readonly BrainScope[];
}): boolean {
  if (credential.scopes.includes(PLATFORM_TENANT_SCOPE)) return true;
  return (
    credential.scopes.includes('brain:admin') && operatorTenants().includes(credential.companyId)
  );
}

export const PLATFORM_OPERATOR_KEY = 'requirePlatformOperator';

/**
 * Route (or controller) decorator: the caller must be the platform
 * operator, on top of whatever scopes the route names. Enforced by
 * ApiKeyGuard against the resolved credential.
 */
export const RequirePlatformOperator = () => SetMetadata(PLATFORM_OPERATOR_KEY, true);

/** The same check for code that decides per call rather than per route. */
export function assertPlatformOperator(credential: {
  companyId: string;
  scopes: readonly BrainScope[];
}): void {
  if (!isPlatformOperator(credential)) {
    throw new ForbiddenException('Platform operator required');
  }
}
