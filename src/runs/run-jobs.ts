import { Injectable, Optional } from '@nestjs/common';
import { JobClaimService } from '../jobs/job-claim.service';
import { WorkerLoopService } from '../jobs/worker-loop.service';

/** The job plumbing run_retention needs: the worker that runs it and the queue it enqueues on. */
@Injectable()
export class RunJobs {
  constructor(
    @Optional() readonly workerLoop?: WorkerLoopService,
    @Optional() readonly claim?: JobClaimService,
  ) {}
}
