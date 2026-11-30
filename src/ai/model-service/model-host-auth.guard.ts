import {
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * The model host's `/internal/*` routes take memory content (texts to
 * embed, sentences to classify), so on a network shared with anything
 * but this deployment they need a credential. MODEL_SERVICE_TOKEN is that
 * credential: one shared secret the deploy writes into the api, worker
 * and models role files. When it is set, a request without the same
 * bearer token is refused (401) — the caller treats that as an unusable
 * host and degrades. Unset (a laptop, a private network) the routes are
 * open, as the worker_thread they replace was.
 *
 * `/health`, `/ready` and `/metrics` carry no content and stay open for
 * the healthcheck, the deploy's readiness gate and the scraper.
 */
@Injectable()
export class ModelHostAuthGuard implements CanActivate {
  private readonly expected: Buffer | null;

  constructor(config: ConfigService) {
    const token = config.get<string>('MODEL_SERVICE_TOKEN')?.trim();
    this.expected = token ? digest(`Bearer ${token}`) : null;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.expected) return true;
    const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
      .headers.authorization;
    // Digests of equal length, so the comparison is constant-time whatever
    // the caller sent.
    if (typeof header === 'string' && timingSafeEqual(digest(header), this.expected)) return true;
    throw new UnauthorizedException();
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
