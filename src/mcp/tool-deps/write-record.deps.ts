import { Injectable } from '@nestjs/common';
import { FeedbackService } from '../../feedback/feedback.service';
import { ConversationIngestService } from '../../ingest/conversation-ingest.service';

/** What the write tools record besides facts and documents: feedback votes and conversation turns. */
@Injectable()
export class WriteRecordDeps {
  constructor(
    readonly feedback: FeedbackService,
    readonly conversation: ConversationIngestService,
  ) {}
}
