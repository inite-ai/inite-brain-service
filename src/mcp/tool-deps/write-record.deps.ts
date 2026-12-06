import { Injectable } from '@nestjs/common';
import { FeedbackService } from '../../feedback/feedback.service';
import { ConversationIngestService } from '../../ingest/conversation-ingest.service';
import { RunDeps } from './run.deps';

/**
 * What the write tools record besides facts and documents: feedback votes,
 * conversation turns, and runs (#1043).
 */
@Injectable()
export class WriteRecordDeps {
  constructor(
    readonly feedback: FeedbackService,
    readonly conversation: ConversationIngestService,
    readonly runs: RunDeps,
  ) {}
}
