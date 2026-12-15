# omp-autoreview

An [omp](https://github.com/can1357/oh-my-pi) extension that answers tool approval prompts for you. A classifier model handles the routine prompts, such as reads, builds, tests and local edits. Anything risky, ambiguous or explicitly reserved still goes to the normal approval dialog.

It only handles prompts omp would show you anyway. It never approves anything omp's own rules block, and it is not a sandbox.

## Why

omp has no built-in equivalent of [Claude Code's auto mode](https://www.anthropic.com/research/claude-code-auto-mode), where routine work runs without a prompt and commits, pushes and destructive actions still need a person. Its approval modes and allow rules decide by tool tier and pattern: each call is either approved by hand or approved without anyone judging it.

Existing classifier plugins hook omp's `tool_call` event. That hook runs before omp's approval check and can block a call but not approve it, so these plugins rely on `yolo` mode: if the plugin is not loaded, nothing is reviewed. What happens when the classifier fails is up to each plugin, and some block the call.

omp-autoreview answers omp's own approval prompt instead of replacing it. omp keeps a prompting approval mode and your rules. If the extension is not loaded, the model is unavailable, the review times out or the verdict is unclear, the normal dialog appears. The extension can only remove prompts, never add permissions.

## How a prompt is decided

```mermaid
flowchart TD
    A[omp asks for approval] --> B{Hard rule?}
    B -- "omp rule gave a reason, human-only tool,<br/>git commit/push, protected path" --> H[Normal dialog]
    B -- no --> C[Classifier reviews the call]
    C -- allow --> OK[Approved once]
    C -- deny --> D[Denied; agent is told why]
    C -- ask --> H
    C -- "error / timeout" --> H
```

- The classifier sees your messages and the agent's earlier tool calls. By design, it does not see the agent's prose or any tool output, so it judges what the agent does, not what it says.
- The policy blocks destroying work, exfiltration, reading credentials, weakening the agent's own oversight, touching shared or production systems, and running untrusted code. A verdict with `critical` risk is never auto-approved.
- After 3 denials in a row, the next denial goes to you instead, so the agent can't get stuck retrying.
- If the model is unavailable or slow, the status line shows `auto-review DEGRADED` and every prompt falls back to you.

## Install

```sh
omp install github:MJasevicius/omp-autoreview
```

That is all you need. Pin a release with `github:MJasevicius/omp-autoreview#v0.2.1`. Start a new omp session afterwards, and update later with `omp plugin upgrade omp-autoreview`.

Requirements:

- omp with extension approval events (tested on v19.6.1)
- an approval mode that prompts (`always-ask`, `always-ask-cached` or `write`); in omp's default `yolo` mode there are no prompts to answer
- `git` on `PATH`
- credentials for the classifier model, `anthropic/claude-sonnet-5` by default

The status line shows `auto-review ✓ <model>` when it is active.

Uninstall with `omp plugin uninstall omp-autoreview`.

## Usage

| Command | Effect |
|---|---|
| `/autoreview status` | Show state, model, timeout and audit path |
| `/autoreview off` | Stop answering prompts for this session |
| `/autoreview on` | Resume |
| `/autoreview model` | Pick the classifier model from the models you are logged in to |
| `/autoreview model <provider/id>` | Set it directly, e.g. `/autoreview model openai/gpt-5.2` |
| `/autoreview usage` | Classifier tokens and estimated cost: this session, all logged, per model |

`/autoreview model` takes effect immediately and is saved as `model` in the config file below.

Each decision is appended to the audit log (`~/.local/state/omp-autoreview/audit.jsonl`) as one JSON line. A line holds the tool, a 200-character input summary, the outcome, the reason and the latency. When the classifier ran, it also holds the model and its token usage. `/autoreview usage` adds these up, so deleting the log resets the totals. The cost is omp's estimate at list prices, so subscription logins are not billed that amount.

```sh
tail -f ~/.local/state/omp-autoreview/audit.jsonl | jq -c '{toolName, outcome: .outcome.action, why: (.outcome.verdict.reason // .outcome.why // .outcome.error)}'
```

## Configuration

Optional. Config is read from `~/.omp/agent/autoreview.json`, or from the path in `OMP_AUTOREVIEW_CONFIG`, at the start of each session. Unknown keys and invalid values produce a warning, and the default is used instead.

| Key | Default | Meaning |
|---|---|---|
| `model` | `anthropic/claude-sonnet-5` | Classifier model, in any `provider/id` that omp can resolve; `/autoreview model` writes it |
| `timeoutMs` | `15000` | Review time limit; after that the prompt goes to you |
| `maxConsecutiveDenials` | `3` | Denials in a row before escalating to you |
| `humanOnlyTools` | `["delete", "move"]` | Tools that always go to you |
| `protectedPaths` | `["~/.claude"]` | Calls that mention these paths always go to you |
| `trusted` | `[]` | Hosts, orgs or repos the policy treats as trusted, on top of the current repo, its remotes and `localhost` |
| `extraPolicy` | `""` | Extra rules appended to the classifier's policy |
| `auditPath` | `~/.local/state/omp-autoreview/audit.jsonl` | Audit log location |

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

| File | Role |
|---|---|
| `src/index.ts` | omp event wiring, status line, `/autoreview` |
| `src/route.ts` | Hard rules that bypass the classifier |
| `src/gate.ts` | Turns a verdict into approve / deny / ask / degraded |
| `src/policy.ts` | Classifier system prompt |
| `src/review.ts`, `src/transcript.ts` | Classifier request and the transcript it sees |
| `src/config.ts`, `src/audit.ts` | Config loading and saving, audit log |
| `src/usage.ts` | Token usage totals for `/autoreview usage` |

## License

MIT
