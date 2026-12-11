<p align="center">
  <a href="https://brain.inite.ai">
    <img src="https://brain.inite.ai/api/og?title=Memory%20with%20context&kind=brand" alt="INITE Brain — memory with context" width="100%">
  </a>
</p>

<h1 align="center">INITE Brain</h1>

<p align="center">
  <b>Memory for AI agents: a bitemporal knowledge graph with provenance, served over MCP and REST.</b>
</p>

<p align="center">
  <a href="https://github.com/inite-ai/inite-brain-service/actions/workflows/ci.yml"><img src="https://github.com/inite-ai/inite-brain-service/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/inite-ai/inite-brain-service/releases/latest"><img src="https://img.shields.io/github/v/release/inite-ai/inite-brain-service?sort=semver&label=release&color=8b5cf6" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg" alt="License: AGPL-3.0-or-later"></a>
  <a href="https://hub.docker.com/r/mikefluff/inite-brain-service"><img src="https://img.shields.io/docker/pulls/mikefluff/inite-brain-service" alt="Docker pulls"></a>
  <a href="https://registry.modelcontextprotocol.io/v0/servers?search=inite-brain"><img src="https://img.shields.io/badge/MCP%20Registry-io.github.inite--ai-ffb938.svg" alt="MCP Registry"></a>
</p>

<p align="center">
  <a href="https://brain.inite.ai">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#connect-an-agent">Connect an agent</a> ·
  <a href="https://brain.inite.ai/en/docs">Docs</a> ·
  <a href="docs/agents-using-brain.md">Agent guide</a>
</p>

Brain keeps what an agent learns between conversations: who and what was
involved, what changed and when, and where each piece came from. It stores the
raw conversation first, reads it into typed facts on a graph, and answers
questions with citations, or declines to answer when nothing supports one.
It is a service, not a library: one database per tenant, scoped keys and GDPR
erasure, reachable from Claude Code, Cursor, Codex or your own code.

## What makes it different

- **Two clocks on every fact.** Each fact records when it was true (valid
  time) and when Brain learned it (knowledge time). "Where did Maria live in
  March, as we knew it in April?" has an exact answer. A new value supersedes
  the old one; a real disagreement is kept as `COMPETING`. Nothing is
  overwritten in place.
- **Raw first, derived second.** Turns and documents are stored verbatim the
  moment they arrive and are searchable at once. Facts, entities, scenes and
  beliefs are derived from them in the background and can be rebuilt. Every
  fact points back to the sentence it came from.
- **Retrieval that reads the question.** Hybrid search (dense, BM25 and graph)
  over facts, verbatim turns and scene summaries. A question that names
  several things, or a period ("two weeks ago", "since Easter"), is split into
  facets and a time window. Your agent can also pass its own plan of the
  question (`queryPlan`) in any language. A cross-encoder reranks the pooled
  evidence.
- **Answers that can be checked.** `synthesize` cites a fact or passage for
  each claim, a verifier checks the support, and strict mode abstains rather
  than guess.
- **Zero model keys, if you like.** In harness mode the server never calls a
  chat model. The connected agent does the reading in batches with its own
  model, and the server runs local `bge-m3` embeddings and a local reranker.
  See [harness mode](docs/agents-using-brain.md#harness-mode).
- **Tenancy and erasure built in.** Each tenant is its own SurrealDB database.
  Personal memory is fenced by `userId`. `forget_entity` deletes every derived
  row (facts, edges, scenes, beliefs, community summaries, cached answers) and
  leaves an HMAC tombstone. Key scopes, ABAC policies and PII controls sit on
  top.
- **Your domain, not a fork.** Domain Packs declare a product's vocabulary,
  value types, lifecycles and extraction guidance per tenant (real estate,
  fintech, medical, legal, insurance, HR, code memory).

## Quick start

Docker with Compose v2, `openssl`, and an OpenAI API key for the default model
configuration. To run with no key at all, see
[harness mode](docs/agents-using-brain.md#harness-mode).

```bash
: "${OPENAI_API_KEY:?export OPENAI_API_KEY first}"
mkdir inite-brain && cd inite-brain
curl -fsSLO https://raw.githubusercontent.com/inite-ai/inite-brain-service/main/docker-compose.quickstart.yml
BRAIN_KEY="brain_$(openssl rand -hex 24)"
KEY_HASH="$(printf %s "$BRAIN_KEY" | openssl dgst -sha256 -r | cut -d' ' -f1)"
cat > .env <<EOF
BRAIN_VERSION=2.23
OPENAI_API_KEY=$OPENAI_API_KEY
BRAIN_API_KEYS='[{"keyHash":"sha256:$KEY_HASH","companyId":"co_demo","scopes":["brain:read","brain:write"]}]'
SURREALDB_PASSWORD=$(openssl rand -hex 24)
SURREALDB_SCOPED_PASS=$(openssl rand -hex 24)
FORGET_HMAC_KEY=$(openssl rand -hex 32)
EOF
docker compose -f docker-compose.quickstart.yml up -d --wait
export BRAIN_URL=http://localhost:3030 BRAIN_KEY
curl "$BRAIN_URL/health"
echo "API key (shown once, only its hash is stored): $BRAIN_KEY"
```

The image is multi-arch (`linux/amd64`, `linux/arm64`). `BRAIN_VERSION` takes
`X.Y` (newest patch) or `vX.Y.Z`. The first start downloads the local ONNX
models into a volume, so the first write can take a few minutes.

**Remember something, then ask about it:**

```bash
curl -X POST "$BRAIN_URL/v1/ingest/mention" -H "Authorization: Bearer $BRAIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "text": "Maria moved to Berlin in June and prefers morning appointments.", "userId": "user_42" }'

curl -X POST "$BRAIN_URL/v1/synthesize" -H "Authorization: Bearer $BRAIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "query": "Where does Maria live, and when did she move?", "userId": "user_42" }'
```

Pass your application's stable user id on both writes and reads. Omit `userId`
on both for tenant-wide memory. A first-person turn ("I moved to Berlin")
lands on the user's own entity.

Already have a structured claim (a CRM field, an event)? Skip extraction with
`POST /v1/ingest/fact`. The response says what the resolver decided:
`INSERTED`, `SUPERSEDED` or `COMPETING`.

**Hosted:** sign in at [brain.inite.ai](https://brain.inite.ai/en/app/keys).
The keys screen shows a key once, with ready-to-paste config for each client.
**From source:** [getting started](docs/getting-started.md).

## Connect an agent

**Claude Code** installs the MCP server, the skills and the session hooks in
one step. Brain injects what it knows about the repo at session start and
writes the session back at the end.

```bash
/plugin marketplace add inite-ai/inite-brain-service
/plugin install inite-brain@inite
```

**Gemini CLI:** `gemini extensions install https://github.com/inite-ai/inite-brain-service`
(reads `BRAIN_API_KEY` from your environment).

**Cursor, VS Code and other remote-MCP clients:** connect to
`https://brain.inite.ai/mcp` with `Authorization: Bearer brain_<key>`.
ChatGPT uses `?tools=chatgpt`, whose connector contract is `search` + `fetch`.
**stdio-only clients** use [`@inite/brain-mcp`](clients/brain-mcp/README.md).
Per-client setup: [docs](https://brain.inite.ai/en/docs/mcp/setup).

| Agent task             | Tools                                                          |
| ---------------------- | -------------------------------------------------------------- |
| Find memory            | `search_knowledge`, `graph_retrieve`, `search_multi_hop`       |
| Answer with citations  | `synthesize`                                                   |
| Catch up after a gap   | `memory_diff`, `get_entity_timeline`                           |
| Record                 | `record_fact` for one claim, `ingest_document` for longer text |
| Inspect disagreement   | `detect_contradiction`, `get_competing_facts`                  |
| Engineering rationale  | `record_decision`, `why`, `recall_decisions`                   |
| Standing rules         | `record_procedure`, `match_procedure`                          |
| What am I connected to | `workspace_status`                                             |

The key's scopes decide which tools are listed. Read the
[agent memory guide](docs/agents-using-brain.md) for the semantics.

**SDK:** [`@inite/brain`](clients/brain-sdk/README.md) (`remember`, `answer`,
Vercel AI SDK tools, a LangGraph-shaped store).
[`@inite/brain-memory-tool`](clients/brain-memory-tool/README.md) is a drop-in
backend for Anthropic's memory tool.

## How it works

```mermaid
flowchart LR
  input["MCP / REST<br/>turns · documents · facts"]
  raw[("Raw substrate<br/>episodes · documents · evidence")]
  derive["Background reading<br/>extraction · entity resolution · fact resolution · scenes"]
  memory[("Graph on SurrealDB<br/>facts · entities · edges · scenes · beliefs")]
  read["Read path<br/>query plan · hybrid legs · rerank · one evidence budget"]
  answer["Synthesis<br/>cited answer · verifier · abstention"]
  input --> raw --> derive --> memory --> read --> answer
  raw --> read
```

**Write path.** A turn is stored raw in about a second and is searchable
straight away through the episode lanes. Once a conversation goes quiet,
extraction reads it together with what memory already holds about the people
in it, so a fact can supersede the right predecessor. Values are grounded
against the source text. Entity resolution merges identities, and fact
resolution decides whether a new statement is the same, fuller, narrower,
replacing, contradicting or unrelated. Nightly passes build scenes (bounded
events with summaries), promote beliefs and compact what has gone stale.

**Read path.** The question is planned: facets, a resolved period and its
subject, either from the caller's `queryPlan` or from the built-in parser.
Dense, lexical and graph legs run per facet over facts, verbatim turns and
enriched scene summaries. Results are fused, the facet-specific hits are
pinned, and a cross-encoder reranks the pool. An answer read gives the reranker
time to score its whole window. Each line carries its date, so temporal
questions are answered against the timeline rather than guessed.

**Answer.** The generator must cite each claim. A verifier checks that the
cited facts support it, and abstention is calibrated so "I don't know" is a
real outcome.

**Operations.** NestJS on Node 24, SurrealDB 3.x, a SurrealDB-native job queue
with leases, and an optional split into API, worker and model-host processes
(the model host loads local models on demand). OpenTelemetry traces and
Prometheus metrics. Schema changes ship as append-only, checksum-pinned
migrations. See [architecture](docs/architecture.md) and
[operations](docs/operations.md).

## Evaluation

We report what we measure ourselves, under a strict protocol: a binary judge,
our own full-context baseline, paired comparisons on the same prompts and a
held-out split. We do not set our numbers beside other systems'
self-reported scores, which mostly use lenient judges. A single reader run on
a 70-question LongMemEval sample swings by several answers, so a comparison
counts only with repeated reader runs and a majority-of-three judge.
[Protocol](docs/eval-protocol.md) · [methodology](docs/eval-methodology.md).

| Battery                               | What it probes                                                              |
| ------------------------------------- | --------------------------------------------------------------------------- |
| LongMemEval-S                         | Recall, temporal reasoning, updates and abstention over long chat histories |
| LoCoMo                                | Representation quality when the conversation fits in context                |
| BEAM                                  | How quality holds as history scales                                         |
| HaluMem                               | Extraction, updates and hallucination in memory operations                  |
| Memory fitness, state transitions     | Mechanical, judge-free checks of lifecycle behaviour                        |
| Domain-pack and code-memory batteries | Domain extraction, identity and engineering memory                          |

Every PR runs lint, formatting, type checks, build, unit tests with a coverage
ratchet, socket and Docker-based integration suites, and supply-chain checks. Real-model evaluations run nightly or
on demand ([`ci.yml`](.github/workflows/ci.yml)).

## Domain Packs

A pack is a versioned JSON manifest installed per tenant. It declares typed
predicates (value types, cardinality, conflict semantics, decay, PII class),
extraction guidance with fixtures, a memory model (scene schemas, state
lifecycles such as `listed → under_offer → sold`, retention hints) and,
optionally, document indexers and MCP tools. Installation requires explicit
consent for declared media capabilities and tools. Registry versions are
immutable and installs are checksum-pinned.

Library: [`real_estate`](packs/real-estate.pack.json) ·
[`fintech`](packs/fintech.pack.json) · [`medical`](packs/medical.pack.json) ·
[`legal`](packs/legal.pack.json) · [`insurance`](packs/insurance.pack.json) ·
[`hr`](packs/hr.pack.json), plus the built-in
[`code_memory`](src/ai/domain-packs/code-memory.pack.ts) and the source packs
for files, mail, web and chat. Authoring: [Domain Packs standard](docs/domain-packs.md).

## Documents, sources and evidence

- **Documents** go through Source → Indexer → Candidates → resolved facts
  (`POST /v1/ingest/document`). They can be re-indexed after a pack install,
  and external indexers can join over a pull protocol.
  [Document pipeline](docs/document-pipeline.md).
- **Sources:** connect a folder, bucket, site or MCP server and Brain keeps it
  in sync, with each fact carrying the file's revision. For data on a laptop
  or a LAN, use [`@inite/brain-agent`](clients/brain-agent/README.md).
  [Source plane](docs/source-plane.md).
- **Evidence:** files are registered or uploaded, pass a scan hook and are read
  by trusted processors into located fragments that facts can cite. The
  current adapters extract image metadata, PDF text layers and plain text.
  They do no vision or OCR.

## Documentation

[Docs hub](docs/README.md) · [web docs, EN/RU](https://brain.inite.ai/en/docs)

| Task       | Read                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Integrate  | [Getting started](docs/getting-started.md), [API](docs/api.md), [agent guide](docs/agents-using-brain.md), [OpenAPI](docs/openapi.json) |
| Understand | [Architecture](docs/architecture.md), [data model](docs/data-model.md), [bitemporal semantics](docs/bitemporal-semantics.md)            |
| Govern     | [Fact provenance](docs/fact-provenance-api.md), [ABAC](docs/abac.md), [source trust](docs/source-reputation.md)                         |
| Operate    | [Operations](docs/operations.md), [operator playbook](docs/operator-playbook.md), [deployment](docs/DEPLOY.md), [SLOs](docs/slo.md)     |

**Part of the INITE Triad.** Brain verifies the tokens
[INITE Auth](https://github.com/inite-ai/inite-auth-service) issues, as
[INITE Billing](https://github.com/inite-ai/inite-billing-service) does. One
compose file runs all three: [inite-ai/inite-triad](https://github.com/inite-ai/inite-triad).

## Contributing

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/inite-ai/inite-brain-service)

You don't need to be an engineer. Open the repo, start your coding agent and
describe the idea. In Claude Code, `/contribute` writes a short spec, builds
it with tests, runs the gates and opens a PR; `/spec-idea` only files it.
Other agents: "Read AGENTS.md and help me add …".
[AGENTS.md](AGENTS.md) holds the commands, the zones (what needs a maintainer
first) and the idea → PR loop. Human workflow: [CONTRIBUTING.md](CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md).

## License

[AGPL-3.0-or-later](LICENSE).
