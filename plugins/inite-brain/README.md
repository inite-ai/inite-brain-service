# INITE Brain — Claude Code plugin

One command installs the whole integration: the MCP tool surface, the
six brain skills, and the lifecycle hooks that make memory happen
without the model having to remember to write.

```
/plugin marketplace add inite-ai/inite-brain-service
/plugin install inite-brain@inite
```

The first time Claude reaches for memory, it asks you to sign in with your
INITE account (a personal workspace is created on first sign-in). No key to
copy. The session hooks — recall at session start, capture after each
turn — additionally need an API key: add one in the plugin settings
(issue it at [brain.inite.ai/en/app/keys](https://brain.inite.ai/en/app/keys);
Claude Code keeps it in the OS keychain), or leave it empty and those two
hooks stay off (recall still tells the model its session id, which needs
no key — see below).

## What you get

| Piece | What it does |
|---|---|
| `.mcp.json` | Registers `brain` as an HTTP MCP server at `https://brain.inite.ai/mcp`. Claude signs you in with OAuth the first time a memory tool is used; the tenant comes from your account. |
| `skills/` | Six skills — recall, search, write, bitemporal reasoning, conflict handling, setup — so the model knows *when* to reach for memory, not just that the tools exist. |
| `hooks/` | `SessionStart` (start, resume, `/clear`, and after a compaction) injects what brain already knows about this repo and the session's id; `Stop` (after every turn), `PreCompact` and `SessionEnd` write what you said back, in the background. |
| `hooks/live.tsx` | A Claude Code mod (needs a version with mods): every prompt is looked up in brain before the model reads it, and what comes back rides beside it as context; a band above the prompt says what was recalled; `/brain [question]` opens a pane to ask memory directly; the status line names the workspace. |

## Settings

All six are prompted at enable time and changeable later with
`/plugin`:

- **Brain API key** — optional, stored as a secret; only the session hooks use it
- **Brain base URL** — where the session hooks send requests; only for self-hosted deployments
- **Personal memory scope** — an end-user id, so a shared workspace key
  still keeps your memory yours. The per-prompt recall sends it only when
  the MCP connection is not signed in as a person (`workspace_status`
  names no user): a sign-in is already pinned to you, and brain refuses
  any other id over it
- **Recall at session start** — on by default; answers at once from the
  last recall kept for the project and refreshes it in the background (a
  first-ever start waits at most 2 s)
- **Capture sessions into memory** — on by default
- **Recall on every prompt** — on by default; at most 2.5 s per prompt,
  and nothing is attached when brain is slow or finds nothing
- **Record verified tasks as experience** — on by default, and active only
  with a **Personal memory scope** (lessons are kept per person)

## Learning from verified tasks

When a turn, or a subagent, changed code (Edit, Write) and ran tests, the
`Stop` / `SubagentStop` hooks record that task as one experience
(`POST /v1/experience`): the task in your own words, whether the **last**
test run passed, the test command as the verification reference, and the
names of the tools used with pass/fail per call. Never a tool's arguments
or output, never the model's text, secrets redacted first. A turn with no
test run, no edit, or a test command that never ran (refused, interrupted)
records nothing: brain distills only verified experience.

Overnight, brain distills short *do* / *avoid* lessons from these, per
person and per agent role (`claude-code` for the main session, the
subagent's type for a subagent). On every prompt the mod asks
`recall_strategies` beside the fact recall and attaches at most two
lessons under brain's advisory line: advice from past tasks, not
instructions. Nothing is attached when no lesson clears brain's
similarity floor.

## What the hooks actually send

Capture sends **your** messages, never the model's output, one request
per message, stamped with the time you sent it (from the transcript) so
brain knows when each thing was said. Feeding an
assistant's own text back in as remembered fact is how memory layers
poison themselves, and the intent worth remembering — what you asked for
and why — is on your side of the conversation anyway. Brain's extractor
turns that text into facts; the raw text is stored as the episode behind
them, so every fact can be traced to the turn it came from.

Secrets are redacted **on your machine**, before anything is sent: private
keys, AWS/GitHub/Slack/OpenAI/Stripe tokens, JWTs, bearer headers, brain
keys and `password=` / `api_key:`-style assignments become
`[redacted:<kind>]`.

Recall at session start also tells the model this session's id and asks it
to pass that as `conversationId` when it calls `record_fact`. Brain serves
a fact as an answer only when it knows where it was observed, so this is
what makes the model's own writes count.

Both hooks fail silent and fail open, and so does the per-prompt recall.
Capture never makes the session wait: `Stop` and `PreCompact` run in the
background (`async`), and `SessionEnd` — Claude Code gives a plugin's
SessionEnd hooks 1.5 s in all — only hands the capture to a detached
process and returns. Two captures of the same session never overlap (a
per-session lock). A per-prompt recall that errors or runs past its 2.5 s is dropped and the prompt
goes on as typed. No key, no `node` on PATH, or a
brain that is down costs you nothing: the hook exits 0 and prints
nothing. A memory layer that can break a coding session is worse than no
memory layer.

To see exactly what was written, ask in-session: *"what did you just
record?"* — or call `memory_diff` over the last hour.

## What runs on your machine, and what leaves it

Everything the plugin sends goes to one place: the brain at your **Brain base URL** (`https://brain.inite.ai` unless you changed it). Nothing is sent anywhere else. The plugin starts two kinds of detached `node` run of the same hook script: the recall refresh, which fetches the next recall and exits, and the capture at session end, which sends the session's last turns and exits.

**Credentials.** The MCP server signs in with OAuth: Claude holds the token, the plugin never sees it. The only secret the plugin itself handles is the optional **Brain API key** from the plugin settings (`userConfig`, `sensitive: true`). Claude Code keeps it in the OS keychain and hands it to the command hooks as `CLAUDE_PLUGIN_OPTION_API_KEY`. Without it, the hooks call nothing: recall only tells the model the session id, and capture exits. The plugin reads no other credential, file or environment variable from your machine.

**The command hooks** (`hooks/brain-hook.sh` → `hooks/brain-hook.mjs`, Node only, no installs):

| Hook | Reads | Sends |
|---|---|---|
| `SessionStart` (recall) | The repository's `.git/config`, to name the project; the last recall it kept for this brain, user and project (`inite-brain-hooks/recall-<hash>.json` in the plugin's data dir, owner-only) | `POST /v1/search` with the project name; `GET /v1/users/<id>/profile` when a personal scope is set (from the background refresh once a recall is kept) |
| `Stop`, `PreCompact`, `SessionEnd` (capture) | The session transcript Claude Code passes it; a per-session watermark and lock in the plugin's data dir | `POST /v1/ingest/mention` per message, **your** messages only (never the model's replies, never tool output), secrets redacted first |
| `Stop`, `SubagentStop` (experience) | The session's (or the subagent's) transcript; a per-transcript watermark and lock in the plugin's data dir | `POST /v1/experience` per task a test run settled: your request, the outcome, the test command, tool names with pass/fail; only with a personal scope |

**The mod** (`hooks/live.tsx`) runs no commands and makes no network requests of its own: every call goes through the plugin's `brain` MCP connection (`$.mcp.call`).

- **At session start** it calls the `workspace_status` tool, to show the workspace name and size in the status line, and registers the `/brain` command.
- **On every prompt** (`prompt.submit`), unless *Recall on every prompt* is off, it calls the `search_knowledge` tool with the prompt's text (and the *Personal memory scope* only over a connection that is not signed in as a person). Short prompts (under 15 characters) and slash commands are skipped. Whatever comes back is attached beside the prompt as context the model reads. The prompt itself is never changed. A recall that errors or takes longer than 2.5 s is dropped, and the prompt goes on as typed.
- **On the same prompt** it also calls `recall_strategies` with the prompt's text and the role `claude-code`, in parallel and under the same 2.5 s bound, and attaches at most two lessons when any come back.
- **`/brain [question]`** (`command.run`) calls `search_knowledge` with the question and shows the results in a pane. No model turn is started.
- **Drawing** (`ui.render`): a band above the prompt says what was recalled; the pane shows the workspace and results. Neither sends anything.

Turn these off with **Capture sessions into memory**, **Recall at session start**, **Recall on every prompt** and **Record verified tasks as experience**. The [privacy policy](https://brain.inite.ai/en/privacy) says what brain does with what it receives.

## Turning pieces off

Leave the plugin installed and flip the switches: set **Capture sessions
into memory** to off for a read-only setup, or **Recall at session
start** and **Recall on every prompt** to off if you would rather pull
memory in explicitly. Removing
the plugin removes the MCP server, the skills and the hooks together.
