import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from, mergeMap } from 'rxjs';
import { getRequestContext } from '../common/request-context';
import { RUN_CAPABLE_KEY, type RunCapability } from './run-capable.decorator';
import { connectionRunRef, runCallerOf, type RunRequestLike } from './run-ref';
import { RunStoreService } from './run-store.service';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The connection-level run (#1043): `?run=&agent=` or `Brain-Run` /
 * `Brain-Agent`, verified once per request (owned by the caller, not
 * expired; open and under quota for a write route) and left on the
 * request context as `actingRun`, where every fence and writer reads it
 * (auth/acting-run.ts). Runs after the guard, so only an authenticated
 * request can act in a run; a request naming none is untouched.
 */
@Injectable()
export class RunContextInterceptor implements NestInterceptor {
  constructor(
    private readonly runs: RunStoreService,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<RunRequestLike & { method?: string }>();
    if (!req.brainAuth) return next.handle();
    const ref = connectionRunRef(req);
    if (!ref) return next.handle();
    const capability = this.reflector.getAllAndOverride<RunCapability | undefined>(
      RUN_CAPABLE_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    const safe = SAFE.has(String(req.method ?? 'GET').toUpperCase());
    if (!safe && capability === undefined) {
      throw new BadRequestException('this route does not take a run (Brain-Run / ?run=)');
    }
    const write = !safe && capability === 'write';
    const companyId = req.brainAuth.companyId ?? '';
    return from(this.runs.actFor(companyId, runCallerOf(req), { ref, write })).pipe(
      mergeMap((run) => {
        const store = getRequestContext();
        if (store) store.actingRun = run;
        return next.handle();
      }),
    );
  }
}
