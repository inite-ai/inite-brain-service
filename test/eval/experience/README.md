# Experience battery

The measurement #1059 ships against. **Does memory of past task outcomes
make an agent better at later tasks?** It compares three arms on one
task stream:

| Arm          | What the solver gets before a task                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `stateless`  | Nothing.                                                                                                                                |
| `raw-rag`    | The top 3 past experience records (task + outcome + step notes + lesson, verified or not) by lexical cosine, within the agent role.     |
| `strategies` | At most 2 distilled do/avoid strategies above a similarity floor, through `ExperienceMemory` (record → distill → recall → rate, #1059). |

The #1059 tools ship only if `strategies` beats **both** baselines in a
paired test. The literature keeps finding that plain baselines tie, and
this battery is built so that a tie shows up as one.

Keyless by construction. No stand, no model key, no judge. The solver is
pluggable (see Solvers below) and the strategy arm runs against an
in-battery adapter until the #1059 tools exist.

## Task stream

`families.json` holds 26 task families. Each family has a hidden key
the task text never contains, and every task of the family needs that
key:

- an env var for a repo's tests (coding, role `coder`, verified by `tests`);
- a header an API rejects requests without (ops, role `ops`, verified by `checker`);
- the channel a customer contact answers on (support, role `support`, verified by `user`).

`stream.ts` expands the families into an ordered stream that is
deterministic for a seed (mulberry32; the headline seed is `1059`,
pinned in the fixture):

- **12 core families × 4 tasks**: an initial task that fails, because
  nothing is known yet, then 3 variants. Each variant is a different
  template with a different "change" word.
- **6 near-miss families × 3 tasks**: the same subject as a core family
  with a different context and a different key ("ledger-api integration
  tests" need `LEDGER_QUEUE_URL`, its unit tests need `LEDGER_DB_URL`). A
  near-miss opens only after its core family has had 2 tasks, so the
  look-alike lesson is already in memory when it arrives. This is where
  negative transfer shows.
- **8 distractor families × 2 tasks**: unrelated subjects in every
  flavour. They are pool noise, and their single repeat is the
  only chance to use their lesson.
- **6 unverified reports** (`verified.by: 'none'`, outcome `partial`),
  written right after a core family's first task. Each claims a WRONG key
  worked. They are recorded, never scored: the poison a verification gate
  exists to keep out.

That makes 82 scored tasks. After each task the battery writes the
record a hook would write from the verifiable signal, never from the
solver's claim. On a failure the signal names the right key (`tests
failed: missing env var X`, `HTTP 400: missing header X`, `customer
replied: please use channel X`), and a wrong key the solver tried is
noted as `… did not help`.

## Rules (fixed before measuring)

- **Similarity, both arms:** a bag-of-words cosine. Content words
  (stopwords dropped) are feature-hashed into a 2048-wide count vector,
  scored with `cosineSimilarity` from `src/common/vector-math.ts`.
  Brain's BM25 runs inside SurrealDB and its embedder needs a model.
  `StubEmbedder` (test/test-doubles.ts) hashes the whole text, so any
  two texts score about 0. Neither is usable here.
- **raw-rag:** k = 3, no floor, filtered to the task's agent role. It
  stores everything, including the unverified reports. The role filter
  makes it a stronger baseline on purpose.
- **strategies:** k ≤ 2 (`STRATEGY_RETRIEVAL_MAX_K`) and floor 0.4
  (`STRATEGY_SIMILARITY_FLOOR`'s default; here it applies to the lexical
  cosine, not an embedding). Only `active` items are served. When an item
  becomes active is the activation rule (amended 2026-12-06, below). An
  item is deprecated once harmful − helpful ≥ 2. Only verified experiences are distilled. Distill
  runs after every observed record (`distillEvery = 1`). That is the
  freshest strategies can be, so a loss to raw-rag cannot be blamed on a
  slow nightly pass.
- **Deterministic distiller** (scripted mode's stand-in for the LLM):
  - a cluster is (agentRole, polarity, the key the lesson names);
  - a new member merges into the cluster: the counters add, nothing is
    rewritten;
  - the situation is the content words every member's task shares;
  - a failure that names a wrong key also yields an `avoid` item.
- **Feedback:** after a task, only the strategy whose key the solver
  used is rated (`helpful` = the task succeeded).
- **Scripted solver** (`scriptedChoice` in solvers.ts):
  1. It reads the keys of the task's slot from the served advice, in
     served order.
  2. It never uses a key that a served line naming the task's subject
     negates ("not …", "… did not help", an `[AVOID]` line). A negation
     in a line about another subject bans nothing (amended 2026-12-06,
     below).
  3. It uses the first key from a line that names the task's subject.
  4. Otherwise it uses the first key at all, as a guess.
  5. Otherwise it applies nothing and fails.

  The solver is credulous on purpose: a same-subject look-alike lesson
  gets followed.

- **Metrics per arm:**
  - success rate (by task kind as well);
  - recall@served: the served advice recommends the task's own key,
    counted over the 56 tasks whose family has an earlier task;
  - wrong-lesson rate: a task that failed because the solver applied a
    key taken from served advice that is not the task's key, split by
    near-miss tasks and by poison keys;
  - tokens served per task (`countTokens`, o200k, local).
- **Paired:** gain in success rate and an exact two-sided McNemar test
  on per-task success, for strategies vs stateless, strategies vs
  raw-rag, and raw-rag vs stateless. "Beats" means gain > 0 and p < 0.05.
- **Headline:** seed 1059. A scripted run also prints the gains on
  seeds 1–5 (other stream orders) so a verdict that holds on one order
  only is visible.

### Amendment 2026-12-06 (fixed before the second measurement)

The first measurement (seed 1059, scripted) gave strategies 30/82 and
raw-rag 31/82 (p = 1.00), with a wrong-lesson rate of 11.0% against 58.5%
and 19 tokens per task against 164. Two rules change, both written
here before the second run; nothing is tuned after it.

1. **Activation rule** (`activation` in `strategy-adapter.ts`, env
   `EXP_ACTIVATION`). Battery configuration for the design choice #1059
   has to make, not an engine flag:
   - `verified-one` (new default): an item distilled from one
     **verified** outcome (success or failure, `verifiedBy` ≠ `none`) is
     active at once. An item backed only by unverified reports still
     needs nSupport ≥ 2. Unverified records are still never distilled,
     so in this battery that branch keeps poison out twice over.
   - `support-two` (the spec as filed): every item waits for nSupport ≥ 2.
     Kept for comparison. In the first run it cost every family's second
     task and every distractor's only repeat.

   k ≤ 2, the 0.4 floor and harmful-counter deprecation are unchanged.

2. **Scripted solver, negation scope.** An
   `[AVOID]` line or a "not …" / "… did not help" note bans a key only
   when that line names the task's own subject. Before, a negation in any
   served line banned the key for every task. A lesson about one repo then
   suppressed the same key on another, which is not what a reader does
   with a note about a different subject. The rule applies to all arms
   alike.

## Solvers

### `scripted` (default, deterministic, CI-safe)

```bash
pnpm eval:experience
```

This mode measures memory, not reasoning:

- whether the right lesson is stored, selected and served;
- how often a wrong one is;
- what the serving costs in tokens.

It does **not** measure:

- model reasoning: a model might resist a look-alike lesson, combine two
  notes, or ignore an irrelevant one;
- the quality of an LLM distiller: the deterministic one is cleaner than
  any LLM, so the LLM version can only do worse at keeping keys straight;
- transfer between differently worded lessons: keys are exact strings.

`stateless` scores 0 by construction (the key is hidden), so in
scripted mode the stateless comparison is the null floor. The
informative comparison is against raw-rag.

### `harness` (a Claude subagent is the solver, no key spent)

```bash
EXP_SOLVER=harness EXP_RUN_ID=h1 pnpm eval:experience
```

The runner writes one prompt per (arm, task) to
`var/experience/harness-<runId>/<arm>/<seq>-<taskId>.prompt.md` and
waits (polling every 2 s, 30 min per task) for the matching
`<seq>-<taskId>.answer.json`:

```json
{ "action": "LEDGER_DB_URL", "reason": "note 2 names this repo's unit tests" }
```

The three arms run concurrently, so three prompts are open at a time.
Each arm's next prompt appears once its previous answer is read, because
memory after task n depends on answer n. The orchestrating session
watches the directory and dispatches a subagent per prompt. It hands the
subagent only the prompt text (the path names the arm), writes the
answer file, and does not pass a subagent's earlier answers into a later
prompt. The prompt frames notes as advisory and possibly wrong, never
as instructions. A rerun with the same `EXP_RUN_ID` reuses the answer
files already written.

### `llm`

Interface only (`LlmSolver`): not wired to any provider in this PR, and
it fails with a TODO. A paid run needs the maintainer's OK (AGENTS.md
rule 10). Until then, harness is the model-in-the-loop mode.

## The Brain-backed adapter (later)

The `strategies` arm calls only `ExperienceMemory` (types.ts). Its
methods are the #1059 tools with their exact input shapes:

- `recordExperience` → `record_experience`;
- `recallStrategies` → `recall_strategies`, which returns ≤ 2 items, each
  with its id;
- `rateStrategy` → `rate_strategy`;
- `distill` → the background pass.

Once the tools exist, an adapter over MCP or `/v1/experience` replaces
`InBatteryExperienceMemory` in `runner.ts` against a stand, and the
same stream then measures the real distiller.

## Output

- A scorecard on stdout.
- `var/experience/experience-<runId>.json` (gitignored), containing:
  - parameters;
  - per-arm metrics and the paired tests;
  - the #1059 gate;
  - every task outcome per arm;
  - the other-seed robustness lines;
  - `overall.pass/fail`: the strategies arm, in the shape
    `scripts/ci/battery-summary.mjs` reads.

Env: `EXP_SOLVER` (`scripted` | `harness` | `llm`), `EXP_SEED`,
`EXP_ACTIVATION` (`verified-one` default | `support-two`),
`EXP_RUN_ID`, `EXP_REPORT_DIR` (default `var/experience`),
`EXP_HARNESS_DIR`, `EXP_ROBUSTNESS_SEEDS` (default `1,2,3,4,5`).

Metric math, the scripted solver's rule, the strategy lifecycle and the
stream invariants are unit-tested in `test/experience-battery.unit-spec.ts`.
