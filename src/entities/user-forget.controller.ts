import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, RequireAnyScope } from '../auth/api-key.guard';
import { PolicyAction } from '../policy/action-registry';
import { UserForgetService, UserForgetResult } from './user-forget.service';
import { AuthenticatedRequest } from '../auth/api-key.types';
import { pinUserScope } from '../auth/user-scope';
import { Req } from '@nestjs/common';

@Controller('v1/users')
@UseGuards(ApiKeyGuard)
export class UserForgetController {
  constructor(private readonly userForget: UserForgetService) {}

  /**
   * GDPR erasure of one end-user's personal memory scope — hard
   * destructive cascade. brain:admin (same tier as entity forget), the
   * narrow brain:erase, which a product backend holds to answer an
   * erasure request without operating the tenant, or brain:forget, the
   * operator-service scope that also forgets entities.
   */
  @Post(':userId/forget')
  @RequireAnyScope('brain:admin', 'brain:erase', 'brain:forget')
  @PolicyAction('rest.users.forget')
  async forget(
    @Req() req: AuthenticatedRequest,
    @Param('userId') userId: string,
  ): Promise<UserForgetResult> {
    // A user-bound token may erase only its own scope; the pin throws
    // 403 when the path names another user. M2M admin keys erase any.
    return this.userForget.forgetUser(req.brainAuth.companyId, pinUserScope(userId) ?? userId);
  }
}
