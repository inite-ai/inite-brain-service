/**
 * The PDF parse itself, run inside the document adapter's dedicated
 * worker thread (#1005, see ./parse-thread.ts) — never on the event loop
 * that serves requests or claims jobs. pdf2json steps pages with
 * `process.nextTick`, which starves timers, so a deadline can only be
 * enforced from OUTSIDE the thread doing the parse: the parent terminates
 * this thread when its timer fires.
 *
 * Contract (job-worker-runner envelope): `run({ bytes })` → `{ pages }`,
 * one assembled string per page, in page order. `bytes` arrives as a
 * Uint8Array over an ArrayBuffer it owns whole (the adapter copies it off
 * the Buffer pool before transferring — see detachFromPool there).
 *
 * The import chain MUST stay free of Nest/DI and of relative imports:
 * under dev / jest the thread runs this .ts source through Node's type
 * stripping, which does no extension searching.
 */
import PDFParser, { type Output, type Page, type Text } from 'pdf2json';

/** pdf2json verbosity: -1 silences even its error dump (we surface the
 *  error ourselves, PII-redacted, through the run row). */
const PDF_VERBOSITY_SILENT = -1;

/**
 * pdf2json reports text positions in page units of 16 PDF points (a
 * 612pt-wide page comes back as 38.25 units) while `Text.w` stays in raw
 * points — so a width must be divided by this before it can be compared
 * with an x coordinate.
 */
const POINTS_PER_UNIT = 16;

/** Rows whose y differs by less than this are one visual line (0.2 units
 *  = 3.2pt, comfortably under the leading of even a 6pt font). */
const LINE_TOLERANCE_UNITS = 0.2;

/**
 * White space between two runs that earns a space character (~0.8pt).
 * The rule is "runs that do not touch are separate words": a gap at or
 * below this is kerning or a mid-word style change and must NOT be split
 * (a split word is an out-of-vocabulary token for the BM25 lane, which is
 * worse than a missing space).
 */
const SPACE_GAP_UNITS = 0.05;

export async function run(input: unknown): Promise<{ pages: string[] }> {
  const raw = (input as { bytes?: unknown } | null)?.bytes;
  if (!(raw instanceof Uint8Array)) throw new Error('PDF parse needs { bytes: Uint8Array }');
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const parser = new PDFParser(null, false);
  try {
    const parsed = await parseBuffer(parser, bytes);
    return { pages: parsed.Pages.map(assemblePage) };
  } finally {
    parser.destroy();
  }
}

/** Promisify pdf2json's event pair; a parse error becomes a real Error. */
function parseBuffer(parser: PDFParser, bytes: Buffer): Promise<Output> {
  return new Promise<Output>((resolve, reject) => {
    parser.on('pdfParser_dataReady', resolve);
    parser.on('pdfParser_dataError', (raw) => {
      const err = raw instanceof Error ? raw : raw.parserError;
      reject(err instanceof Error ? err : new Error(`PDF parse failed: ${String(err)}`));
    });
    try {
      parser.parseBuffer(bytes, PDF_VERBOSITY_SILENT);
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

/**
 * Rebuild reading order from positioned runs. pdf2json emits y growing
 * DOWNWARD, so sorting by (y, x) is reading order; runs are then grouped
 * into visual lines and joined by the touch rule above. Content-stream
 * order is deliberately not trusted — it is emission order, which for the
 * same document can put the footer first.
 */
function assemblePage(page: Page): string {
  const runs = (page.Texts ?? [])
    .map(toRun)
    .filter((run): run is PositionedRun => run !== null)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: string[] = [];
  let line = '';
  let lineY: number | null = null;
  let previousEnd = 0;
  for (const run of runs) {
    if (lineY === null || run.y - lineY > LINE_TOLERANCE_UNITS) {
      if (line !== '') lines.push(line);
      line = run.text;
      lineY = run.y;
    } else {
      line += (run.x - previousEnd > SPACE_GAP_UNITS ? ' ' : '') + run.text;
    }
    previousEnd = run.x + run.w / POINTS_PER_UNIT;
  }
  if (line !== '') lines.push(line);
  return lines.join('\n').trim();
}

interface PositionedRun {
  x: number;
  y: number;
  w: number;
  text: string;
}

/** Decode one pdf2json text item; null when it carries no characters. */
function toRun(item: Text): PositionedRun | null {
  const text = (item.R ?? [])
    .map((run) => decodeRunText(run.T))
    .join('')
    .replace(/\s+/g, ' ');
  if (text.trim() === '') return null;
  return { x: item.x, y: item.y, w: item.w, text };
}

/** pdf2json percent-encodes run text; a malformed escape must not throw. */
function decodeRunText(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
