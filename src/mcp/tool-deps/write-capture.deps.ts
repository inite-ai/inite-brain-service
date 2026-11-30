import { Injectable } from '@nestjs/common';
import { IngestService } from '../../ingest/ingest.service';
import { DocumentIngestService } from '../../documents/document-ingest.service';
import { FeedbackService } from '../../feedback/feedback.service';

/** What the write tools record with: facts and mentions, documents, feedback. */
@Injectable()
export class WriteCaptureDeps {
  constructor(
    readonly ingest: IngestService,
    readonly documents: DocumentIngestService,
    readonly feedback: FeedbackService,
  ) {}
}
