import { Injectable } from '@nestjs/common';
import { ReadSignalDeps } from './read-signal.deps';
import { ReadFocusDeps } from './read-focus.deps';
import { ReadGistDeps } from './read-gist.deps';

/** What the read tools add around a lookup: signals, the focus view, the entity gist. */
@Injectable()
export class ReadContextDeps {
  constructor(
    readonly signal: ReadSignalDeps,
    readonly focus: ReadFocusDeps,
    readonly gist: ReadGistDeps,
  ) {}
}
