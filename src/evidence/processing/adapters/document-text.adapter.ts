import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { evidenceDerivedMaxBytes, evidenceMaxBytes } from '../../../common/evidence-flags';
import type { EvidenceModality } from '../../../common/evidence-taxonomy';
import type { ProcessorAdapter, ProcessorInput, ProcessorOutput } from '../processor-adapter';
import { openAssetBytes } from './adapter-io';
import { ParseThread, resolveModule, transferOf } from './parse-thread';

/**
 * DocumentTextAdapter — real per-page text extraction from PDFs, the
 * second byte-reading platform processor on the multimodal plane and the
 * counterpart to TextExtractionPassthroughAdapter (which only ever echoed
 * already-plain-text documents back). Same capability ('text'), disjoint
 * media types: the passthrough owns `text/*` + JSON, this owns PDF, so
 * the broker's first-match dispatch is unambiguous either way.
 *
 * Engine: pdf2json (Apache-2.0, ZERO runtime dependencies, pure
 * JavaScript, no native build, no headless browser). It is a
 * self-contained CommonJS bundle, which is what makes it usable here at
 * all — the modern pdf.js distributions (pdfjs-dist, unpdf) are ESM-only
 * and reach their engine through a dynamic import, which Jest's CJS
 * runtime cannot service without --experimental-vm-modules. Choosing an
 * engine we can actually unit-test against real bytes beat choosing the
 * newer one and testing it against a mock. See the PR for the full
 * comparison.
 *
 * Everything is local: no network, no model, no key. Deterministic — the
 * same bytes always produce the same string.
 *
 * PER-PAGE LOCATORS. The extractor is page-structured internally
 * (extractPages returns one entry per page, in page order), but
 * ProcessorOutput on this branch carries no `locator` field, so N
 * page-level outputs would land as N indistinguishable
 * derived_representation rows of the same (subject, kind). Until the
 * locator field merges, the adapter therefore emits ONE asset-level
 * output whose content carries deterministic `[page i of n]` markers;
 * switching to true per-page outputs afterwards is a change to
 * `process()` alone.
 *
 * A PDF with no text layer (a pure scan) FAILS the run with a message
 * that names the missing capability rather than writing an empty
 * representation — silence would look like "this document says nothing".
 *
 * OFF THE EVENT LOOP (#1005). The parse runs in this adapter's own worker
 * thread (pdf-text.worker-job.ts via ParseThread): pdf2json never yields
 * while it steps pages, so the deadline is the parent terminating the
 * thread, not a timer that the parse itself would starve.
 */
@Injectable()
export class DocumentTextAdapter implements ProcessorAdapter, OnApplicationShutdown {
  readonly capability = 'text' as const;
  readonly version = 'document-pdf-text-v1';

  private readonly thread = new ParseThread({
    modulePath: resolveModule(__dirname, 'pdf-text.worker-job'),
    label: 'PDF parse',
  });

  async onApplicationShutdown(): Promise<void> {
    await this.thread.close();
  }

  /**
   * The page-marker + line-assembly contract is the knob that moves
   * output without moving the code version: retune the geometry and
   * every stored representation is stale under an unchanged idempotency
   * key. Riding it in the fingerprint forks the key automatically
   * (#386 discipline). The parse DEADLINE deliberately does not ride it —
   * a timeout is a run failure, not a different output.
   */
  configParts(): string[] {
    return [`render=${PAGE_RENDER_CONTRACT}`];
  }

  accepts(modality: EvidenceModality, mediaType: string): boolean {
    if (modality !== 'document') return false;
    return PDF_MEDIA_TYPES.has(normaliseMediaType(mediaType));
  }

  async process(input: ProcessorInput): Promise<ProcessorOutput[]> {
    const bytes = await openAssetBytes(input, evidenceMaxBytes());
    const owned = detachFromPool(bytes);
    const { pages } = await this.thread.run<{ pages: string[] }>(
      { bytes: owned },
      { deadlineMs: PDF_PARSE_DEADLINE_MS, transfer: transferOf(owned) },
    );
    if (pages.every((page) => page === '')) {
      throw new Error(
        `PDF carries no extractable text layer (${String(pages.length)} pages) — ` +
          'a scanned document needs an OCR processor, not text extraction',
      );
    }
    const content = renderPages(pages);
    // Reject, never truncate: a silently clipped document would read as a
    // complete one. The run service enforces the same cap; failing here
    // names the document that broke it.
    const cap = evidenceDerivedMaxBytes();
    if (Buffer.byteLength(content, 'utf8') > cap) {
      throw new Error(
        `extracted text of ${String(pages.length)} pages exceeds the ` +
          `derived-output cap (${String(cap)} bytes)`,
      );
    }
    return [{ kind: 'text', content }];
  }
}

/**
 * Identifier of the rendering contract (page markers + line assembly).
 * Bump it whenever the geometry constants (pdf-text.worker-job.ts) or the
 * marker shape below change — that is what forks the idempotency key.
 */
const PAGE_RENDER_CONTRACT = 'page-marked-v1';

/** Wall-clock bound on one parse; a crafted PDF must not hang a worker.
 *  On expiry the parse thread is terminated. */
const PDF_PARSE_DEADLINE_MS = 30_000;

const PDF_MEDIA_TYPES = new Set(['application/pdf', 'application/x-pdf']);

/** `application/PDF; version=1.7` → `application/pdf`. */
function normaliseMediaType(mediaType: string): string {
  const semicolon = mediaType.indexOf(';');
  return (semicolon === -1 ? mediaType : mediaType.slice(0, semicolon)).trim().toLowerCase();
}

/**
 * WORKAROUND — pdf2json 4.0.3 cross-document contamination.
 *
 * `PDFParser.parseBuffer` normalises its input with
 * `Buffer.from(buf.buffer, 0, buf.byteLength)` whenever the Buffer is a
 * VIEW into a larger ArrayBuffer. That rebuild starts at offset 0 and
 * IGNORES `byteOffset`, so a pooled Buffer (which is what
 * `Buffer.concat` / `Buffer.allocUnsafe` return for anything under
 * Node's 8 KiB pool threshold — i.e. every small PDF we read off a
 * stream) is re-read from the wrong slice of the shared pool. Observed
 * consequences, both silent: an "Invalid XRef stream" failure, and — far
 * worse — the PREVIOUS document's text coming back as this document's
 * content. On an evidence plane that is one asset's bytes attributed to
 * another asset's lineage, so it is fixed here rather than tolerated.
 *
 * `Buffer.alloc` never draws from the pool, so the copy owns its whole
 * ArrayBuffer and pdf2json's rebuild becomes a no-op. Buffers that
 * already own theirs are passed through untouched.
 *
 * It is also what makes the hand-off to the parse thread safe: the bytes
 * are TRANSFERRED, not copied, and transferring a pooled Buffer's
 * ArrayBuffer would detach Node's shared allocation pool under every
 * other Buffer drawn from it. An owned buffer is ours alone to give away.
 */
function detachFromPool(bytes: Buffer): Buffer {
  if (bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength) return bytes;
  const owned = Buffer.alloc(bytes.byteLength);
  bytes.copy(owned);
  return owned;
}

/** Deterministic page markers — `[page i of n]`, the house `[...]` header
 *  shape, one blank line between pages. */
function renderPages(pages: string[]): string {
  const total = pages.length;
  return pages
    .map((text, index) => `[page ${String(index + 1)} of ${String(total)}]\n${text}`.trim())
    .join('\n\n');
}
