/**
 * Claim gates (WorkerLoopService.registerClaimGate → PollControl
 * claimsBlockedBy → WorkerPollerService): while a registered dependency
 * is not ready — the model host's embedder, on a worker started before
 * the host is warm — the loop takes no claim, in both the serial and the
 * bounded-concurrency loop, and claims resume once the gate opens.
 */
import { WorkerPollerService } from '../src/jobs/worker-poller.service';
import { WorkerLoopService } from '../src/jobs/worker-loop.service';
import type { JobClaim } from '../src/jobs/job-claim.service';
import type { JobType } from '../src/jobs/job-run.service';
import type { PollControl, RegisteredHandler } from '../src/jobs/worker-loop.types';

const ENV_KEYS = [
  'WORKER_LOOP_POLL_MS',
  'WORKER_LOOP_EMPTY_BACKOFF_MS',
  'WORKER_LOOP_MAX_CONCURRENT',
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.WORKER_LOOP_POLL_MS = '5';
  process.env.WORKER_LOOP_EMPTY_BACKOFF_MS = '5';
  delete process.env.WORKER_LOOP_MAX_CONCURRENT;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

function reg(jobType: JobType = 'dreams'): RegisteredHandler {
  return { jobType, handler: async () => ({}), ttlSeconds: 3, maxAttempts: 3 };
}

function harness() {
  const claimNext = jest.fn(
    async (input: { companyId: string; jobType: JobType }): Promise<JobClaim> =>
      ({
        recordId: 'job_run:1',
        runId: 'run-1',
        jobType: input.jobType,
        companyId: input.companyId,
        attempts: 1,
        payload: null,
        leaseUntil: '2030-01-01T00:05:00Z',
      }) as JobClaim,
  );
  const dispatch = jest.fn(async () => undefined);
  const poller = new WorkerPollerService(
    { dispatch } as never,
    { claimNext } as never,
    { fanOutRoster: () => ['co_a'] } as never,
  );
  return { poller, claimNext };
}

function control(blockedBy: () => string | null): { control: PollControl; abort: () => void } {
  const ac = new AbortController();
  return {
    control: {
      isLeader: () => true,
      confirmLeader: async () => true,
      epoch: () => null,
      signal: ac.signal,
      claimsBlockedBy: blockedBy,
    },
    abort: () => ac.abort(),
  };
}

describe('WorkerPollerService — claim gates', () => {
  it.each([
    ['serial', undefined],
    ['bounded-concurrency', '2'],
  ])(
    '%s loop takes no claim while a gate is closed, and resumes once it opens',
    async (_n, max) => {
      if (max) process.env.WORKER_LOOP_MAX_CONCURRENT = max;
      const { poller, claimNext } = harness();
      let open = false;
      const { control: ctl, abort } = control(() => (open ? null : 'embedder (model host)'));
      const loop = poller.runLoop(reg(), ctl);
      await settle();
      expect(claimNext).not.toHaveBeenCalled();
      open = true;
      await settle();
      expect(claimNext).toHaveBeenCalled();
      abort();
      await loop;
    },
  );
});

describe('WorkerLoopService.claimsBlockedBy', () => {
  function loopService(): WorkerLoopService {
    return new WorkerLoopService({} as never);
  }

  it('is null with no gates (byte-identical to before)', () => {
    expect(loopService().claimsBlockedBy()).toBeNull();
  });

  it('names the first closed gate; a throwing gate counts as closed', () => {
    const s = loopService();
    s.registerClaimGate('a', () => true);
    expect(s.claimsBlockedBy()).toBeNull();
    s.registerClaimGate('b', () => {
      throw new Error('boom');
    });
    expect(s.claimsBlockedBy()).toBe('b');
  });
});
