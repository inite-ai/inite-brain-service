import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WorkerLoopService } from '../jobs/worker-loop.service';
import { JobWorkerPool } from '../jobs/job-worker-pool.service';
import type { LeasesResponse } from '../contracts/admin/leases.schema';

/** This pod's part of the leases cockpit: queue mode, worker-loop role, worker pool. */
@Injectable()
export class AdminWorkerStateService {
  constructor(
    private readonly workerLoop: WorkerLoopService,
    private readonly workerPool: JobWorkerPool,
    private readonly config: ConfigService,
  ) {}

  snapshot(): Pick<LeasesResponse, 'queueMode' | 'workerLoop' | 'workerPool'> {
    const queueMode = (this.config.get<string>('JOBS_QUEUE_MODE', 'enqueue') ?? 'enqueue') as
      'enqueue' | 'inline';
    return {
      queueMode,
      workerLoop: {
        leader: this.workerLoop.leader(),
        registeredTypes: this.workerLoop.registeredTypes(),
      },
      workerPool: {
        enabled: this.workerPool.enabled(),
        ...this.workerPool.stats(),
      },
    };
  }
}
