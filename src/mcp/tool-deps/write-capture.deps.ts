import { Injectable } from '@nestjs/common';
import { IngestService } from '../../ingest/ingest.service';
import { DocumentIngestService } from '../../documents/document-ingest.service';
import { WriteRecordDeps } from './write-record.deps';

/** What the write tools record with: facts and mentions, documents, feedback and conversation turns. */
@Injectable()
export class WriteCaptureDeps {
  constructor(
    readonly ingest: IngestService,
    readonly documents: DocumentIngestService,
    readonly record: WriteRecordDeps,
  ) {}
}
