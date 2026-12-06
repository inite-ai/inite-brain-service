/**
 * The three arms. Each serves advice before a task and observes the
 * outcome after it; the runner and the solver are the same for all three.
 *
 *  - stateless: serves nothing.
 *  - raw-rag: every record (task + outcome + step notes + lesson) kept as
 *    plain text, verified or not, top-k by lexical cosine within the
 *    agent role, no floor. Filtering by role makes it a STRONGER
 *    baseline, on purpose: #1059's literature risk is that plain
 *    baselines tie, and a weak baseline would hide that.
 *  - strategies: the #1059 contract through `ExperienceMemory`
 *    (record → distill → recall → rate).
 */
import { similarity, vectorize } from './lexical';
import { renderStrategyLine } from './strategy-adapter';
import type {
  AdviceLine,
  ArmName,
  ExperienceMemory,
  MemoryArm,
  RecordExperienceInput,
  TaskView,
} from './types';

export class StatelessArm implements MemoryArm {
  readonly name: ArmName = 'stateless';
  serve(): Promise<AdviceLine[]> {
    return Promise.resolve([]);
  }
  observe(): Promise<void> {
    return Promise.resolve();
  }
  observeReport(): Promise<void> {
    return Promise.resolve();
  }
}

/** The plain-text form of a record, as a RAG store would index and serve it. */
export function recordText(r: RecordExperienceInput): string {
  const steps = (r.steps ?? []).map((s) => s.note ?? s.tool).join('; ');
  return (
    `Past task: ${r.task} Outcome: ${r.outcome} (verified by ${r.verified.by}).` +
    (steps !== '' ? ` Notes: ${steps}.` : '') +
    (r.lesson !== undefined ? ` Lesson: ${r.lesson}.` : '')
  );
}

interface RagRow {
  ref: string;
  agentRole: string;
  text: string;
  vec: number[];
}

export class RawRagArm implements MemoryArm {
  readonly name: ArmName = 'raw-rag';
  private readonly rows: RagRow[] = [];
  constructor(private readonly k: number) {}

  serve(task: TaskView): Promise<AdviceLine[]> {
    const q = vectorize(task.text);
    const lines = this.rows
      .filter((r) => r.agentRole === task.agentRole)
      .map((r, i) => ({ r, i, sim: similarity(q, r.vec) }))
      // Newer first on a tie: the recency a plain store would break ties with.
      .sort((a, b) => b.sim - a.sim || b.i - a.i)
      .slice(0, this.k)
      .map(({ r }) => ({ text: r.text, ref: r.ref }));
    return Promise.resolve(lines);
  }

  observe(record: RecordExperienceInput): Promise<void> {
    this.add(record);
    return Promise.resolve();
  }

  observeReport(record: RecordExperienceInput): Promise<void> {
    this.add(record);
    return Promise.resolve();
  }

  private add(record: RecordExperienceInput): void {
    const text = recordText(record);
    this.rows.push({
      ref: `raw-${this.rows.length + 1}`,
      agentRole: record.agentRole,
      text,
      vec: vectorize(text),
    });
  }
}

export class StrategiesArm implements MemoryArm {
  readonly name: ArmName = 'strategies';
  constructor(
    private readonly memory: ExperienceMemory,
    /** Distill after every N observed records (the dreams cadence, compressed). */
    private readonly distillEvery: number,
  ) {}
  private observed = 0;

  async serve(task: TaskView): Promise<AdviceLine[]> {
    const { strategies } = await this.memory.recallStrategies({
      task: task.text,
      agentRole: task.agentRole,
    });
    return strategies.map((s) => ({ text: renderStrategyLine(s), ref: s.strategyId }));
  }

  async observe(
    record: RecordExperienceInput,
    _served: AdviceLine[],
    appliedRef: string | null,
  ): Promise<void> {
    const { experienceId } = await this.memory.recordExperience(record);
    // Feedback only for the strategy whose advice the solver acted on.
    if (appliedRef !== null) {
      await this.memory.rateStrategy({
        strategyId: appliedRef,
        helpful: record.outcome === 'success',
        experienceId,
      });
    }
    await this.tick();
  }

  async observeReport(record: RecordExperienceInput): Promise<void> {
    await this.memory.recordExperience(record);
    await this.tick();
  }

  private async tick(): Promise<void> {
    this.observed += 1;
    if (this.observed % this.distillEvery === 0) await this.memory.distill();
  }
}
