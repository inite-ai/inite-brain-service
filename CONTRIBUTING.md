# Contributing to INITE Brain Service

Thanks for opening this file — that's already 90% of the battle. This is a
working production service, not a hobby project, so the bar for changes is
"would I sign off on this PR if I'd never met you?" Here's what that means
concretely.

## Working with an AI agent

[AGENTS.md](AGENTS.md) is the source of truth for AI coding agents — and a
good map for humans: the exact CI gate commands, the zones (green / yellow /
red — red needs an approved issue before code), where to add an MCP tool,
REST route, migration or extraction lane, and the idea → PR loop. In Claude
Code, `/contribute` runs that loop; `/spec-idea` files an idea without code.
[Open in Codespaces](https://codespaces.new/inite-ai/inite-brain-service) for
a ready environment. Where this file and AGENTS.md disagree on a command,
AGENTS.md matches CI — please fix this one.

## Before you start

- **New here?** Browse [`good first issue`](https://github.com/inite-ai/inite-brain-service/issues?q=is%3Aopen+label%3A%22good+first+issue%22)
  and skim the [Code of Conduct](CODE_OF_CONDUCT.md). PRs of any size are welcome.
- **Read the README** — § Why Brain, then the [architecture](docs/architecture.md)
  and [bitemporal](docs/bitemporal-semantics.md) docs. Brain is a _system of
  insight, not a system of record_. Understanding that distinction prevents 90%
  of "why did you reject my PR" exchanges.
- **Read the operator playbook** in `docs/operator-playbook.md`. The runbook
  is the lens through which prod issues get triaged; new features that
  break troubleshooting flows aren't free.
- **Skim the migrations** in `src/db/migrations/`. Numbered, append-only,
  every change to schema lands as a new file. They're a real-time diary of
  what we've shipped.
- **Look at the recent commit log**. Commit messages explain the _why_ —
  they're the closest thing this repo has to ADRs.

## Setting up locally

```bash
# Clone + install
git clone git@github.com:inite-ai/inite-brain-service.git
cd inite-brain-service
pnpm install --frozen-lockfile

# Bring up SurrealDB
docker compose up -d surrealdb

# Copy + fill env (you need OPENAI_API_KEY for ingest/search)
cp .env.example .env
$EDITOR .env

# Run
pnpm start:dev
```

If something breaks at setup, **file an issue** — that probably means our
onboarding docs are wrong. Don't suffer in silence.


### The landing app (`brain-landing/`)

`brain-landing` has its own lockfile and installs one shared package,
`@inite/landing`, from GitHub Packages (`brain-landing/.npmrc` names the
registry; `package.json` aliases it to `@inite-ai/landing`). That registry
needs a token even to read, so `pnpm install` in `brain-landing/` works only
with a token that has `read:packages` for the `inite-ai` organisation in your
own `~/.npmrc`:

```
//npm.pkg.github.com/:_authToken=<token>
```

The engine (everything outside `brain-landing/`) needs no token. A pull
request from a fork cannot run the landing's CI job, which reads the token
from a repository secret; a maintainer runs it.

## The four hard bars for a PR

### 1. Tests pass

Local (the same checks CI runs; see the Commands table in
[AGENTS.md](AGENTS.md)):

```bash
pnpm lint:ci          # zero warnings (pnpm lint auto-fixes)
pnpm format:check     # the one people forget (pnpm format fixes it)
pnpm typecheck
pnpm build
pnpm test             # unit suite — no database, no Docker, no API key
pnpm test:socket      # loopback HTTP — no Docker either
```

The end-to-end suites need Docker: they start their own SurrealDB container
via testcontainers (set `SURREALDB_URL` to reuse a running one).

```bash
pnpm test:e2e         # stubbed models; CI runs it in 4 shards
pnpm test:e2e:jobs    # real-Surreal job queue; run it if you touched src/jobs/
```

CI also has a real-LLM quality eval (`pnpm test:eval`, the `quality-eval`
job). It does **not** run on pull requests: it runs nightly against `main`
and on manual dispatch. It enforces per-metric thresholds (overall and per
vertical) and diffs the report against the committed golden
`test/eval/golden-baseline.json`. It spends real money, so don't run it
locally without a maintainer's OK.

### 2. Migrations are append-only

`src/db/migrations/NNNN_description.surql`, numeric order, idempotent
(`IF NOT EXISTS` everywhere). **Never edit a shipped migration** — the
migrator tracks `migrationId` in each tenant's `schema_migrations` table;
once applied, the file is skipped on re-deploy, so an edit never reaches
prod. Add a new numbered file instead, and its checksum line to
`test/golden/migration-checksums.json` (the unit test prints it); an edit
to a shipped file fails that test.

If your migration changes a column type or drops a field, you also need:

- A clear comment at the top of the file explaining the migration semantics
  (search the dir for an example — the existing files all have them).
- A note in the PR description on whether existing rows need backfilling,
  and how. The migrator doesn't backfill — that's a separate one-off
  script or runtime UPDATE inside the same migration.

### 3. No new dependencies without justification

Cold-start budget is tight — BGE-M3 already lugs ~150MB of ONNX, and
`onnxruntime-node` is the reason the Dockerfile is `node:24-slim` and not
`alpine`. A new top-level dep needs:

- A one-sentence reason in the PR description.
- A `pnpm-lock.yaml` diff that shows the actual transitive cost.
- A check that the dep doesn't pull in a native binary that breaks
  glibc / musl assumptions in the runtime image.

Prefer:

- Reimplementing 10-20 lines locally over a new dep that ships 200KB.
- Extending an existing dep's API surface over a "lighter alternative"
  that doubles the dep count.

Transitive deps from a dep we already have are free — that's why
`@opentelemetry/sdk-trace-base` is OK without listing it explicitly.

### 4. Commit messages explain the why

Bad:

> fix bug in dreams cron

Good:

> fix(dreams): cron skipped on leader transition because guard.run held
>
> The DistributedLeaseGuard wraps the body in a leader_lease lock with
> ttl=300s. When the cron tick fired during a leader change (acquire
> takes ~100ms under contention), the new leader saw the lease already
> held by the (now-departed) old leader and returned null. Tightening
> the ttl to 90s lets the failover happen within one cron cycle.

The body should answer "if I bisect to this commit six months from now,
will I understand what I'm looking at?" Phase / iteration tags
(`feat(jobs): Phase J part 2.1 — ...`) are encouraged for multi-commit
feature streams; see existing log for the convention.

Co-author trailers (e.g. `Co-Authored-By: Claude Opus 4.7 (1M context)
<noreply@anthropic.com>`) for AI-assisted commits are welcome and
expected — we keep the trail honest.

## What we don't accept

- **Breaking a contract in one step.** REST and MCP changes are
  additive. To remove a field, route or tool, deprecate it first (OpenAPI
  `deprecated: true` or a "Deprecated" note in the description), keep it
  for at least one minor release, then remove it in a release whose PR
  title carries `!` (`feat(api)!: …`). Schema changes follow
  expand → migrate → contract, because a rollback runs the previous
  release on the new schema. CI enforces both; see AGENTS.md § Evolving
  data and contracts.
- **Re-export shims for removed code.** Delete the import, delete the
  call site, delete the implementation. No `// removed in vN` comments.
- **Feature flags as a way to avoid making a decision.** If the new code
  is right, ship it on. If it's not, don't merge it. (Real A/B operator
  flags for eval-driven rollout are different — those are documented in
  [docs/operations.md](docs/operations.md).)
- **Tests that mock out the part you're testing.** A unit test that
  mocks the conflict resolver to verify the conflict resolver is a
  tautology. Use real internals; the only legitimate mocks are external
  systems (OpenAI, Surreal in pure-unit tests, Cohere).
- **Quality regression without an explicit decision.** If your PR drops
  recall@1 by 2pp but adds a feature, the PR needs an explicit
  justification + a note in the operator playbook that the new feature
  is opt-in. The CI gate will block automatically.

## What we DO welcome

- **New predicates / vertical-specific evaluators.** Brain's core
  vocabulary is seeded from
  `src/ai/predicate-registry-internals/core-seed.ts`; a vertical's own
  predicates ship as a [Domain Pack](docs/domain-packs.md). Adding a
  vertical means a pack PLUS a scenario file under `src/eval/scenarios/`.
- **Alternative embedders.** The `EmbedderProvider` interface in
  `src/ai/embedder/` is the seam. Wire a new provider, set
  `EMBEDDER_PROVIDER=<your-id>`, run the eval to prove it doesn't
  regress.
- **Bug reports with reproducible JSON directories.** The eval harness
  takes `BRAIN_DIRECTORY_JSON=…/your.json`. If you can produce a
  scenario where brain returns the wrong answer, that's a gold input
  for a regression test — open an issue + attach the JSON.
- **Operator runbook gaps.** `docs/operator-playbook.md` is where we
  capture "I had to figure this out the hard way" knowledge. PRs that
  add a missing troubleshooting section are unconditional yes.
- **Type-narrowing PRs.** If you find an `as any` or a `Record<string,
unknown>` that shouldn't be there, tightening it is welcome.

## Building a Domain Pack

Domain Packs extend brain's ontology without forking core — the standard
lives in [docs/domain-packs.md](docs/domain-packs.md).

**Community packs need NO PR to this repo.** A pack is a JSON manifest you
author, validate, optionally sign, and publish to a registry instance —
then any tenant installs it at runtime. The full loop is one command
sequence: see the
[Quickstart in docs/domain-packs.md](docs/domain-packs.md#quickstart-author--validate--sign--publish--install)
(`pnpm pack:init my_pack` scaffolds a valid starter manifest; edit →
`pack:validate` → `pack:sign` → `pack:publish` → `pack:install` → eval).
Beyond predicates, a manifest can ship `seedDocuments` (knowledge ingested
through the document pipeline on install) and `mcpTools` (consented MCP
surface extensions) — both covered in
[docs/domain-packs.md](docs/domain-packs.md).

**First-party packs** (shipped in-repo, like the six industry packs:
`real_estate`, `fintech`, `medical`, `legal`, `insurance`, `hr`) DO go
through a PR, and the recipe is fixed:

1. **TS source of truth** — `src/ai/domain-packs/<id>.pack.ts` exporting a
   `DomainPackManifest` const (see `fintech.pack.ts` for the shape). A
   first-party pack is a complete ontology, not a stub: ≥ 4 namespaced
   predicates with TYPE/ADMIT/VALUE description cards, an
   `extractionProfile` (guidance + few-shot), and `evalFixtures` with fact
   expectations.
2. **Registration** — add the export to `FIRST_PARTY_PACKS` in
   `src/ai/domain-packs/index.ts` (NOT `BUILTIN_PACKS` — builtins seed
   every tenant globally; distributable packs are installed per-tenant).
3. **Committed JSON artifact** — `packs/<id-with-dashes>.pack.json`
   (underscores in the id become dashes in the filename, e.g.
   `real_estate` → `real-estate.pack.json`). Serialize the TS manifest
   with 2-space indent + trailing newline; it must deep-equal the TS
   source.
4. **Tests** — `test/industry-packs.unit-spec.ts` covers every entry in
   `FIRST_PARTY_PACKS` automatically (validity, profile, fixtures,
   not-a-builtin, JSON/TS drift guard), but its `first-party pack
library` block hardcodes the expected sorted id list — add your id
   there. Run `pnpm test -- industry-packs`.

## Releasing

Production moves on a release, not on a merge. A merge to `main` runs CI
only. Versioned releases (the `package.json` version, `CHANGELOG.md`,
GitHub Releases) are cut by release-please from conventional-commit titles;
merging its release PR creates the release, and that run calls
`.github/workflows/deploy-brain.yml`, which ships the image CI tested for
the release commit. Don't edit the changelog by hand.

Rollback is via the workflow's `restart` action against a previous tag
(see `docs/DEPLOY.md` § Rollback).

## License

By contributing, you agree your changes ship under the project's existing
license — **GNU Affero General Public License v3.0 or later** (see
[`LICENSE`](LICENSE)).

In practice that means:

- Your contribution becomes AGPL-3.0 like the rest of the codebase.
- If you fork brain and host the fork for users over a network, you
  must make your modifications available to those users under AGPL-3.0.
- We won't relicense your contribution to a more permissive licence
  without your consent.

If your employer requires a CLA, open an issue — we'll figure out the
right shape together. The default-no-CLA stance is intentional; we'd
rather you stay in copyright control of your patches than build the
legal scaffolding for a corporate handoff that may never come.

## Questions

GitHub Issues and Discussions. No private Slack — public so the next
person Googling the same question can find the answer.
