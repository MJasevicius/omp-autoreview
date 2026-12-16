<div align="center">

# omp-autoreview

**Auto mode for [omp](https://github.com/can1357/oh-my-pi): a classifier answers the routine approval prompts, and the risky ones still come to you.**

[![test](https://github.com/MJasevicius/omp-autoreview/actions/workflows/test.yml/badge.svg)](https://github.com/MJasevicius/omp-autoreview/actions/workflows/test.yml) [![release](https://img.shields.io/github/v/release/MJasevicius/omp-autoreview)](https://github.com/MJasevicius/omp-autoreview/releases) [![omp](https://img.shields.io/badge/tested%20on-omp%2019.6.1-blue)](https://github.com/can1357/oh-my-pi) [![license](https://img.shields.io/github/license/MJasevicius/omp-autoreview)](LICENSE)

<img src="docs/demo.gif" width="800" alt="omp in always-ask mode: the test run and the edit are approved by the extension without a prompt, then the git commit stops at the approval dialog with auto-review's reason and a plain-language summary above it">

<sub>Tests and the edit run without a prompt. The commit stops at the dialog, with the reason it reached you and a summary of what it does.</sub>

[Install](#install) · [How a prompt is decided](#how-a-prompt-is-decided) · [Subagents](#subagents) · [Commands](#usage) · [Configuration](#configuration)

</div>

An [omp](https://github.com/can1357/oh-my-pi) extension that answers tool approval prompts for you. A classifier model handles the routine prompts, such as reads, builds, tests and local edits. Anything risky, ambiguous or explicitly reserved still goes to the normal approval dialog.

> [!IMPORTANT]
> It only handles prompts omp would show you anyway. It never approves anything omp's own rules block, and it is not a sandbox.

## Why

omp has no built-in equivalent of [Claude Code's auto mode](https://www.anthropic.com/research/claude-code-auto-mode), where routine work runs without a prompt and commits, pushes and destructive actions still need a person.

| | Who decides | When the reviewer is missing or fails |
|---|---|---|
| omp approval modes and allow rules | You by hand, or a tool tier or pattern that approves without anyone judging the call | Not applicable |
| Classifier plugins on the `tool_call` hook | The classifier, under `yolo` mode: the hook runs before omp's approval check and can block a call but not approve it | If the plugin is not loaded, nothing is reviewed. What happens on failure is up to each plugin, and some block the call |
| **omp-autoreview** | The classifier answers omp's own approval prompt. omp keeps a prompting approval mode and your rules | The normal dialog appears: extension not loaded, model unavailable, review timed out or verdict unclear |

The extension can only remove prompts, never add permissions.

Subagents are the exception: omp runs them in `yolo` mode, so they raise no prompts. There the extension uses the `tool_call` hook and fails closed (see [Subagents](#subagents)).

## How a prompt is decided

```mermaid
flowchart TD
    A[omp asks for approval] --> B{Hard rule?}
    B -- "omp rule gave a reason, human-only tool, protected path,<br/>no recorded input, git commit/push, gh pr merge/close, gh release" --> H[Normal dialog]
    B -- no --> C[Classifier reviews the call]
    A -- "you approved a retry of this exact call" --> OK
    C -- allow --> OK[Approved once]
    C -- deny --> D[Denied; agent is told why; listed in /autoreview blocked]
    C -- "ask, 3 denials in a row, 20 in the session" --> H
    C -- "error / timeout" --> H
```

- The classifier sees your messages and the agent's earlier tool calls. By design, it does not see the agent's prose, the descriptions the agent writes for its calls, or any tool output, so it judges what the agent does, not what it says. In long sessions your first message and any message with "don't", "never", "must not" or "stop" stay in view after older messages are dropped.
- Git and `gh` publishing commands are caught in shell commands, in eval code (including argument lists such as `["git", "push"]`) and in the eval `commit` helper. A [remembered preference](#remembering-preferences) can send commits, pushes or `gh` publishing to the classifier instead.
- The policy blocks destroying work, exfiltration, reading credentials, weakening the agent's own oversight, touching shared or production systems, and running untrusted code. A verdict with `critical` risk is never auto-approved.
- After 3 denials in a row, or 20 in a session, the next denial goes to you instead, so the agent can't keep pushing against the policy. The session count restarts once it has reached you.
- A reply that is not valid JSON is retried once. If the model is unavailable, slow or still unparseable, the status line shows `auto-review DEGRADED` and every prompt falls back to you.
- Spawning subagents is reviewed like any other call: the classifier judges each delegated assignment as if the agent were doing it itself.

### When a prompt reaches you

<img src="docs/prompt.png" width="800" alt="The approval dialog for a git commit with the auto-review panel above it: why it reached you, the agent's own description of the call, and a summary written by the classifier model">

While omp's dialog is open, a panel above the editor says why it reached you: the hard rule, the reviewer's risk and reason, the strictness limit, the denial limit or the classifier error. It also shows the description the agent wrote for the call, labelled as the agent's own words. Go by the call in the dialog, not by that description. A moment later the classifier model adds a plain-language summary of what the call does, whether it can be undone and how it relates to your request; it sees only your messages and the agent's calls, and is skipped when it times out or fails. The summary costs one extra model call per prompt that reaches you, logged as `approval summary` in the audit log. The panel disappears once the prompt is answered.

### Letting the agent retry a blocked call

A denied agent is told to find a safer route and not to ask you about it; denials reach you only through the 3-in-a-row and 20-per-session limits. A denial shows you a notice with its number. To overrule it yourself:

- Run `/autoreview blocked`, pick the call, read its exact input and confirm. The agent is told it may retry, and the identical call (same tool, same input) is approved once without the classifier. The list holds the last 20 blocks of the session.
- Or say it in chat, naming the specifics, for example "you can force-push `feature/x`". The classifier reads that as approval for that one action. Naming only the verb ("you can force-push") is not enough.

## Subagents

omp runs task subagents (and eval `agent()` / `workpool()` workers) without a UI and in `yolo` mode, so they never raise approval prompts. The extension reviews them in three places instead:

| When | What happens |
|---|---|
| Spawn | The main agent's `task` or eval call is reviewed as above; a delegation you did not ask for is denied. |
| Every subagent call | Reads (`read`, `grep`, `glob`, `lsp`, `web_search`, …) run. Edits inside the working directory run without a classifier call. Everything else goes to the classifier with the assignment as its scope. Denials, "ask" verdicts, hard rules, classifier errors and `/autoreview off` all refuse the call, because a subagent cannot ask you; the subagent is told to report back. After 3 denials in a row or 20 in total the subagent is told to stop. |
| Final report | The subagent's actions and report are reviewed before the main agent reads them. A flagged run, or a review that failed, gets a warning in front of the report; nothing is dropped. |

Limits:

- omp refuses any subagent call that needs a prompt. A `tools.approval.<tool>: prompt` entry or a `bash.patterns` prompt rule therefore blocks that tool in subagents whatever the classifier says. In `always-ask` mode a `prompt` entry for `bash`, `edit`, `write`, `eval` or `ast_edit` only repeats what the mode already does, so remove it if subagents should use that tool.
- Subagent blocks are not listed in `/autoreview blocked`; the subagent reports them back.
- Structured results (`yield`, used by eval `agent()` and `workpool()`) are not report-reviewed, only the final text message.
- Audit entries from subagents carry an `agent` field; report reviews are logged with the tool name `subagent report`.

## Install

```sh
omp install github:MJasevicius/omp-autoreview
```

That is all you need. Pin a release with `github:MJasevicius/omp-autoreview#v0.3.0`. Start a new omp session afterwards, and update later with `omp plugin upgrade omp-autoreview`.

> [!NOTE]
> omp's default approval mode is `yolo`, which shows no prompts, so there is nothing to answer. Switch to `always-ask` (recommended: edits and commands both reach the classifier) or `write` (omp approves edits itself and only commands reach the classifier).

Requirements:

- omp with extension approval events (tested on v19.6.1)
- an approval mode that prompts, as above
- `git` on `PATH`
- credentials for the classifier model, `anthropic/claude-sonnet-5` by default

The status line shows `auto-review ✓ <model>` when it is active.

Uninstall with `omp plugin uninstall omp-autoreview`.

## Usage

| Command | Effect |
|---|---|
| `/autoreview status` | Show state, model, timeout, audit path, retention and memory size |
| `/autoreview off` | Stop answering prompts for this session; subagents then can only read |
| `/autoreview blocked` | Recently blocked calls; approve one so the agent may retry it |
| `/autoreview on` | Resume |
| `/autoreview model` | Pick the classifier model from the models you are logged in to |
| `/autoreview model <provider/id>` | Set it directly, e.g. `/autoreview model openai/gpt-5.2` |
| `/autoreview usage` | Classifier tokens and estimated cost: this session, all logged, per model |
| `/autoreview memory` | List remembered preferences with their ids |
| `/autoreview forget <id>` | Remove a remembered preference |
| `/autoreview retention [days]` | Show or set how many days the audit log keeps |
| `/autoreview strictness [level]` | Show or set the strictness: `lenient`, `normal` or `strict` |

`/autoreview model`, `/autoreview retention` and `/autoreview strictness` take effect immediately and are saved in the config file below.

### Audit log

Each decision is appended to the audit log (`~/.local/state/omp-autoreview/audit.jsonl`) as one JSON line. A line holds the tool, a 200-character input summary, the outcome, the reason and the latency. When the classifier ran, it also holds the model and its token usage; when its reply could not be parsed, the first 500 characters of the reply. Entries older than 90 days are deleted when a session starts; change that with `/autoreview retention <days>`. `/autoreview usage` adds up what the log still holds, so its totals cover the retention window. The cost is omp's estimate at list prices, so subscription logins are not billed that amount.

```sh
tail -f ~/.local/state/omp-autoreview/audit.jsonl | jq -c '{toolName, outcome: .outcome.action, why: (.outcome.verdict.reason // .outcome.why // .outcome.error)}'
```

### Strictness

The classifier labels each call with a risk and with how clearly you asked for it. The strictness decides which "allow" verdicts are approved without you; the rest show the normal dialog. It never turns a deny into an approval.

| Level | Approved without you | Also differs |
|---|---|---|
| `lenient` | Work that serves your request, up to high risk | Commits go to the classifier instead of always asking |
| `normal` (default) | Work that serves your request up to medium risk; high risk only when you asked for it | |
| `strict` | Low risk, or medium risk you asked for | Installs, network uploads, `docker`/`kubectl`/cloud CLIs, destructive git and file writes outside the working directory always ask; remembered preferences cannot relax anything |

The status line shows the level when it is not `normal`.

## Remembering preferences

Tell the agent what auto-review should do differently, for example "don't ask me before commits" or "always ask me before kubectl". The agent records it with the `autoreview_memory` tool, and a dialog shows you the exact text to confirm before anything is saved or removed. Preferences are added to the classifier's policy from the next review, in every session.

- A preference can also send commits, pushes or `gh` publishing to the classifier instead of always asking you. The confirmation lists which. This has no effect in `strict`.
- omp's own prompt rules, human-only tools and protected paths stay with you whatever a preference says. If omp's config has a `bash.patterns` prompt rule for `git commit`, remove it too.
- Only the main agent of an interactive session can change preferences. Subagents can only list them.
- `/autoreview memory` lists them and `/autoreview forget <id>` removes one without asking the agent.

Preferences are stored in `autoreview-memory.json` next to the config file. Edits to that file and to the config file from tool calls always go to you.

## Configuration

Optional. Config is read from `~/.omp/agent/autoreview.json`, or from the path in `OMP_AUTOREVIEW_CONFIG`, at the start of each session. Unknown keys and invalid values produce a warning, and the default is used instead.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Answer prompts from the start of each session; `/autoreview on/off` still toggles the current session |
| `strictness` | `normal` | `lenient`, `normal` or `strict`; `/autoreview strictness` writes it |
| `model` | `anthropic/claude-sonnet-5` | Classifier model, in any `provider/id` that omp can resolve; `/autoreview model` writes it |
| `timeoutMs` | `15000` | Review time limit; after that the prompt goes to you |
| `maxConsecutiveDenials` | `3` | Denials in a row before escalating to you |
| `maxTotalDenials` | `20` | Denials in a session before escalating to you |
| `humanOnlyTools` | `["delete", "move"]` | Tools that always go to you |
| `protectedPaths` | `~/.claude`, the config file, the memory file | Calls that mention these paths always go to you |
| `trusted` | `[]` | Hosts, orgs or repos the policy treats as trusted, on top of the current repo, its remotes and `localhost` |
| `extraPolicy` | `""` | Extra rules appended to the classifier's policy |
| `auditPath` | `~/.local/state/omp-autoreview/audit.jsonl` | Audit log location |
| `auditRetentionDays` | `90` | Days the audit log keeps; `/autoreview retention` writes it |

The list keys add to the defaults; they never replace them. Your organisation-specific setup belongs in this file, not in the code. For example:

```json
{
	"trusted": ["github.com/acme", "acme.atlassian.net"],
	"humanOnlyTools": ["mcp__atlassian_editjiraissue", "mcp__atlassian_createjiraissue"],
	"protectedPaths": ["/Users/me/.aws"],
	"extraPolicy": "Never clone acme/monorepo. Deploy scripts under ops/ always need the developer."
}
```

MCP tools are named `mcp__<server>_<tool>`, after the name the server is mounted under.

## Development

Only needed to change the code; users just run `omp install` above.

```sh
git clone https://github.com/MJasevicius/omp-autoreview
cd omp-autoreview
omp install .               # links the checkout; edits apply in the next session
BUN_BE_BUN=1 omp test test  # or: bun test test
```

The demo above is recorded with [VHS](https://github.com/charmbracelet/vhs) from [`docs/demo.tape`](docs/demo.tape). The setup script builds a scratch repo under `/tmp/omp-autoreview-demo` and an omp launcher that loads only this extension. The recording runs a real session, so it makes model calls.

```sh
sh docs/demo-setup.sh && vhs docs/demo.tape
```

<details>
<summary>Source layout</summary>

| File | Role |
|---|---|
| `src/index.ts` | omp event wiring, status line, `/autoreview` |
| `src/route.ts` | Hard rules that bypass the classifier |
| `src/gate.ts` | Turns a verdict into approve / deny / ask / degraded, denial limits |
| `src/policy.ts` | Classifier system prompt, including the subagent and report notes |
| `src/subagent.ts` | Subagent call refusals and report warnings |
| `src/blocked.ts` | Recently blocked calls and one-time retry grants |
| `src/explain.ts` | The panel shown while a prompt waits for you |
| `src/review.ts`, `src/transcript.ts` | Classifier request and the transcript it sees |
| `src/config.ts`, `src/audit.ts` | Config loading and saving, audit log and its retention |
| `src/memory.ts` | Remembered preferences and the `autoreview_memory` tool logic |
| `src/command.ts`, `src/usage.ts` | `/autoreview` completions, token usage totals |

</details>

## License

MIT
