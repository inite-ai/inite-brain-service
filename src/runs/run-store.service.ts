import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Surreal } from 'surrealdb';
import type { RunAct, RunLayer } from '../auth/acting-run';
import { pinUserScope } from '../auth/user-scope';
import { queryFirst, queryRows, SurrealService } from '../db/surreal.service';
import {
  RUN_TTL_DEFAULT_HOURS,
  RUN_TTL_MAX_HOURS,
  type FindingsQuery,
  type RunFinding,
  type RunRef,
  type RunView,
  type StartRunRequest,
} from '../contracts/runs/runs.schema';

/** Open runs one tenant may hold at once. */
export const MAX_OPEN_RUNS_PER_TENANT = 200;
/** Facts plus turns one run may hold; past it the run takes no more writes. */
export const MAX_ROWS_PER_RUN = 5000;
/** How long a closed run stays readable to itself (maintainer decision 5). */
export const RUN_CLOSE_GRACE_MS = 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** Who is asking: the credential, as the guard resolved it. */
export interface RunCaller {
  /** The acting client (token act / client_id); absent for static keys. */
  actorId?: string | undefined;
  /** The credential's key hash. */
  keyHash?: string | undefined;
  /** A user-bound token's end-user; absent for M2M. */
  authUserId?: string | undefined;
  /** The circle the credential is bound to. */
  circle?: string | undefined;
}

/** An agent_run row (0203). */
export interface AgentRunRow {
  runId: string;
  ownerActorId?: string | null;
  ownerKeyHash?: string | null;
  userId?: string | null;
  circle?: string | null;
  purpose?: string | null;
  status: 'open' | 'closed';
  createdAt: string | Date;
  expiresAt: string | Date;
  closedAt?: string | Date | null;
}

interface FindingRow {
  id: unknown;
  entityId: unknown;
  predicate: string;
  object: string;
  confidence?: number;
  status: string;
  runAgent?: string | null;
  validFrom?: string | Date;
  recordedAt?: string | Date;
  promotedAt?: string | Date | null;
}

const iso = (v: string | Date | null | undefined): string | undefined =>
  v === null || v === undefined ? undefined : new Date(v).toISOString();

/** The wire view of a run row. */
export function runView(row: AgentRunRow): RunView {
  return {
    runId: row.runId,
    status: row.status,
    ...(row.userId ? { userId: row.userId } : {}),
    ...(row.purpose ? { purpose: row.purpose } : {}),
    createdAt: iso(row.createdAt) ?? '',
    expiresAt: iso(row.expiresAt) ?? '',
    ...(row.closedAt ? { closedAt: iso(row.closedAt) } : {}),
  };
}

/**
 * Whether `caller` may act in `run` (#1043, "a run is honoured only if it
 * belongs to the caller"): the same acting client, or the same key; a
 * user-bound token only in its own user's runs; a circle-bound key only in
 * its circle's. Siblings that share one credential are isolated only
 * cooperatively (maintainer decision 2): any of them may name another slot.
 */
export function ownsRun(run: AgentRunRow, caller: RunCaller): boolean {
  const sameActor = !!run.ownerActorId && run.ownerActorId === caller.actorId;
  const sameKey = !!run.ownerKeyHash && run.ownerKeyHash === caller.keyHash;
  if (!sameActor && !sameKey) return false;
  if (caller.authUserId !== undefined && (run.userId ?? undefined) !== caller.authUserId) {
    return false;
  }
  return (run.circle ?? undefined) === caller.circle;
}

/** The layer a run reference writes to: a named slot defaults to its own working memory. */
export function layerOf(ref: Pick<RunRef, 'agent' | 'layer'>): RunLayer {
  if (ref.layer === 'private' && !ref.agent) {
    throw new BadRequestException("layer 'private' needs an agent: the slot whose note it is");
  }
  return ref.layer ?? (ref.agent ? 'private' : 'run');
}

/**
 * The agent_run table (0203): starting, closing and reading runs, and the
 * ownership check every act in a run passes through. No model calls.
 */
@Injectable()
export class RunStoreService {
  private readonly logger = new Logger(RunStoreService.name);

  constructor(private readonly surreal: SurrealService) {}

  /** A tenant connection, for the promotion that settles inside one. */
  withCompany<T>(companyId: string, fn: (db: Surreal) => Promise<T>): Promise<T> {
    return this.surreal.withCompany(companyId, fn);
  }

  /**
   * Open a run. The id is server-minted and unguessable (128 random bits):
   * it is the handle subagents are given, never something a caller picks.
   * The run keeps the caller's user (pinned like any write: a user-bound
   * token's runs are its own) and circle.
   */
  async start(companyId: string, caller: RunCaller, req: StartRunRequest): Promise<RunView> {
    const userId = pinUserScope(req.userId);
    const hours = Math.min(req.ttlHours ?? RUN_TTL_DEFAULT_HOURS, RUN_TTL_MAX_HOURS);
    const runId = `run_${randomBytes(16).toString('base64url')}`;
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + hours * HOUR_MS);
    const row = await this.surreal.withCompany(companyId, async (db) => {
      const [open] = await db.query<[number[]]>(
        `SELECT VALUE count() FROM agent_run
          WHERE status = 'open' AND expiresAt > time::now() GROUP ALL`,
      );
      if ((open?.[0] ?? 0) >= MAX_OPEN_RUNS_PER_TENANT) {
        throw new HttpException(
          `this workspace already has ${MAX_OPEN_RUNS_PER_TENANT} open runs; end one first`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return queryFirst<AgentRunRow>(
        db,
        `CREATE type::record('agent_run', $runId) CONTENT {
           runId: $runId, ownerActorId: $actor, ownerKeyHash: $keyHash, userId: $userId,
           circle: $circle, purpose: $purpose, status: 'open',
           createdAt: $createdAt, expiresAt: $expiresAt
         } RETURN AFTER`,
        {
          runId,
          actor: caller.actorId,
          keyHash: caller.keyHash,
          userId,
          circle: caller.circle,
          purpose: req.purpose,
          createdAt,
          expiresAt,
        },
      );
    });
    if (!row) throw new Error('agent_run create returned no row');
    this.logger.log(`[run.start] ${companyId} ${runId} ttl=${hours}h`);
    return runView(row);
  }

  /**
   * The run `runId` if it is the caller's and not expired; a 404 otherwise
   * — a run that is someone else's, expired or never existed reads the
   * same, so an id says nothing about whose it is.
   */
  async ownedRun(companyId: string, caller: RunCaller, runId: string): Promise<AgentRunRow> {
    const row = await this.surreal.withCompany(companyId, (db) => this.read(db, runId));
    const notFound = () => new NotFoundException(`run ${runId} not found`);
    if (!row || !ownsRun(row, caller)) throw notFound();
    if (new Date(row.expiresAt).getTime() <= Date.now()) throw notFound();
    return row;
  }

  /**
   * The verified run a call acts in: owned, unexpired, and — for a write —
   * open and under its row quota. What the fences and writers then read
   * (auth/acting-run.ts).
   */
  async actFor(
    companyId: string,
    caller: RunCaller,
    req: { ref: RunRef; write: boolean },
  ): Promise<RunAct> {
    const layer = layerOf(req.ref);
    const row = await this.ownedRun(companyId, caller, req.ref.id);
    const closed = row.status === 'closed';
    if (req.write) {
      if (closed) throw new HttpException('the run is closed and takes no new writes', 409);
      await this.assertUnderQuota(companyId, row.runId);
    }
    return {
      runId: row.runId,
      ...(req.ref.agent !== undefined ? { agent: req.ref.agent } : {}),
      layer,
      ...(row.userId ? { userId: row.userId } : {}),
      ...(closed ? { closed } : {}),
    };
  }

  /**
   * End a run: no new writes, and its rows stay readable to the run for one
   * more hour (or until the run's own expiry, if sooner); run_retention
   * then deletes what was not promoted. Idempotent.
   */
  async close(companyId: string, caller: RunCaller, runId: string): Promise<RunView> {
    const run = await this.ownedRun(companyId, caller, runId);
    if (run.status === 'closed') return runView(run);
    const graceEnd = new Date(Date.now() + RUN_CLOSE_GRACE_MS);
    const expiresAt =
      new Date(run.expiresAt).getTime() < graceEnd.getTime() ? new Date(run.expiresAt) : graceEnd;
    const row = await this.surreal.withCompany(companyId, (db) =>
      queryFirst<AgentRunRow>(
        db,
        `UPDATE type::record('agent_run', $runId)
            SET status = 'closed', closedAt = time::now(), expiresAt = $expiresAt
          RETURN AFTER`,
        { runId, expiresAt },
      ),
    );
    this.logger.log(`[run.close] ${companyId} ${runId}`);
    return runView(row ?? run);
  }

  /**
   * What the run has found: its facts, newest first, every slot's — the
   * orchestrator collects them to decide what to promote. Owner only.
   */
  async findings(
    companyId: string,
    caller: RunCaller,
    req: { runId: string; query: FindingsQuery },
  ): Promise<RunFinding[]> {
    await this.ownedRun(companyId, caller, req.runId);
    const { layer, agent, promoted, limit } = req.query;
    const where = ['runId = $runId', 'retractedAt IS NONE'];
    if (layer === 'run') where.push('runAgent IS NONE');
    if (layer === 'private') where.push('runAgent IS NOT NONE');
    if (agent !== undefined) where.push('runAgent = $agent');
    if (promoted === true) where.push('promotedAt IS NOT NONE');
    if (promoted === false) where.push('promotedAt IS NONE');
    const rows = await this.surreal.withCompany(companyId, (db) =>
      queryRows<FindingRow>(
        db,
        `SELECT id, entityId, predicate, object, confidence, status, runAgent,
                validFrom, recordedAt, promotedAt
           FROM knowledge_fact WHERE ${where.join(' AND ')}
          ORDER BY recordedAt DESC LIMIT $limit`,
        { runId: req.runId, agent, limit: limit ?? 100 },
      ),
    );
    return rows.map(findingView);
  }

  private async read(db: Surreal, runId: string): Promise<AgentRunRow | undefined> {
    return queryFirst<AgentRunRow>(db, `SELECT * FROM type::record('agent_run', $runId)`, {
      runId,
    });
  }

  private async assertUnderQuota(companyId: string, runId: string): Promise<void> {
    const held = await this.surreal.withCompany(companyId, async (db) => {
      const [facts] = await db.query<[number[]]>(
        `SELECT VALUE count() FROM knowledge_fact WHERE runId = $runId GROUP ALL`,
        { runId },
      );
      const [turns] = await db.query<[number[]]>(
        `SELECT VALUE count() FROM episode WHERE runId = $runId GROUP ALL`,
        { runId },
      );
      return (facts?.[0] ?? 0) + (turns?.[0] ?? 0);
    });
    if (held >= MAX_ROWS_PER_RUN) {
      throw new HttpException(
        `the run holds ${MAX_ROWS_PER_RUN} rows, its limit; promote what matters and start another`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}

/** Whether a caller with this identity could write tenant-global memory directly. */
export function canWriteTenantGlobal(caller: RunCaller): boolean {
  return caller.authUserId === undefined && caller.circle === undefined;
}

/** Reject a promotion to tenant-global memory from a credential that could not write it. */
export function assertTenantTarget(caller: RunCaller): void {
  if (!canWriteTenantGlobal(caller)) {
    throw new ForbiddenException(
      "target 'tenant' needs a credential that writes tenant-global memory (not user- or circle-bound)",
    );
  }
}

function findingView(r: FindingRow): RunFinding {
  return {
    factId: String(r.id),
    entityId: String(r.entityId),
    predicate: r.predicate,
    object: r.object,
    ...(typeof r.confidence === 'number' ? { confidence: r.confidence } : {}),
    status: r.status,
    layer: r.runAgent ? 'private' : 'run',
    ...(r.runAgent ? { agent: r.runAgent } : {}),
    ...(r.validFrom ? { validFrom: iso(r.validFrom) } : {}),
    ...(r.recordedAt ? { recordedAt: iso(r.recordedAt) } : {}),
    ...(r.promotedAt ? { promotedAt: iso(r.promotedAt) } : {}),
  };
}
