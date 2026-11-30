import { Injectable, Optional } from '@nestjs/common';
import { DreamsWorkService } from '../../dreams/dreams-work.service';
import { WriteCaptureDeps } from './write-capture.deps';
import { HarnessWorkDeps } from './harness-work.deps';

/** The families registered under brain:write: the write tools and the harness work tools. */
@Injectable()
export class WriteFamilyDeps {
  constructor(
    readonly capture: WriteCaptureDeps,
    readonly harness: HarnessWorkDeps,
    @Optional() readonly dreams?: DreamsWorkService,
  ) {}
}
