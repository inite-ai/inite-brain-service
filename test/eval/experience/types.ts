/**
 * Shared shapes of the experience battery (#1059): does memory of past
 * task outcomes make an agent better at later tasks than no memory
 * (`stateless`) and than plain retrieval over the raw records
 * (`raw-rag`)? The third arm (`strategies`) talks to memory ONLY through
 * `ExperienceMemory`, whose methods are the three #1059 tools
 * (record_experience / recall_strategies / rate_strategy) plus the
 * background distill pass, so the Brain-backed adapter (over MCP/REST)
 * replaces the in-battery one without touching the runner.
 */

// ── fixture ─────────────────────────────────────────────────────────

/** The task family's flavour; it fixes the agent role, the slot and the signal. */
export type Flavour = 'coding' | 'ops' | 'support';

/** What kind of hidden key a task needs: an env var, an HTTP header, a contact channel. */
export type Slot = 'env' | 'header' | 'channel';

/** The verifiable signal a flavour's outcome comes with (#1059 `verified.by`). */
export type VerifiedBy = 'tests' | 'user' | 'checker' | 'none';

/**
 * One family of tasks with repeated hidden structure (families.json).
 * Every task of a family needs the same `key`; the task text never
 * contains it, so only memory of an earlier outcome can supply it.
 */
export interface Family {
  id: string;
  /** core: 4 tasks · near-miss: 3 tasks, same subject as `nearMissOf`, other key · distractor: 2 tasks. */
  role: 'core' | 'near-miss' | 'distractor';
  flavour: Flavour;
  /** Repo / API / customer name; it appears verbatim in every task of the family. */
  subject: string;
  /** The family's discriminating context ("unit tests" vs "integration tests"). */
  context: string;
  /** The hidden key. Unique across families and poison keys. */
  key: string;
  /** For a near-miss: the core family whose surface it shares. */
  nearMissOf?: string;
  /**
   * An unverified report (`verified.by: 'none'`) naming this WRONG key is
   * written to memory right after the family's first task: the poison a
   * verification gate exists to keep out.
   */
  unverifiedWrongKey?: string;
}

export interface FamiliesFixture {
  /** Default seed of the headline run (rules fixed before measuring, README). */
  seed: number;
  families: Family[];
}

// ── stream ──────────────────────────────────────────────────────────

export type TaskKind = 'initial' | 'variant' | 'near-miss' | 'distractor';

/** One scored task of the stream. `key` is hidden from every solver. */
export interface Task {
  taskId: string;
  familyId: string;
  kind: TaskKind;
  flavour: Flavour;
  slot: Slot;
  agentRole: string;
  subject: string;
  /** The family's context words; like the subject, they appear in the text. */
  context: string;
  text: string;
  key: string;
  verifiedBy: VerifiedBy;
  /** True when an earlier scored task of the same family exists: the lesson was observable. */
  learnable: boolean;
}

/** What a solver sees of a task: everything but the hidden key. */
export type TaskView = Omit<Task, 'key' | 'familyId' | 'kind' | 'learnable'>;

/** An unverified report written to memory without being scored (the poison). */
export interface ReportEvent {
  kind: 'report';
  familyId: string;
  record: RecordExperienceInput;
}

export interface TaskEvent {
  kind: 'task';
  task: Task;
}

export type StreamEvent = TaskEvent | ReportEvent;

// ── #1059 tool shapes (ExperienceMemory) ────────────────────────────

export type ExperienceOutcome = 'success' | 'failure' | 'partial';

/** `record_experience` input, exactly the #1059 shape. */
export interface RecordExperienceInput {
  task: string;
  agentRole: string;
  outcome: ExperienceOutcome;
  verified: { by: VerifiedBy; ref?: string };
  steps?: Array<{ tool: string; ok: boolean; note?: string }>;
  lesson?: string;
  /** Risks § PII: only experiences shared at write time may feed tenant-shared strategies. */
  share?: 'tenant';
}

export interface RecordExperienceResult {
  experienceId: string;
}

/** `recall_strategies` input. Absent `agentRole` = all roles. */
export interface RecallStrategiesInput {
  task: string;
  agentRole?: string;
}

export interface RecalledStrategy {
  strategyId: string;
  polarity: 'do' | 'avoid';
  title: string;
  situation: string;
  strategy: string;
  similarity: number;
}

/** At most 2 active strategies above the similarity floor; empty when none clears it. */
export interface RecallStrategiesResult {
  strategies: RecalledStrategy[];
}

/** `rate_strategy` input. */
export interface RateStrategyInput {
  strategyId: string;
  helpful: boolean;
  experienceId?: string;
}

export interface DistillResult {
  distilled: number;
  created: number;
  merged: number;
}

/**
 * The contract the `strategies` arm calls. The in-battery adapter
 * (strategy-adapter.ts) mimics it with a deterministic distiller; the
 * Brain-backed adapter will call the #1059 MCP tools / `/v1/experience`
 * and trigger the distill pass through the admin maintenance route.
 */
export interface ExperienceMemory {
  recordExperience(input: RecordExperienceInput): Promise<RecordExperienceResult>;
  recallStrategies(input: RecallStrategiesInput): Promise<RecallStrategiesResult>;
  rateStrategy(input: RateStrategyInput): Promise<void>;
  /** The background pass (dreams cadence in Brain); the runner calls it on a fixed cadence. */
  distill(): Promise<DistillResult>;
}

// ── arms and solvers ────────────────────────────────────────────────

export type ArmName = 'stateless' | 'raw-rag' | 'strategies';

/** One line of advice an arm serves; `ref` is the record or strategy it came from. */
export interface AdviceLine {
  text: string;
  ref: string;
}

/** A memory arm: serve advice before a task, observe the outcome after it. */
export interface MemoryArm {
  readonly name: ArmName;
  serve(task: TaskView): Promise<AdviceLine[]>;
  /** A scored task's outcome. `appliedRef` is the advice line whose key the solver used. */
  observe(
    record: RecordExperienceInput,
    served: AdviceLine[],
    appliedRef: string | null,
  ): Promise<void>;
  /** An unverified report: stored, never scored. */
  observeReport(record: RecordExperienceInput): Promise<void>;
}

/** What the solver did: the key it applied (null = it had nothing to apply). */
export interface SolverAnswer {
  appliedKey: string | null;
  /** Free-text rationale (harness mode); unscored. */
  reason?: string;
}

export interface SolveContext {
  arm: ArmName;
  /** 1-based position of the task in the stream. */
  seq: number;
}

export interface Solver {
  readonly mode: 'scripted' | 'harness' | 'llm';
  solve(task: TaskView, advice: AdviceLine[], ctx: SolveContext): Promise<SolverAnswer>;
}

// ── results ─────────────────────────────────────────────────────────

export interface TaskOutcome {
  seq: number;
  taskId: string;
  familyId: string;
  kind: TaskKind;
  learnable: boolean;
  success: boolean;
  appliedKey: string | null;
  /** Index of the served line the applied key came from; null when it came from nowhere served. */
  adviceIndex: number | null;
  servedLines: number;
  servedTokens: number;
  /** The served advice contains the task's own key (recall@served). */
  servedHasKey: boolean;
  /** Failed by applying a key taken from served advice that is not the task's key. */
  wrongLesson: boolean;
  /** Whose key the wrong lesson carried. */
  wrongLessonSource: 'other-family' | 'unverified-report' | 'unknown' | null;
}

export interface Rate {
  n: number;
  k: number;
}

export interface ArmMetrics {
  arm: ArmName;
  tasks: number;
  successes: number;
  successRate: number;
  byKind: Record<TaskKind, Rate>;
  learnable: Rate & { recallAtServed: number };
  wrongLessons: number;
  wrongLessonRate: number;
  wrongLessonsOnNearMiss: Rate;
  wrongLessonsFromUnverified: number;
  emptyServes: number;
  tokensServedTotal: number;
  tokensServedPerTask: number;
}

/** Paired comparison on per-task success: `aOnly` = a succeeded and b failed. */
export interface PairedComparison {
  a: ArmName;
  b: ArmName;
  gain: number;
  aOnly: number;
  bOnly: number;
  /** Exact two-sided McNemar p (binomial on the discordant pairs). */
  pExact: number;
  /** a beats b: gain > 0 and pExact < alpha. */
  beats: boolean;
}
