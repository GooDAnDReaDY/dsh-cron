# 📦 @goodandready/dsh-cron

<div align="center">

<h3>Automated Cron Scheduling, Background Automation & Agent Execution Engine for DeepSeek Harness</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/@goodandready/dsh-cron"><img src="https://img.shields.io/npm/v/@goodandready/dsh-cron.svg?style=for-the-badge&color=6366f1&labelColor=1e1b4b" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/GooDAnDReaDY/dsh-cron.svg?style=for-the-badge&color=10b981&labelColor=064e3b" alt="license"></a>
  <a href="https://github.com/topics/dsh-plugin"><img src="https://img.shields.io/badge/DSH-Plugin-8b5cf6.svg?style=for-the-badge&labelColor=2e1065" alt="DSH Plugin"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node-20%2B-f59e0b.svg?style=for-the-badge&labelColor=451a03" alt="Node version"></a>
</p>

<p align="center">
  <a href="https://goodandready.app/"><img src="https://img.shields.io/badge/All_Author_Projects-goodandready.app-ff4500.svg?style=for-the-badge&logo=rocket&logoColor=white&labelColor=1a1a2e" alt="GoodAndReady Showcase"></a>
</p>

<p align="center">
  <a href="README.md"><b>🇬🇧 English</b></a> •
  <a href="README.ru.md"><b>🇷🇺 Русский</b></a> •
  <a href="README.zh.md"><b>🇨🇳 中文说明</b></a>
</p>

<table align="center">
  <tr>
    <td align="center">
      ⭐ <strong>If you like this plugin, please star it on GitHub</strong> — it shows me that the plugin is useful to you and motivates me to keep developing it.
      <br><br>
      🐛 <strong>If you find a bug or would like to request a feature</strong>, open a GitHub issue in any language — I will review your proposal and implement useful suggestions in a future plugin version.
    </td>
  </tr>
</table>

</div>

---

## ⚡ Overview & The Problem

Autonomous AI agents often need to perform recurring duties: generating daily morning digests, triaging bug trackers, checking API health, syncing databases, or running periodic Git hygiene. Without a dedicated scheduler inside the harness, users must rely on external crontab wrappers, complex webhook setups, or manual intervention.

**`@goodandready/dsh-cron`** is a native full-stack scheduling and background automation plugin for DeepSeek Harness. It bridges standard cron expressions and natural interval syntax with autonomous agent execution, providing:

1. **Rich Visual Task Manager** — a sidebar button with a collapsible list of active jobs (next run or live state, capped and persisted), plus a full panel to inspect, filter by type/model/channel, pause, trigger, duplicate, export/import and create tasks.
2. **Interactive "Create with DSH" Workflow** — chat with your agent to translate high-level requirements into a well-formed scheduled task.
3. **Autonomous AI Tool Calling** — single unified `cron` tool (`action: 'create' | 'list' | 'get' | 'update' | 'pause' | 'resume' | 'run' | 'delete' | 'help'`) lets agents inspect, trigger, and manage background automation without schema bloat.
4. **Robust Scheduler & Atomic Storage** — built on `croner` with interval aliases, one-shot delays, atomic file persistence, run histories, and cost tracking.
5. **Six Execution Runtimes** — shell, Node.js, Python, HTTP/webhook, remote SSH and Docker, plus per-task environment variables, workspace binding and isolated git worktrees for code-modifying agent tasks.
6. **Multi-Channel Delivery With Templates** — one run fans out to Telegram, dsh-kanban, Discord, Slack, ntfy, Bark, PushPlus, voice (`dsh-tts`) and Gitea, with `{variable}` message templates and secrets referenced by DSH credential name.

---

## 🏗️ Architecture

```mermaid
graph TD
    subgraph Client ["Web Client Surface (DSH UI)"]
        SidebarBtn["Sidebar Clock Action<br/>(DSH Client UI Slot)"]
        Overlay["Visual Task Manager Panel<br/>(Tabs: All, Active, Paused, Completed)"]
        CreateWithDSH["'Create with DSH' Dialog<br/>(natural language task)"]
        ManualForm["Manual Task Form<br/>(Cron Expression, Timeout, Overlap, Model)"]
        SettingsCard["Settings Card<br/>(Channels, Templates, Credentials)"]
    end

    subgraph Server ["Server Runtime (Cordis & DSH Services)"]
        HttpRoutes["HTTP REST API<br/>(/dsh-cron/*)"]
        AgentTools["AI Tool Calling Gateway<br/>(cron)"]
        Scheduler["TaskScheduler Engine<br/>(Croner instances + one-shot timers)"]
        Store["Atomic TaskStore<br/>(tasks.json with atomic write)"]
        AgentRunner["Agent Session Dispatcher<br/>(Executes prompt with chosen model)"]
        Runtimes["Execution Runtimes<br/>(shell, node, python, http, ssh, docker)"]
        Notify["Delivery Router<br/>(templates + 9 channels)"]
        Secrets["Credential References<br/>(DSH credentials / ENV)"]
    end

    SidebarBtn --> Overlay
    Overlay --> CreateWithDSH
    Overlay --> ManualForm
    SettingsCard --> HttpRoutes
    CreateWithDSH -->|POST /chat/start| HttpRoutes
    ManualForm -->|POST /tasks| HttpRoutes
    HttpRoutes --> Scheduler
    AgentTools --> Scheduler
    Scheduler --> Store
    Scheduler -->|Trigger on interval/one-shot| AgentRunner
    Scheduler --> Notify
```

---

## ✨ Features & Capabilities

### 🐝 Swarm Delegation & Parallel Multi-Agent Execution (#350)
- **Task type**: Create a task with `type: "swarm"` and provide `swarm.subtasks` (static parallel workers), or `swarm.orchestrator.prompt` (dynamic decomposition by a model); `swarm.synthesizer` optionally merges the results. Code-executing worker types require the same confirmation as other code runtimes.
- **Controlled Worker Pool**: Configure `concurrencyLimit` (1..10, default 3) to execute independent subtasks in parallel without overloading system resources.
- **Fault-Tolerant Decomposition**: Subtask failures are isolated; the swarm aggregates all successful results and flags partial errors gracefully.
- **Automated Synthesis**: Aggregates worker outputs into a structured Markdown digest or delegates synthesis to a designated synthesizer model.
- **Swarm Metrics & History**: Run history records total, succeeded, failed counts, and duration alongside detailed per-worker execution logs.

### 🔍 Git Diff & Interactive Patch Review (#351, #379)
- **Scoped Diff Capture**: Tasks running in Git worktrees capture modified files, stat summary, and unified diffs (up to 256 KiB) automatically. Non-worktree tasks ignore repository diffs by default, avoiding storage bloat, but can opt in explicitly via `captureGitDiff: true`.
- **Lightweight Archive Storage**: Historical run archives automatically strip heavy raw diff payloads into concise excerpts with byte-budget caps (max 15MB) and automatic cleanup of orphaned `.tmp.*` files.
- **1-Click Discard**: Revert uncommitted working directory changes safely with a single click (`git reset --hard HEAD && git clean -fd`).
- **1-Click Apply**: Re-apply previously captured diffs directly to the repository (`git apply --whitespace=fix`).
- **Interactive Run Preview**: Color-coded diff inspector embedded directly into the execution history drawer.

### 🔀 Decision Nodes & Conditional IF/ELSE Branching (#352)
- **Conditional Routing**: Tasks can define `branchRules` evaluating execution outcomes (`exitCode`, `output`, `output.json.<path>`, `status`) with operators (`equals`, `notequals`, `contains`, `gt`, `gte`, `lt`, `lte`, `regex`, `exists`).
- **Fallback Else**: Optional `elseTask` triggers when no branch condition matches.
- **Deadlock-Free Synchronization**: Untriggered branch tasks are safely recorded with `status: 'skipped'`, unblocking downstream join barriers (`joinPolicy: 'all_success'`).
- **Graph Visualization**: DAG Graph View displays decision badges (`🔀 Decision`) and condition labels on connecting edges.

### 🩺 Autonomous Self-Healing Doctor (#353)
- **Failure Classification**: Automatic detection of 8 failure categories: `syntax_error`, `dependency_missing`, `rate_limit`, `auth_failed`, `schema_change`, `timeout`, `network_error`, `runtime_error`.
- **Unified Diff**: Clean line-by-line diff preview of proposed fixes before application.
- **1-Click Apply & Revert**: Dedicated `/doctor/apply` and `/doctor/revert` endpoints with full revision backup (up to 10 versions preserved in `task.revisions`).
- **Guarded Autonomous Auto-Healing**: When `autoHeal: true`, high-confidence fixes are applied automatically with a strict 24-hour rate limit to prevent repair loops.

### 🧩 Session Distillation, Task State, Run Diff & Replay
- **Distill from session**: the task modal opened from a DSH session offers **Distill from session**. It reads a bounded session history, redacts credentials before and after the model call, validates the drafted schedule/workspace and fills the form for manual review (nothing is saved automatically).
- **Task KV state**: every task has a persistent key-value store (plus optional shared namespaces). Prompts interpolate `{{state.key}}`, `{{state.nested.key}}`, `{state.key}` and `{{state.key|default}}`; external runtimes get `DSH_CRON_STATE_JSON`, local script/node/python runs get a pre-populated `DSH_CRON_STATE_FILE`, and stdout markers (`DSH_CRON_STATE_UPDATE:` / `DSH_CRON_STATE_REPLACE:`) apply only to external runtimes. Use the **State (KV)** tab in the edit modal to inspect, edit JSON or reset state; the `cron` tool exposes `state_get`, `state_set` and `state_delete` bound to the running task.
- **Run-to-run diff**: every history row has **Compare**, opening a modal that compares any two runs with metric deltas (duration, tokens, cost, status) and a bounded line diff. Enable **Semantic change filter** on a task (`semanticDiff` with `threshold: "material" | "any"`, optional `model`, `ignoreTimestamps`) to suppress notifications when the report meaning is unchanged; a broken classifier fails open, and changed reports can carry a short "What changed" summary.
- **Replay / time-travel sandbox**: each run stores a compact sanitized input snapshot (trigger, webhook payload, file event, previous outputs, state, rendered prompt). **Replay in Sandbox** re-runs one step with editable prompt/snapshot (or API overrides), blocks notifications/downstream tasks/state/schedule changes, still enforces burn/global budgets, reports the branch decision and simulated side effects, and offers **Apply prompt to task** when an edit works. Code runtimes execute for real: only cron side effects are blocked.
- **Toggleable debug UI**: in plugin settings, **Show Compare runs button**, **Show Replay button**, **Show semantic unchanged badge** and **Show semantic change filter** independently hide those controls. Hiding a control only removes the UI; diff/replay APIs, input snapshots, the semantic classifier and the scheduler keep working.
- **Persistent-session reliability**: resumed/borrowed sessions apply the requested provider/model/effort route before the turn; mid-run prompt edits keep their live version anchors; runs interrupted by a host restart and continued by `session-auto-resume` are reconciled from the session log (missing logs time out to an error, never a guessed success).

### 🕸️ Interactive DAG Builder & GitOps Sync (#538, #539)
- **Interactive DAG editor**: the chain graph modal has a **View / Edit** toggle. In Edit mode, click a port (**Success**, **Failure**, **Branch**, **Depends**) and then a target node to create an edge (a live preview line follows the cursor); click an edge or its **×** to remove it; open **Merge barrier** on a node with multiple incoming edges to switch `joinPolicy` between `all_success` and `any_success`; add an existing unlinked task or create a new task with the selected node prefilled as its parent. **Undo**, **Discard** and **Save Graph** work over a local draft. Client-side cycle detection blocks conflicting edges with a red dashed preview and highlighted nodes; the server repeats validation atomically on `POST /dsh-cron/dag/apply` (rollback on persistence errors, config-owned tasks refused).
- **GitOps Sync**: store selected tasks in `<workspace>/.dsh-cron/` as deterministic `<slug>.yaml` + `<slug>.prompt.md` pairs (`promptFile: ./<slug>.prompt.md`). Select tasks by `tags` or `syncToRepo: true` (both editable in the task form and `cron` tool). The **Import / Export** window has a **GitOps Sync** tab with a registered workspace selector, tag filter, diff plan (create/update/delete/conflict/unchanged), **Refresh plan**, **Export** and **Pull** buttons; conflicts compare `lastSyncedHash` and require choosing **Keep UI** or **Keep file**. Imports preserve run history/statistics and default to `deleteMissing: false`; `credential://` references are kept while raw secrets (including short env/header values) are refused; paths and symlinks are confined to `<workspace>/.dsh-cron`; no automatic git commit/push is performed.
- **Visibility toggles**: settings `showDagBuilder` and `showGitOpsSync` can hide the DAG editor toggle and the GitOps Sync tab without disabling their APIs.

### 🛡️ Full Audit Hardening (0.4.0)
- **Scheduler & storage**: superseded runs can no longer release a newer run's slot or write-scope lock; pause/delete releases stale write-scope locks; input-hash checks use the task cwd; huge timeouts are clamped to `2147483647` ms; retry counters survive overlap skips; deferred work-window runs drain the queue; stale log-stream completions are ignored; digest flush retries only failed channel groups; task quiet hours get their own digest deadline; archive retention honors the largest `maxArchiveMonths`; interleaved sync/async store saves cannot leave disk stale.
- **GitOps & DAG safety**: raw secrets in string headers/bodies are rejected; UI-only edits are conflicts; imports are transactional (task, history, task state and manifest roll back together), validate the projected DAG and reserved IDs, avoid slug collisions and bound file count/bytes; code-import confirmation is required only when a code task is actually applied. Decision nodes cannot mix Branch/else with Success/Failure edges, and an unmatched decision without `elseTask` falls back to `onSuccess`/`onFailure`.
- **UI robustness**: settings cannot be saved before loading (or after a load error); Escape closes diff/replay modals first and is never a stale closure; untouched edit forms cancel without a false discard prompt; quick-action bar and task highlighting react to visibility; GitOps tag edits clear conflict choices and Pull needs a fresh plan; DAG nodes/edges are keyboard-accessible and theme tokens cover all plugin surfaces.

### 🚀 Growth Pack: Durable Runs, Cost Gate, Importers, Simulator & SLO (#530)
- **Durable runs**: the run journal lives in `run-journal.jsonl` (fsync per event); startup recovery restores queued/running runs, `runId` is propagated as `DSH_CRON_RUN_ID`/`DSH_CRON_TASK_ID` (HTTP headers `X-DSH-Cron-Run-Id`/`X-DSH-Cron-Task-Id`), and redelivery skips channels that already got the run.
- **Cost-aware gate**: set `maxRunCostUsd`; the scheduler averages the last 5 priced runs and skips a run whose predicted cost exceeds the limit (`reason: predicted_cost`), recording `predictedCostUsd` in history.
- **Schedule importers**: `GET /dsh-cron/import/formats`, `POST /dsh-cron/import/schedule` (dry-run and apply) and the panel import modal convert crontab lines, GitHub Actions `on.schedule` workflows and Kubernetes CronJob manifests into paused draft tasks.
- **Schedule simulator**: `GET /dsh-cron/schedule/simulate` forecasts the next runs, write-scope overlaps and duplicate schedules; `POST /dsh-cron/schedule/chain-simulate` dry-runs a chain with mocked task outcomes (`branchRules`, `elseTask`, `onSuccess`, `onFailure`). The Simulate button in the panel header shows the 7-day timeline and conflicts.
- **SLO & incidents**: `slo` on a task (`successRatePct`, `minRuns`, `windowHours`, `maxAgeMinutes`, `notifyOnBreach`) opens one incident per task and breach kind (auto-resolved on recovery, persisted, capped at 200, notified once via task channels). Open incidents appear as a header badge and can be resolved via `POST /dsh-cron/incidents/resolve`.

### 1. Visual Task Manager & Sidebar Action
Click the clock icon in the DSH sidebar (positioned next to the new-session button) to open the management panel:
* **Status Filter Tabs**: toggle between **All**, **Active**, **Paused**, and **Completed** tasks.
* **Instant Action Menu**: trigger manual one-off executions (**Run Now**), pause/resume schedules, or delete obsolete tasks with a confirmation step.
* **1-Click Preset Templates**: scaffold common workflows like *Daily digest*, *Weekly review*, and *Follow-up monitor*.
* **Execution History**: open any task card to review previous runs — timestamps, durations, statuses (success / failed / timeout / skipped / missed), outputs, and errors.
* **Aggregated Stats Bar**: live dashboard with active task count, total runs, total token consumption, and the estimated dollar spend.
* **Quick Schedule Presets**: quickly select standard cadence presets (`15m`, `1h`, `Daily 09:00`, `Weekdays`, `Weekly Mon`) directly within the modal task schedule editor with instant natural-language preview.
* **Auto-Pause & Burn Guard Badges**: task cards prominently display alert badges when a task is paused by the Token & Cost Burn Guard with the specific reason indicated.

### 2. "Create with DSH" Dialog
Transform natural language into a scheduled job without guessing cron syntax:
1. Click **Create ⌄** ➔ **Create with DSH**.
2. Describe what you want to automate (e.g. *"Check open PRs every weekday at 9:00 and draft review comments"*).
3. The plugin spawns a dedicated agent session pre-injected with scheduler instructions. The agent clarifies the details with you — LLM vs no-LLM shell task, the exact cron expression, an economical model from those available in your DSH installation, and whether a "silent rule" (alert only on new events or failures) should apply — evaluates simple in-chat reminder (`schedule_create`) vs background automation (`cron`), and registers the task through the `cron` tool (`action: 'create'`) only after your confirmation.

### 2. DSH Core schedule vs dsh-cron

DeepSeek Harness includes a lightweight built-in `@deepseek-ai/dsh-schedule` extension for basic in-chat reminders. Use this guide to choose the right tool:

| Capability | DSH Core `schedule` (`@deepseek-ai/dsh-schedule`) | `@goodandready/dsh-cron` |
|:---|:---|:---|
| **Primary Purpose** | In-chat reminders & timed prompts back into the active dialogue | Unattended background automation runner & orchestrator |
| **Execution Context** | Active conversation session | Isolated dedicated agent sessions or background runner |
| **Runtimes** | Chat session turn only (LLM prompt) | 9 runtimes: `llm`, `script` (bash/sh), `node`, `python`, `http` (REST/webhook), `ssh`, `docker`, `skill`, `workflow` |
| **Model Tools** | `schedule_create`, `schedule_list`, `schedule_delete` | Unified `cron` tool (action: `create`, `list`, `get`, `update`, `pause`, `resume`, `run`, `delete`, `help`) |
| **Tool Schema Footprint** | ~1.5k characters | ~2.8k characters: 22 top-level fields plus a free-form `options` object (~9k characters with all 72 fields declared top-level) |
| **Delivery Channels** | Current chat only | Multi-channel: Telegram, Discord, Slack, Webhook, Kanban, ntfy, Bark, PushPlus, Voice (TTS), Gitea |
| **Code Modifying Isolation** | None | Ephemeral or retained git worktrees (`worktree: true`) |
| **Cost & Token Limits** | None | Guard rails: `costLimitUsd`, `dailyCostLimitUsd`, `tokenLimit` auto-pausing |
| **Failure Handling & Health** | None | Automatic retries with exponential backoff, failure inspector, Dead Man's Snitch / Better Uptime heartbeats |
| **Silent Rule** | None | Suppress delivery when no new events or changes occur (zero noise / zero spam) |
| **Task Management** | Basic list / delete | Full UI manager, execution history, log viewer, run metrics, manual trigger, import/export, profile config sync |

### 3. Agent Tool (`cron`)

Autonomous agents manage schedules directly through a single unified `cron` tool, keeping LLM schema overhead minimal:

| Action | Description | Key Parameters |
|:---|:---|:---|
| `create` | Creates a new background scheduled task or automation job | `title`, `schedule`, `prompt`, `type`, `model`, `reasoningEffort`, `channels`, `delivery`, etc. |
| `list` | Lists tasks with status, next run timestamp, tokens, and cost | `status` (`'all'`, `'active'`, `'paused'`, `'completed'`) |
| `get` | Reads the full detailed configuration of one task | `id` |
| `update` | Modifies an existing task in place (requires `confirmCodeSwitch: true` when switching to code-executing runtimes) | `id`, patch fields |
| `pause` | Pauses an active schedule without deleting its configuration | `id` |
| `resume` | Resumes a paused schedule | `id` |
| `run` | Triggers an immediate out-of-band execution | `id` |
| `delete` | Permanently removes a task and its run history | `id` |
| `state_get` / `state_set` / `state_delete` | Read, update or clear the running task's KV state; aliases `cron_state_get` / `cron_state_set` / `cron_state_delete` | `options.key`, `options.value`, `options.state`, `options.merge`, `options.sharedNamespace` |
| `help` | Prints every accepted task field, grouped, with one-line docs | — |

> [!NOTE]
> **Context Optimization & Migration**: the `cron` tool used to declare all 71 task fields top-level, costing ~9k characters (~2.3k tokens) of context on every model turn. It now declares the 22 fields a create/list/get/update flow needs (~2.5k characters of schema, ~70% smaller) and accepts every other field by name inside a free-form `options` object; `action: "help"` prints the grouped field list on demand. `options` is flattened before dispatch, and a top-level argument wins if both are given:
>
> ```json
> cron({ "action": "create", "title": "Nightly build", "schedule": "0 2 * * *", "prompt": "npm run build",
>        "options": { "worktree": true, "costLimitUsd": 2, "validators": [{ "type": "regex", "pattern": "build ok" }] } })
> ```
>
> Legacy tool names (`cron_create_task`, `cron_schedule_task`, `cron_list_tasks`, etc.) are gracefully rejected with helpful guidance directing the model to `cron` with the matching `action`. For simple in-conversation reminders, models are instructed to recommend core `schedule_create`.

Example invocation the model can make during a conversation:

```json
cron({
  "action": "create",
  "title": "Morning digest",
  "schedule": "0 8 * * 1-5",
  "prompt": "Prepare a brief morning digest of active tasks and open tickets.",
  "type": "llm",
  "delivery": "isolated"
})
```

### 4. Schedule Expression Syntax
Powered by `croner`, supporting standard 5-field cron expressions plus user-friendly aliases:

* `0 9 * * 1-5` — weekdays at 09:00
* `*/15 * * * *` — every 15 minutes
* `0 0 * * 0` — every Sunday at midnight
* `every 10m` / `every 2h` / `every 30s` — natural duration intervals
* `daily` / `hourly` / `weekdays` shortcuts, plus standard `@hourly` / `@daily` / `@weekly` / `@monthly` / `@yearly` and `@every 30m`
* **Per-task time zones** — set an IANA zone (e.g. `Europe/Berlin`) on a task; without it the schedule follows the server's local time
* **One-shot tasks**: `at: 2026-09-05T15:00:00Z` (exact ISO timestamp) or relative delays `in 20m` / `in 2h` (Russian aliases such as `через 15 минут` are accepted too). One-shot tasks flip to `completed` automatically after their single run and are listed under the **Completed** tab.

### 5. Execution Reliability
* **Automatic retries** — set `maxRetries` and a base `retryBackoffMs` per task; failed runs (`error`/`timeout`) are retried with exponential backoff, and the attempt counter resets on success.
* **Misfire policies** — choose per task what happens when the daemon was offline at a scheduled time: `skip` (default — record the gap), `runOnce` (execute once, late), or `catchUpAll` (run late and record the gap). A missed one-shot under `skip` is retired as `completed` instead of firing stale.
* **Concurrency limit** — `maxConcurrent` (plugin setting) caps parallel runs; extra runs are recorded as `skipped` with a reason.
* **Live execution indicator** — the task list shows a pulsing status icon and a running timer for the task in flight.

### 6. Execution Runtimes
Every task picks its own runtime; non-LLM runtimes need no model and consume no tokens:

* **Shell** (`script`) — command or script through the harness shell, with `env` and `cwd`.
* **Node.js** (`node`) and **Python** (`python`) — run a snippet with an explicit interpreter path (`nodePath`, `pythonPath`); Python detects a project virtualenv.
* **HTTP** (`http`) — GET/POST/… to a URL with custom headers and body, and the response status/output recorded in the run history.
* **SSH** (`ssh`) — execute a command on a remote host through a `dsh-remote-workspace` profile (`sshProfileId`) or standalone host/key fields.
* **Docker** (`docker`) — run the command in a container image (`dockerImage`).
* **Environment variables** — a per-task `env` map (KEY VALUE per line in the UI) applied to external runtimes; secrets do not belong here.
* **Workspaces and worktrees** — bind a task to a harness workspace (`workspaceId`, resolved through host `workspaceRegistry`) or path; when the task names no workspace, the run directory resolves it. The agent session created for the run is registered with that workspace's ledger (`attachSession`), so it appears under the project instead of ungrouped. Code-modifying agent tasks can run in an isolated git worktree (`worktree`, `keepWorktree`).
* **Scope Locks & Conflict Prevention** — declare `writeScopes` (e.g. `src/`, `docs/`) to prevent concurrent agent runs in the same workspace from editing overlapping paths; conflicting tasks queue safely until the lock is released.
* **Input Change Detection & Hash Gate** — specify `inputHashPaths` (and `skipIfUnchanged`) to compute a deterministic SHA-256 of watched files/directories; if inputs have not changed since the last successful run, execution is skipped (`skipped (inputs unchanged)`), saving 100% of LLM tokens and execution cost.

### 7. Cost Control: Fallback Model & Burn Guard
* **Fallback Model** — A task can run on the cheap model by default and still finish on the strong one: set `fallbackModel` (and optionally `fallbackProvider`) and a failed run — `error` or `timeout` — is retried **once** on that model before the ordinary retry backoff applies. History records which model produced the result and whether the fallback was used, usage and cost of both attempts are summed, and the `{model}` template variable renders the model that finished the run. Only agent-mediated tasks (`llm`, `skill`, `workflow`) can use a fallback.
* **Per-task reasoning effort** — Agent tasks (`llm`, `skill`, `workflow`) can set `reasoningEffort` to pin an effort level such as `low`, `medium`, `high` or `max`. The UI reads the selected model's declared `reasoning.efforts` from DSH and offers them (with the model default as an option); the value is passed through `agentOptions` together with `provider` and `model` for both new and resumed sessions. Leave it empty to keep the model's default. Non-agent runtimes ignore the field.
* **Token & Cost Burn Guard** — Prevent runaway spending by configuring per-task limits: `costLimitUsd` (lifetime spend limit in USD), `dailyCostLimitUsd` (rolling 24-hour spend limit in USD), and `tokenLimit` (lifetime token limit). If a task exceeds any threshold, execution is halted, the task is automatically paused with `pausedReason` (`cost_limit_exceeded`, `daily_cost_limit_exceeded`, or `token_limit_exceeded`), and an alert notification is dispatched across all active channels.
* **Event-Driven Token & Cost Extraction** — Reads real token usage from DSH session stream events (`assistant/message`, `assistant/chunk` usage, and `assistant/attempt`), accounting for uncached input, cached reads, output tokens, and paid failed attempts across retries.
* **Rolling 24-Hour Cost Ledger** — Daily burn guard (`dailyCostLimitUsd`) maintains an independent rolling 24h cost ledger per task, preserved in `store.json`. Expenses remain fully counted across history archive rotations (beyond 100 runs) and survive daemon restarts.
* **Model downgrade advisor** — the Analytics Digest modal includes a **Cost Optimization** block that ranks expensive recurring model tasks over the last 7 or 30 days (with `minRuns`, `minSuccessRate` and optional cost thresholds), lists models discovered dynamically from DSH together with savings forecasts when pricing metadata is available, and runs an isolated read-only A/B benchmark of up to 3 recent successful inputs (`POST /dsh-cron/tasks/:id/model-benchmark`). Results show original vs candidate output, cost, duration, savings % and USD/month, plus an optional equivalence score; switching the task to the candidate model is always an explicit one-click PATCH. No vendor model names are hardcoded.

### 8. Session Integration & Permissions
* **Real Assistant Output & Terminal Status Extraction** — Isolates current turn session events, extracts the actual assistant message text (excluding previous turn history in persistent sessions), and validates terminal turn status (`turn/end` errors or interruptions) to guarantee accurate reporting, chaining, and structured action execution.
* **Per-task permission presets & unattended approval** — `default`, `read-only`, `workspace-write`, or `danger-full-access` (aliased as `full`) are mapped directly to host `SandboxMode` and applied to the task's agent session before the prompt runs. For unattended background runs, approval policy is pinned to `never` via host `approval` service to eliminate interactive approval stalls.
* **Run sessions stay visible** — a finished scheduled run disposes its agent session but does not archive it: the session remains on the workspace ledger under its project group, so every run stays inspectable from the Web UI and run history.
* **History → session navigation** — every LLM run records its session; open it straight from the run history entry.

### 9. Quiet by Rule
A task with output can carry a **silent rule** written in plain words ("stay silent when no filesystem is above 80%"). On a successful run a cheap model judges the output against that rule and the report is skipped when the verdict is to stay silent, with the reason recorded in the run history. It fails open: no rule, no model, a failed call or an unreadable answer all mean the report is delivered. `silentRuleModel` (plugin setting) picks the model used for the judgement.

### 10. Failure Diagnosis
Agent tasks can ask for a diagnosis: with `inspectOnFailure` set, a failed run (`error` or `timeout`) is read by a model together with the task prompt and truncated output, and the run history stores a short diagnosis plus a concrete prompt change. The history entry offers to load that suggestion into the edit form — nothing is applied automatically. The model is configurable with `inspectorModel`, and `{diagnosis}` is available in message templates. A broken or unavailable model call leaves the failed run exactly as it was.

### 11. Notification Channels & Message Templates
A finished run is delivered to every channel configured for the task — Telegram, dsh-kanban, Discord, Slack, ntfy, Bark, PushPlus, voice via `dsh-tts`, and Gitea issues:

* **Per-task channels** — tick the channels in the task form; an explicit selection overrides the legacy `notifyTelegram` / `kanbanMode` switches, and an empty selection falls back to them.
* **Failure isolation** — one unreachable channel is reported in the scheduler log with the other channels still delivered; a broken webhook never swallows the rest of the report.
* **Message templates** — a global template, per-channel overrides, or a per-task template rendered from `{title} {id} {status} {output} {error} {duration} {schedule} {time} {tokens} {cost}`. Unknown placeholders are left intact, failed runs default to a failure template.
* **`onlyOnFailure`** — globally or per task, clean runs stay silent and only `error`/`timeout` runs are dispatched.
* **Credentials by reference** — webhook tokens and the Telegram bot token are entered as the NAME of a DSH credential (`botTokenRef`, `ntfyTokenRef`, `pushplusTokenRef`, `giteaTokenRef`, `feishuSecretRef`); the value is resolved at send time through the DSH credentials service with an environment-variable fallback, and never travels through plugin settings. Webhook URLs and the Bark device key do embed a secret, so they are stored in the plugin settings file but are always returned masked to the browser and a masked value echoed back by the UI never overwrites the stored one.
* **Delivery timeout** — every channel request is bounded (`deliveryTimeoutMs`, default 15000 ms, editable in the settings panel or `settings.yaml`) and channels are dispatched concurrently, so one unresponsive endpoint is recorded as a failure and cannot delay the other channels or the next scheduled tick. The bound is enforced around the whole channel handler, which also covers credential resolution, which does not support abort signals.
* **Digest batching & quiet hours** — set `deliveryMode: "digest"` (or `quietHours: "22:00-08:00"`) globally or per task; non-critical notifications accumulate in a persistent FIFO queue (`notification-queue.json`, cap 200) and flush on `digestSchedule` (cron or `hourly`/`daily`/`weekly`) or via **Flush digest now** in the delivery settings. Digests group events by task/status with total cost and are split into chunks under chat length limits. Urgent escalations, recovery notices and Burn Guard alerts bypass quiet hours and digest.
* **Alert escalation** — task `escalation: { notifyAfterFailures, urgentAfterFailures?, notifyOnRecovery }` tracks `consecutiveFailures`: failures below `notifyAfterFailures` are recorded in history without notifying, `urgentAfterFailures` sends immediately, and the first success after a failure series sends a short "Recovered after N failures" notice.
* **Telegram** — Markdown report with status badges (✅ / ❌), duration, schedule description and monospace output; dynamic values are escaped so odd titles cannot break the message. Credentials may be entered directly, or inherited from the `dsh-messenger-gateway` section of your DSH `settings.yaml` (best-effort fallback).
* **Discord / Slack** — webhook delivery; Discord carries an embed coloured by run status, Slack a plain text body.
* **ntfy / Bark / PushPlus** — mobile push with a topic/device key and an optional bearer token; the Bark title and text travel in the request path.
* **Voice** — `dsh-tts` speaks the report through its HTTP route (`ttsBaseUrl`, default `http://127.0.0.1:3080`).
* **Gitea** — opens an issue with the run report (`giteaBaseUrl`, `giteaRepo`, token credential); failures are labelled `cron`, `bug`, `alert`.
* **Test dispatch button** — verify Telegram connectivity on the spot before scheduling critical jobs.
* **Interactive Telegram Bot Commands** — Remotely manage and monitor tasks via Telegram webhook (`/dsh-cron/api/telegram-webhook`):
  * `/status` — general scheduler health, uptime, active/paused task counts.
  * `/tasks` — list configured tasks with schedule and state.
  * `/run <id>` — trigger immediate out-of-order execution of a task.
  * `/pause <id>` and `/resume <id>` — pause or resume a task schedule.
  * `/log <id>` — view the most recent run output and execution details.
  * `/help` — display available bot commands.
  Configured via incoming webhook and restricted to chat/user IDs specified in `telegramAllowedChatIds`.

### 12. Kanban Integration & Cost Meter
* **Automatic Kanban cards** — with `kanbanMode` set to `on_failure` or `always`, the plugin creates cards in `dsh-kanban` (`on_failure` → *Backlog* on `error`/`timeout`; `always` → *Done*/*Backlog* on completion).
* **Token & execution cost meter** — token consumption (input, output, cache reads) is tracked per run and per task, with USD estimates from a built-in pricing table and an aggregated analytics bar.

### 13. Overlap Policies & Execution Timeout
Prevent rogue processes from stacking concurrent duplicate executions:

* **Execution timeout (`timeoutSeconds`)** — when the limit is reached, shell subprocesses are killed immediately via the abort signal and agent sessions are disposed so they stop consuming tokens. Default: `1800` (30 minutes).
* **Overlap policy (`overlapPolicy`)** — controls what happens when a tick fires while the previous run is still active:
  * **`skip`** (default): drops the overlapping run and records a `skipped` entry in the run history.
  * **`queue`**: queues the next execution and starts it as soon as the active job completes.
  * **`replace`**: aborts the active run via `AbortController` and launches a fresh execution.
* **Croner Overlap Policy Delegation** — Scheduled cron ticks fire without upstream suppression (`Croner protect: false`), allowing `skip` (with history logging), `queue` (delayed execution), and `replace` (clean abort) to govern recurring cron ticks and manual triggers consistently.
* **Context-Preserving Queues** — Both the global concurrency queue and task overlap queue retain full immutable execution context (`chainDepth`, `prevOutput`, `prevTaskId`, `prevStatus`, `prevCostUsd`), preventing data loss under load.

If the daemon was offline at a scheduled time, the run is recorded as `missed` on startup, so gaps in the history stay visible.

### 14. Heartbeat Monitoring (#16-style dead man's switch)
* Set `heartbeatUrl` and `heartbeatIntervalSec` in the plugin settings and the scheduler pings that URL on schedule — an external monitor alerts when the pings stop.
* A built-in `GET /dsh-cron/heartbeat` endpoint reports liveness, active task count and the last run time for your own watchdogs.
* **Missed Heartbeat Alerts in `onlyOnFailure` Mode** — Missed heartbeats (`status === 'missed'`) are recognized as active failure events across all channel delivery predicates (`channels.js`, `telegram.js`, `integrations.js`), guaranteeing that Telegram, Discord, Webhook, and Kanban integrations alert immediately when an external process fails to report.

### 15. Declarative Jobs From the Profile Config (#50)
Long-lived operational jobs can be declared in the profile configuration instead of being recreated by hand in the UI. The config file owns the jobs it declares: at every plugin start they are created or updated, and a job that disappears from the file is removed.

Add a `jobs` list to the plugin section of your profile config (`cordis.patch.yml`):

```yaml
dsh-cron:
  jobs:
    - id: nightly-backup
      title: Nightly backup
      schedule: "0 3 * * *"
      type: script
      prompt: "bash /path/to/backup.sh"
      channels: ["telegram"]
      timeoutSeconds: 3600
    - id: morning-digest
      title: Morning digest
      schedule: "0 8 * * 1-5"
      type: llm
      prompt: "Prepare a brief morning digest of active tasks."
      provider: my-provider
      model: provider-id/model-id
```

* Required per entry: `id`, `title`, `schedule`; the types that carry their payload in the prompt (`script`, `node`, `python`, `ssh`, `docker`, `llm`, `skill`, `workflow`) also need a non-empty `prompt`. `http` is exempt: its target is given by `httpUrl` (or `prompt`).
* Any other task field is passed through with the same validation as the API: `channels`, `model`, `provider`, `fallbackModel`, `silentRule`, `inspectOnFailure`, `timezone`, `timeoutSeconds`, `template`, `env`, `cwd`, and the runtime fields (`nodePath`, `pythonPath`, `httpUrl`, `httpMethod`, `httpHeaders`, `httpBody`, `sshProfileId`, `sshTarget`, `dockerImage`, `workspaceId`, `worktree`, `keepWorktree`, `skillName`, `workflowName`).
* Declared jobs are marked **managed by the config**; the panel shows a source label instead of edit and delete actions.
* Editing, pausing, resuming, toggling or deleting a config-owned task is refused with `409` on the panel and on the API, and a create-or-update `POST /dsh-cron/tasks` that carries the existing `id` of a config-owned task is refused the same way — the config file is the source of truth. **Run Now** stays available.
* A task with the same `id` created through the UI, the API or an agent tool is never overwritten: the entry is skipped and the conflict is written to the log.
* Code-executing types are activated like any other declared job, but at startup the plugin writes a warning to the log, so a code path introduced through the config file is visible.
* Entries are validated one by one with an indexed message (`config.jobs[i]: …`); a broken entry is skipped and cannot stop the remaining jobs or the profile.

### 16. External REST API (`/dsh-cron/api/*`, #54)
External systems (CI, host cron, `curl`) can drive the scheduler without opening the browser panel. This is the only surface behind a bearer token; the panel routes stay local and cross-origin-protected.

Set the token as the plugin setting `apiToken` (masked like every secret). Auth and errors:
* no token configured → the whole surface answers `503`;
* a missing or wrong `Authorization: Bearer <token>` → `401`, compared in constant time.

| Method | Path | Description |
|:---|:---|:---|
| `GET` | `/dsh-cron/api/tasks` | List tasks (`status` / `query` filters as the panel) |
| `GET` | `/dsh-cron/api/tasks/:id` | Read one task |
| `POST` | `/dsh-cron/api/tasks` | Create a task, or update the existing one when `id` is present |
| `DELETE` | `/dsh-cron/api/tasks/:id` | Delete a task |
| `POST` | `/dsh-cron/api/tasks/:id/run` | Force an immediate run |

The operations reuse the panel handlers, so the `x-dsh-cron-confirm: script` gate for code-executing types and the `409` refusals for config-owned tasks behave exactly as in the UI.
* **Bearer-Guarded Remote Access** — Remote clients can create and update tasks, ping heartbeats (`/dsh-cron/api/heartbeat/:id`), and preview schedules (`/dsh-cron/api/schedule/preview`) with valid `Authorization: Bearer <token>` credentials without loopback IP restrictions.

```bash
BASE="http://127.0.0.1:3080"
TOKEN="<API_TOKEN>"

# list
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/dsh-cron/api/tasks"

# create, or update when the body carries the id
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"id":"cleanup","title":"Cleanup","schedule":"0 4 * * *","prompt":"Remove stale temporary files."}' \
  "$BASE/dsh-cron/api/tasks"

# force a run
curl -s -X POST -H "Authorization: Bearer $TOKEN" "$BASE/dsh-cron/api/tasks/cleanup/run"

# delete
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/dsh-cron/api/tasks/cleanup"

# a code-executing task also needs the confirmation header
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "x-dsh-cron-confirm: script" \
  -H "Content-Type: application/json" \
  -d '{"title":"Disk check","schedule":"0 * * * *","type":"script","prompt":"df -h"}' \
  "$BASE/dsh-cron/api/tasks"
```

### 17. Prometheus Metrics (#53)
`GET /dsh-cron/metrics` returns Prometheus text exposition, so the scheduler can be scraped without any extra dependency:

* `dsh_cron_tasks_total{status}` — tasks by status (gauge).
* `dsh_cron_task_last_duration_seconds{task}` — duration of a task's last finished run, in seconds (gauge).
* `dsh_cron_runs_total{status}` — finished runs since the plugin process started (counter); the statuses are `success`, `error`, `timeout`, `skipped` and `missed`.
* `dsh_cron_run_records` — run records currently kept in memory (gauge).

Only counts, statuses and durations are exported; prompts, run output and task configuration never appear in the exposition.

```yaml
scrape_configs:
  - job_name: dsh-cron
    static_configs:
      - targets: ["127.0.0.1:3080"]
    metrics_path: /dsh-cron/metrics
```

### 18. Strict Channel Validation (#121)
Creating or updating a task with an unknown delivery-channel id is now rejected with `400`, and the offending ids are listed:

```json
{ "ok": false, "error": "Unknown channel ids: email_ping", "unknownChannels": ["email_ping"] }
```

Changed in v0.2.7: previously an unknown id was silently dropped, so a client with a typo received `ok: true` and ended up with a task that delivered nowhere.

Import deliberately stays tolerant (a file may come from an older build): unknown ids are dropped from the imported task, but they are named in the response (`unknownChannels`) and written to the scheduler log instead of disappearing silently.

### 19. Post-Install Verification (#126)
`deploy.sh` has a verify-only mode that inspects an already installed profile without installing anything:

```bash
bash deploy.sh verify [exact-version]
```

It checks that the profile reports the requested version (default: the `package.json` version), authenticates to the web UI, then downloads the client bundle and confirms the package name is present.

Why it is needed: the web profile can sit behind an authentication plugin and answer `401` to an anonymous request, and a plugin client bundle is served only through the exact combined `??` URL printed in the authenticated index — a bare `/plugins/<name>/client.js` answers `404`. The check therefore builds an authenticated session first.

Environment used by the check: `DSH_WEB_BASE` (default `http://127.0.0.1:3080`), `DSH_WEB_TOKEN` (the token; when unset, the script reads the last one printed to the unit journal), `DSH_WEB_UNIT` (default `dsh-web.service`). No secret is stored in the script.

### 20. Internal Refactor: Schedule Parsing and Arming (#97)
Developer-facing, no behaviour change. `parseScheduleExpression` was split into small functions that keep the same branch order — `parseAtExpression`, `parseRelativeOneShot`, `parseIntervalExpression`, `parseAliasExpression`, `parseCronExpression` — and `scheduleTask` into `clearScheduled`, `scheduleOneShot` and `scheduleCron`. The existing test suite passed unchanged and targeted tests were added for branch precedence and error messages.

### 21. Performance & Process Isolation Pack (Added in v0.2.9, #134)
- **Process-Tree Termination**: Shell and script tasks run in an isolated process group (`detached: true` on POSIX); aborts and timeouts send `SIGTERM` followed by `SIGKILL` to the entire group (`-child.pid`) to eliminate orphan and zombie processes.
- **Concurrency Throttling**: Default safe limit `maxConcurrent = 2` prevents CPU and memory spikes during overlapping scheduled runs.
- **Transient Error Retry**: Exponential backoff retry (up to 3 attempts) for transient network and provider errors (`429`, `502`, `503`, `504`, `ECONNRESET`).
- **Network & UI Optimization**: `GET /dsh-cron/tasks` provides `ETag` and responds with `304 Not Modified`; client UI adapts polling frequency (`visibilitychange`: 30s in background tabs, 8s in active tabs).
- **History Rotation & Archival**: Active store holds the latest 100 runs per task; older entries are automatically archived into `tasks-history-archive.json`.
- **Autonomous PR Reviewer Recipe (#33)**: Preconfigured recipe in Template Hub.

### 22. Automation, Task Chaining & Observability Pack (Added in v0.2.10, #137)
- **Two-Way Telegram Interactive Controls**: Run completion notifications include inline keyboard buttons (`🚀 Run Now`, `⏸️ Pause` / `▶️ Resume`, `📋 Last Output`). Actions are securely routed via `POST /dsh-cron/telegram/webhook` with Chat ID authorization matching plugin settings or harness defaults.
- **Task Chaining Context & Dynamic Variables**: Tasks can declare `onSuccess` and `onFailure` downstream task triggers. Upstream output and execution metadata are forwarded to child tasks via `$DSH_PREV_OUTPUT`, `$DSH_PREV_TASK_ID`, and `$DSH_PREV_STATUS` environment variables for shell tasks, and `{{prev.output}}` (or `{{prevOutput}}`), `{{prev.taskId}}`, and `{{prev.status}}` variable interpolation in LLM prompts. Prompts also support dynamic runtime interpolation for `{{date}}`, `{{time}}`, `{{datetime}}`, `{{timestamp}}`, `{{year}}`, `{{month}}`, `{{day}}`, `{{taskId}}`, `{{taskName}}`, and `{{runCount}}`. Recursion depth is strictly bounded to prevent loops.
- **Structured LLM Actions**: Autonomous model runs can output structured JSON directives to trigger secondary tasks, dispatch channel notifications, or open issues. Controlled via `llmActionsEnabled: false` settings toggle (strictly disabled by default).
- **History Archival & Latency Insights**: Active task store retains the most recent 100 runs for instant performance, while older runs are archived in `tasks_archive.json`. New REST endpoints `GET /dsh-cron/tasks/:id/archive` and `GET /dsh-cron/tasks/:id/stats` expose historical records and aggregated latency statistics. Task UI displays execution duration latency badges with color thresholds (<5s green, <30s yellow, >=30s red).
- **Enriched Prometheus Observability**: The `/dsh-cron/metrics` endpoint exports the active concurrency gauge `dsh_cron_concurrent_running`, per-task prompt/completion token consumption counters `dsh_cron_task_tokens_total{task,model,type}`, and per-task cost estimation counters `dsh_cron_task_cost_usd_total{task,model}`.

### 23. Advanced Reliability, Self-Healing, Heartbeats & UX Pack (Added in v0.2.11, #139)
- **Heartbeat & Dead Man's Snitch**: Support for inverted cron monitoring where external backup scripts or background jobs ping `/dsh-cron/heartbeat/:id` (or `/dsh-cron/api/heartbeat/:id`). If a ping is missed within `heartbeatIntervalSeconds` + `gracePeriodSeconds`, the task is flagged as `missed`, dispatches an overdue failure alert, and triggers an `onFailure` recovery pipeline.
- **Pre-flight Execution Gates**: Guard against wasted model tokens and noisy failures with preliminary checks (`preflightType`: `http` status 2xx, `command` exit code 0, or `disk` free MB space). Failing the gate cleanly marks the task as `skipped` without invoking LLMs or dispatching channel errors.
- **Dry-Run Mode & Schedule Simulator**: Execute tasks on demand via `POST /dsh-cron/tasks/:id/dry-run` or UI `🧪 Dry Run` button without persisting run history or delivering messages. Preview next calculated execution dates via `POST /dsh-cron/schedule/preview`.
- **Priority Queues & Concurrency Pools**: When the concurrent run limit is reached, queued tasks are ordered by `priority` (1 = highest, 10 = lowest) to ensure critical system alerts execute ahead of bulk background jobs.
- **Self-Healing Runbooks & Auto-Diagnosis**: Failed tasks automatically execute an optional compensatory `selfHealingCommand` (e.g. system service restart or temp cleanup). Model failures can trigger `autoDiagnose: true` to append an instant root-cause diagnosis.
- **Web UI Archive & Pipeline Visualization**: Interactive archive drawer with pagination and full log viewing; visual indicators for `➜ onSuccess` and `↳ onFailure` task connections.
- **Shell & Disk Pre-flight Gate Hardening**: Supports both `command` and `shell` types with fail-closed semantics for invalid syntax, unknown types, or inspection failures. Disk space checks support exact path and threshold syntax (e.g. `/:10%`, `/data:500MB`).
- **Complete Reliability Field Persistence**: HTTP POST task creation/editing and the `cron` tool (`action: 'create' | 'update'`) fully preserve and store all 13 reliability and session configuration fields (`agentPreset`, `targetSessionId`, `targetSessionReset`, `onSuccess`, `onFailure`, `heartbeatIntervalSeconds`, `gracePeriodSeconds`, `preflightType`, `preflightTarget`, `priority`, `concurrencyGroup`, `selfHealingCommand`, `autoDiagnose`, `fallbackProvider`, `fallbackModel`, `silentRule`, `inspectOnFailure`).

---

### 24. Automatic Agent Preset Mounting & Tool Availability (#141 / GH-1, Added in v0.2.12)
- **Automatic Agent Preset Mounting**: Scheduled autonomous `llm` tasks and on-demand agent runs now automatically resolve and mount the system agent preset (defaulting to user's standard preset via `presets.mount(agentCtx, preset.id)` in `setup`). Scheduled agent turns now possess complete tool access (file editing, workspace exploration, shell commands, etc.) instead of running with bare chat sessions.
- **Per-Task Preset Override**: Tasks can explicitly configure an `agentPreset` identifier in the task form UI, REST API, or profile jobs (e.g. `coding`, `system`, `minimal`). When left empty, tasks automatically resolve to the harness's default preset.
- **Graceful Toolset Fallback**: If the `agentPresets` service is absent or an unknown preset ID is provided, the scheduler logs an informative warning and safely proceeds with basic model execution without aborting the scheduled task.

---

### 25. Persistent Execution Sessions & Context Continuity (`targetSessionId`, Added in v0.2.13, #143)
- **Continuous Conversation Context**: Tasks can configure a `targetSessionId`. When set, the scheduler resumes the existing session via `agents.resume()` instead of generating an isolated ephemeral session (`cron-exec-${id}-${uuid}`) on every tick. The agent retains conversational memory across runs, allowing periodic auditors or assistants to reference prior findings and outputs directly in context.
- **Context Window Protection & Session Rotation (`targetSessionReset`)**: To prevent unbounded context growth and token cost explosion over long schedules, tasks can set an automatic rotation policy:
  - `never`: Continues a single session thread indefinitely.
  - `daily`: Automatically rotates the session daily (`<id>-YYYY-MM-DD`).
  - `weekly`: Automatically rotates the session weekly (`<id>-YYYY-Www`).
  - Custom templating: Any `targetSessionId` containing `{{date}}` automatically interpolates today's date (`YYYY-MM-DD`).
- **Main Chat Visibility**: Persistent sessions are omitted from `workspaceRegistry.archiveSession()` and unflagged from `ephemeral`/`internal`, making them visible and interactable directly in the DeepSeek Harness chat interface.
- **Preset & Tooling Compatibility**: Resumed sessions automatically preserve and remount configured `agentPresets`, ensuring full access to workspace, terminal, and file tools on every turn.
- *Inspiration credit*: Community idea originally explored by [@RaulLazaro](https://github.com/RaulLazaro).

---

### 26. Reliability, Hardening & Self-Healing Maintenance Pack (v0.2.14, #145)
- **Automatic Retry Budget Reset**: Fixed retry exhaustion amnesia. When a task exhausts its configured retry attempts (`maxRetries`), its attempts counter is automatically cleared, ensuring that subsequent scheduled ticks retain their full retry budget. Any regular or manual execution also guarantees a clean retry budget on launch.
- **Zombie Queue Elimination**: Tasks paused via UI/API or deleted are immediately purged from the scheduler's concurrency waiting queue (`this.queue`). Additionally, when dequeuing tasks upon concurrency slot release, inactive or deleted tasks are safely skipped.
- **Bounded History Archive**: Long-running production instances with high-frequency cron tasks safely bound `tasks-history-archive.json` to the latest 1,000 runs per task, eliminating unbounded disk growth and synchronous JSON serialization lag.
- **Disaster Recovery & Store Auto-Backup**: `TaskStore` maintains an automatic atomic `.bak` copy of `tasks.json` on every successful save. In the event of process crash or file corruption, the store snapshots the corrupted file to `tasks.json.corrupted.<timestamp>` for forensic analysis and self-heals seamlessly from the backup.
- **Context Window Overflow Auto-Recovery**: For persistent sessions (`targetSessionId`), if an agent turn fails due to context window saturation (`context_length_exceeded`), the runner detects the overflow, archives the exhausted session, automatically rotates to a fresh session thread, and transparently retries execution without task failure.
- **Windows Process Tree Termination**: External process runners on Windows now execute `taskkill /pid <pid> /T /F` on task cancellation or timeout, preventing zombie background processes and orphan shells from lingering in the operating system.

---

### 27. Modal Dialog Viewport Bounds & Package Hygiene (v0.2.15, #153, #148, #151, #152)
- **Viewport Height Bounding & Sticky Footer**: Modal forms (including task creation, editing, and ready recipe presets) now strictly respect viewport boundaries with `max-height: min(90vh, calc(100vh - 36px))` and smooth internal scrolling. The modal action footer (`Cancel`, `Save`, `Create`) is pinned via sticky positioning (`position: sticky`), guaranteeing that critical buttons remain immediately accessible and never clipped regardless of form complexity or display scale.
- **Overlay Scroll Protection**: Modal overlays now provide safe viewport padding and overflow handling (`overflow-y: auto`), preventing flexbox centering clipping on small screens.
- **Package Weight Optimization**: Removed redundant documentation duplicates from npm distribution files, trimming tarball weight by over 32 kB and unpacked size by ~102 kB.
- **Cordis Client Inject Compliance**: Explicitly declared `locale` and `slots` dependencies in `package.json` client injection manifest (`dsh.client.inject`).

---



### 31. Quality & Preflight Hardening Pack (v0.2.19, #149, #152, #155, #156, #162)
- **Zero Empty Catch Blocks (#156)**: Implemented `lib/best-effort.js` matching standard architecture with synchronous/asynchronous error suppression, fallback value handling, and optional context logging. Eliminated all 63 empty catch blocks across runner, scheduler, store, and UI client scripts.
- **CI Workflows & Local Preflight Gate (#162)**: Added automated CI workflows (`.gitea/workflows/ci.yml` and `.github/workflows/ci.yml`) running test suites and enforcing a strict preflight gate (`scripts/ci-preflight.mjs`) that halts on any syntax error, empty catch, theme hardcoding, or leak attempt.
- **Theme Token Modernization (#149)**: Replaced all remaining raw `rgba(...)` declarations in UI styles and modals with native `color-mix(in srgb, var(--token) N%, transparent)`.
- **Plugin Manifest Declarations (#152)**: Updated `dsh.client.inject` in `package.json` to declare full package dependencies (`@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-slots`).
- **Production Export Integration (#155)**: Connected test-only exports (`findDestructiveRecipe` in `listRecipes`, `shouldNotifyTask` in `shouldSendToChannel`, and `TEMPLATE_VARIABLES` in `buildTemplateVars`) into active production pipelines.

---

### 30. Updater Localization in English & Chinese (v0.2.18, #160)
- **Settings Card Updater Localization (#160)**: Added native translations for all 10 in-app updater keys (`updater.title`, `updater.btnCheck`, `updater.checking`, `updater.btnUpdate`, `updater.updating`, `updater.desc`, `updater.current`, `updater.available`, `updater.upToDate`, `updater.success`) into English (`en`) and Chinese (`zh`) dictionaries in `lib/client-src/10-locales.js`. In accordance with DSH core plugin architecture, Russian localization is maintained externally via `dsh-russian-lang`.

---

### 29. Client Modular Decomposition & Theme Standardization (v0.2.17, #149, #150)
- **Modular Client Architecture (#150)**: Decomposed monolithic `lib/client.js` (~3950 lines) into 14 focused, single-responsibility fragments under `lib/client-src/` (none exceeding 580 lines). Integrated zero-dependency build script `scripts/build-client.mjs` wired into `package.json` (`build:client`, `pretest`). Development fragments are excluded from npm distribution via `"files": ["lib/*.js", ...]`.
- **DSH Theme Tokens & Visual Standardization (#149)**: Replaced inline styles on task type badges (`onSuccess`, `onFailure`, `heartbeat`, `targetSession`, `preflight`) with dedicated `.dsh-cron-tag-*` CSS classes powered by semantic `--dsh-cron-*` theme variables. Modal overlay now adapts dynamically using `var(--dsw-alias-bg-mask, rgba(0, 0, 0, 0.75))`, and keyframe pulse animations use theme variables without hardcoded RGBA.
- **Label Governance & Triage Audit (#95)**: Standardized 100% of repository issues and triage on the canonical repo-level label set.
- **Style Self-Healing on Dynamic DOM Sweeps (#263 / GH-4)**: Watches `<head>` and `<html>` via `MutationObserver` alongside a 2s backstop interval and `visibilitychange` listener (`startStyleSelfHeal`), automatically re-attaching or repairing the `<style id="dsh-cron-styles">` tag if swept by host head re-renders, theme switches, or neighbor cleanups.

---

### 28. In-App One-Click Auto-Updater & Error Resilience (v0.2.16, #147, #155, #156)
- **Plugin Self-Updater (#147)**: Added in-app one-click self-updating module (`lib/updater.js`) with `/api/dsh-cron/update` endpoint and dedicated Settings UI card. Automatically queries npm registry, compares semver versions including pre-releases, and upgrades `@goodandready/dsh-cron` in-place through the DSH CLI without manual SSH sessions. POST updates are protected via origin validation (`rejectCrossOrigin`).
- **Silent Failure Elimination (#156)**: Replaced silent empty catches with diagnostic logging: uncompleted import transaction rollbacks are surfaced to system logs with warning severity, dynamic core module fallback reasons are logged, and session opening failures inform the user with actionable notifications.
- **Dead Code & Export Hygiene (#155)**: Cleaned unused legacy helpers (`CHANNEL_LABELS`, `makeInspectAsk`), stripped unnecessary exports from 16 internal modules, and wired `supportsSilentRule` directly into execution pipeline.

---

## Requirements

- **DSH host:** `>=0.2.1-rc.2 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`, with the `webServer` and `tools` services.
- **Node.js:** 20 or newer.
- **Runtime dependency:** `croner` is installed automatically with the package.
- Optional DSH services (`llm`, `agents`, `credentials`, `workspaceRegistry`, `layout`, `settings`) are used when present and degrade gracefully when missing.

## 📦 Installation

Install into your DeepSeek Harness web profile:

```bash
dsh plugin --profile web add @goodandready/dsh-cron
```

Restart your DeepSeek Harness instance and refresh the browser.

---

## ⚙️ Configuration (`settings.yaml`)

Configuration can be applied in `settings.yaml` or managed interactively via the plugin settings card in DSH:

```yaml
# settings.yaml
dsh-cron:
  botToken: ""                 # Telegram Bot API token (kept secret; see notes)
  chatId: ""                   # Telegram chat ID that receives reports
  notifyTelegram: false        # deliver reports for every task globally
  onlyOnFailure: false         # deliver reports only for failed runs
  kanbanBaseUrl: "http://127.0.0.1:3000"  # dsh-kanban HTTP API base URL
  defaultTimezone: ""          # default IANA time zone for schedules (empty = server local)
  maxConcurrent: 2             # max parallel task runs (default 2, 0 = unlimited)
  heartbeatUrl: ""             # dead man's snitch URL pinged on the heartbeat interval
  heartbeatIntervalSec: 0      # heartbeat ping interval in seconds (0 = off)
  # --- delivery channels ---
  botTokenRef: ""              # credential NAME for the Telegram bot token
  template: ""                 # global message template, e.g. "⏰ {title} — {status}"
  channelTemplates: {}         # per-channel template overrides keyed by channel id
  deliveryTimeoutMs: 15000     # per-channel delivery timeout; slow channel = failure, others unaffected
  discordWebhookUrl: ""        # Discord webhook
  slackWebhookUrl: ""          # Slack incoming webhook
  ntfyUrl: "https://ntfy.sh"   # ntfy server; ntfyTopic / ntfyTokenRef
  ntfyTopic: ""
  ntfyTokenRef: ""
  barkServerUrl: "https://api.day.app"  # Bark server; barkKey = device key
  barkKey: ""
  pushplusUrl: "https://www.pushplus.plus/send"  # pushplusTokenRef
  pushplusTokenRef: ""
  ttsBaseUrl: "http://127.0.0.1:3080"   # dsh-tts base URL
  giteaBaseUrl: ""             # giteaRepo = owner/repo, giteaTokenRef = credential NAME
  giteaRepo: ""
  giteaTokenRef: ""
  # --- external REST API (#54) ---
  apiToken: ""                 # bearer token for the external /dsh-cron/api/* surface (masked; empty = 503)
```

#### Timers, Intervals & Concurrency Groups Hardening (0.2.39)

- **32-Bit Timer Overflow Protection**: One-shot tasks scheduled >24.85 days in the future (exceeding Node's 32-bit signed integer `setTimeout` limit of 2,147,483,647 ms) are safely executed via bounded timer chunking, preventing immediate misfires.
- **Persistent Relative One-Shot Deadlines**: Relative one-shot tasks (`in 30m`, `in 2h`) maintain their absolute target timestamp across daemon restarts, store reloads, pause/resume, and metadata edits. Deadlines are only recalculated upon explicit schedule modifications.
- **Strict Interval Validation & Normalization**: Unsupported irregular intervals exceeding 59 minutes (e.g. `every 90m`) are validated and rejected upfront with HTTP 400 before persisting. Clean hourly multiples (e.g. `every 120m` -> `every 2h`, `every 24h` -> `every 1d`) are automatically converted to valid cron patterns.
- **Unified Safe Concurrency Defaults**: The Config schema and TaskScheduler now uniformly default `maxConcurrent` to safe cap `2` (0 explicitly denotes unlimited).
- **Concurrency Group Pool Isolation**: Tasks configured with `concurrencyGroup` have per-group execution limits enforced during admission and queue draining (default 1 concurrent run per named group). Tasks in separate groups run concurrently up to `maxConcurrent`, while queued tasks drain as soon as group capacity becomes available.

## Configuration Parameters

| Parameter | Type | Default | Description |
|:---|:---|:---|:---|
| `botToken` | `string` | `""` | Telegram Bot API token. If left empty, the plugin tries to inherit the bot configured for `dsh-messenger-gateway` in the DSH settings as a best-effort fallback. Stored as a secret field; the UI only ever displays a masked value |
| `chatId` | `string` | `""` | Telegram chat ID that receives the reports. Empty value falls back to the first allowed chat of `dsh-messenger-gateway` |
| `notifyTelegram` | `boolean` | `false` | Global switch: deliver run reports to Telegram |
| `onlyOnFailure` | `boolean` | `false` | Global switch: deliver reports only for `error`/`timeout` runs |
| `kanbanBaseUrl` | `string` | `"http://127.0.0.1:3000"` | Base URL of the `dsh-kanban` HTTP API used for automatic card creation |
| `defaultTimezone` | `string` | `""` | Default IANA time zone for task schedules; empty = server local time |
| `maxConcurrent` | `number` | `2` | Cap on parallel task runs; extra runs are recorded as `skipped` (default 2, 0 = unlimited) |
| `heartbeatUrl` | `string` | `""` | Dead man's snitch URL pinged every `heartbeatIntervalSec` while the scheduler is alive |
| `heartbeatIntervalSec` | `number` | `0` | Heartbeat ping interval in seconds (0 = disabled) |
| `botTokenRef` | `string` | `""` | Name of the DSH credential holding the Telegram bot token; resolved at send time (falls back to `botToken`, then the messenger-gateway settings, then the `CRON_TELEGRAM_BOT_TOKEN` environment variable) |
| `template` | `string` | `""` | Global message template with `{title}`/`{status}`/`{duration}`/… placeholders; empty = built-in text |
| `channelTemplates` | `object` | `{}` | Per-channel template overrides keyed by channel id (`telegram`, `discord`, …) |
| `deliveryTimeoutMs` | `number` | `15000` | Per-channel delivery timeout; a slower endpoint is recorded as a delivery failure and does not delay the other channels or the next tick |
| `deliveryMode` | `string` | `"immediate"` | `immediate` or `digest` delivery mode (task field overrides global) |
| `quietHours` | `string` | `""` | Quiet-hours window (e.g. `22:00-08:00`, timezone-aware); non-critical notifications wait in the digest queue |
| `digestSchedule` | `string` | `""` | Digest flush schedule (cron or `hourly`/`daily`/`weekly`; empty = quiet-hours end) |
| `discordWebhookUrl` / `slackWebhookUrl` | `string` | `""` | Webhook URLs for the Discord and Slack channels |
| `ntfyUrl` / `ntfyTopic` / `ntfyTokenRef` | `string` | `"https://ntfy.sh"` / `""` / `""` | ntfy server, topic and an optional token credential name (sent as `Authorization: Bearer …`) |
| `barkServerUrl` / `barkKey` | `string` | `"https://api.day.app"` / `""` | Bark server and device key (key, title and text travel in the request path) |
| `pushplusUrl` / `pushplusTokenRef` | `string` | `"https://www.pushplus.plus/send"` / `""` | PushPlus endpoint (override for a self-hosted proxy) and token credential name |
| `ttsBaseUrl` | `string` | `"http://127.0.0.1:3080"` | Base URL of the `dsh-tts` plugin used for voice announcements |
| `giteaBaseUrl` / `giteaRepo` / `giteaTokenRef` | `string` | `""` | Gitea channel: base URL, `owner/repo`, and the credential name of the API token |
| `telegramAllowedChatIds` | `string` | `""` | Comma-separated list of Telegram chat or user IDs authorized to execute interactive bot commands |
| `apiToken` | `string` | `""` | Bearer token for the external `/dsh-cron/api/*` surface. Stored as a secret field and returned masked; empty disables the surface (503), a wrong value answers 401 |

Notes:

* Run history is capped at **50 entries per task** (fixed); each entry keeps up to 4000 characters of output.
* Tasks run in their configured **timezone** (`task.timezone`, falling back to `settings.defaultTimezone` or server local timezone); cron expressions are evaluated by `croner` against the resolved timezone.
* Tasks persist in the DSH data directory (`cron/tasks.json`) and survive restarts; missed one-shots are detected on startup. The data-dir chain (`DSH_DATA_DIR` → `DSH_HOME/data` → `~/.dsh/data`) skips cwd-relative paths and package-manager content stores (`.pnpm-store`): a store-hash reshuffle or `pnpm store prune` cannot orphan the task list. If the plugin previously stored data inside such a directory, it is migrated to the stable location automatically on the next start (the old files are kept).

---

## 🔌 HTTP API Reference

All endpoints are served by the DSH web server under `/dsh-cron/`. Endpoints are protected by a hardened HTTP source guard (`isTrustedRequest`): non-loopback remote callers require token authentication (`Authorization: Bearer <token>` or `x-dsh-cron-token`), and browser requests enforce strict `Host` and `Origin` matching, reject `Origin: null`, and restrict `Sec-Fetch-Site` to `same-origin` or `none`. Heartbeat ping routes strictly require the `POST` method. Task `GET` responses automatically redact sensitive fields (`env`, `httpHeaders`, `httpBody`, and webhook credentials — flat `webhookToken`/`webhookSecret` or nested in `webhookTrigger`) as `'[REDACTED]'`, and update operations preserve existing secrets when `'[REDACTED]'` is passed. Sanitized export files strip webhook credentials as well; read endpoints under `/dsh-cron/tasks/*` (including the raw-secret export) require a browser source or token; prompts above 100 000 characters are rejected with an explicit error on every write path. Creating `script`-type tasks over HTTP additionally requires the `x-dsh-cron-confirm: script` header, which forged cross-site posts cannot attach. Body size is capped at 1 MB.

| Method | Path | Description |
|:---|:---|:---|
| `GET` | `/dsh-cron/tasks` | List tasks; query params `status` (`all/active/paused/completed`), `query` (substring search). Returns tasks, recommendation templates and aggregated stats |
| `POST` | `/dsh-cron/tasks` | Create or update a task (`id` present → update). Requires `title`, `schedule`, `prompt` |
| `GET` | `/dsh-cron/tasks/:id/history` | Run history, `?limit=20` |
| `POST` | `/dsh-cron/tasks/:id/run` | Trigger an immediate manual run |
| `GET` | `/dsh-cron/tasks/:id/stream` | Real-time Server-Sent Events (SSE) execution log streaming with ring buffer (#336) |
| `POST` | `/dsh-cron/tasks/:id/pause` | Pause the schedule |
| `POST` | `/dsh-cron/tasks/:id/resume` | Resume the schedule |
| `POST` | `/dsh-cron/tasks/:id/toggle` | Toggle active/paused |
| `POST` | `/dsh-cron/tasks/:id/duplicate` | Creates a paused copy of a task: configuration copied, run state (history, counters, last run) reset |
| `GET` | `/dsh-cron/recipes` | Built-in recipe catalog: ready-to-use monitoring presets grouped by category, all read-only |
| `GET` | `/dsh-cron/tasks/export` | Versioned JSON document with task configuration only — no history or counters. Channels reference credentials by name, but a task-level `env` map or HTTP headers you typed in yourself are part of the configuration and therefore appear in the file |
| `POST` | `/dsh-cron/tasks/import` | Validates a document and applies it with `add`, `replace` or `skip`; supports a `dryRun` summary. Imported tasks always start **paused**, so a restore never fires until reviewed |
| `GET` | `/dsh-cron/import/formats` | Supported schedule import formats: `crontab`, `github-actions`, `kubernetes-cronjob` |
| `POST` | `/dsh-cron/import/schedule` | Parse pasted schedule text into paused draft tasks; `dryRun: true` previews without writing |
| `GET` | `/dsh-cron/schedule/simulate` | Forecast upcoming runs (`days`, `limit`), write-scope overlaps and duplicate schedules |
| `POST` | `/dsh-cron/schedule/chain-simulate` | Dry-run a chain from `taskId` with mocked outcomes (`mocks`, `maxDepth`) |
| `GET` | `/dsh-cron/incidents` | List SLO incidents (`?status=open|resolved|all`) |
| `POST` | `/dsh-cron/incidents/resolve` | Manually resolve an open incident (`{ id, by?, note? }`) |
| `POST` | `/dsh-cron/sessions/:sessionId/distill` | Build a reviewable task draft from a DSH session (`{ model?, provider?, maxMessages? }`) |
| `GET` / `PUT` / `PATCH` / `DELETE` | `/dsh-cron/tasks/:id/state` | Read, replace, merge or clear a task's KV state (64 KiB / 100 keys limit) |
| `DELETE` | `/dsh-cron/tasks/:id/state/:key` | Delete one task-state key |
| `GET` | `/dsh-cron/tasks/:id/runs/diff` | Compare two runs (`?from=<runId>&to=<runId>&format=unified|side-by-side`); defaults to the latest two |
| `POST` | `/dsh-cron/tasks/:id/runs/:runId/replay` | Run one replay-sandbox step with optional `{ overrides: { prompt, script, model, inputSnapshot } }`; cron side effects stay blocked |
| `GET` / `POST` | `/dsh-cron/notifications/flush` | Digest queue status / flush pending notifications immediately |
| `GET` | `/dsh-cron/cost-advisor` | Rank expensive recurring model tasks with candidate savings (`?days=7\|30`) |
| `POST` | `/dsh-cron/tasks/:id/model-benchmark` | Isolated A/B benchmark of `candidateModel` over 1–3 recent successful inputs (`sampleCount`, `candidateProvider`, `evaluateEquivalence`) |
| `POST` | `/dsh-cron/dag/apply` | Atomically apply DAG edge/barrier updates (`{ updates: [{ taskId, onSuccess?, onFailure?, dependsOn?, joinPolicy?, branchRules?, elseTask? }] }`); validates targets/cycles and rolls back on write failure |
| `GET` | `/dsh-cron/gitops/workspaces` | List registered workspaces available for GitOps Sync (`{ id, label }`, paths stay server-side) |
| `POST` | `/dsh-cron/gitops/plan` | Dry-run diff between tasks and `<workspace>/.dsh-cron` (`workspaceId`, optional `tag`); reports create/update/delete/conflict/unchanged and export candidates |
| `POST` | `/dsh-cron/gitops/export` | Write selected tasks as deterministic `.dsh-cron/<slug>.yaml` + `.prompt.md` pairs (`workspaceId`, optional `tag`); no git push |
| `POST` | `/dsh-cron/gitops/import` | Apply file changes to tasks (`workspaceId`, `tag?`, `deleteMissing: false` by default, `resolveConflicts` map `ui\|file`); code imports require `x-dsh-cron-confirm: script` |
| `PATCH` | `/dsh-cron/tasks/:id` | Partial update (whitelisted fields only: `title`, `schedule`, `prompt`, `type`, `delivery`, `provider`, `model`, runtime settings, `channels`, `template`, notification/timeout/overlap/kanban settings, `status`, `oneShot`) |
| `DELETE` | `/dsh-cron/tasks/:id` | Delete the task |
| `GET` | `/dsh-cron/models` | List LLM providers; `?provider=<id>` lists models |
| `POST` | `/dsh-cron/chat/start` | Start a "Create with DSH" agent session with the task-setup instructions |
| `GET` | `/dsh-cron/settings` | Client-safe settings (token masked) |
| `POST` | `/dsh-cron/settings` | Update integration settings (applied through the settings service) |
| `GET` | `/dsh-cron/heartbeat` | Liveness probe: active task count, last run time, server time |
| `POST` | `/dsh-cron/telegram/test` | Send a Telegram test message |
| `POST` | `/dsh-cron/kanban/test` | Create a Kanban connectivity-test card |
| `*` | `/dsh-cron/action/:id/:action` | Legacy alias for the task action routes (`run`, `toggle`, `delete`, `history`) |
| `GET` | `/dsh-cron/metrics` | Prometheus text exposition of task and run counters — never prompts or output (#53) |
| `GET` / `POST` | `/api/dsh-cron/update` | One-click plugin self-updater: query registry version and in-place upgrade (#147) |
| `GET` / `POST` | `/dsh-cron/api/tasks` | External token-guarded surface: list / create-or-update (#54) |
| `GET` / `DELETE` | `/dsh-cron/api/tasks/:id` | External token-guarded surface: read / delete (#54) |
| `POST` | `/dsh-cron/api/tasks/:id/run` | External token-guarded surface: force a run (#54) |
| `POST` | `/dsh-cron/webhook/:id` | Incoming webhook trigger: trigger task with HMAC SHA-256 / Bearer token authentication, debouncing and JSON payload prompt interpolation (#348) |
| `POST` | `/dsh-cron/api/webhook/:id` | External token-guarded incoming webhook trigger (#348) |

---

### ⚡ Adaptive Polling & Exponential Backoff (#329)

Save LLM tokens and API quotas on watcher tasks by dynamically slowing down execution when no changes occur:

```json
"adaptive": {
  "enabled": true,
  "minInterval": "5m",
  "maxInterval": "2h",
  "backoffFactor": 1.5,
  "idleRunsThreshold": 3
}
```
- Multiplies interval by `backoffFactor` up to `maxInterval` after `idleRunsThreshold` silent or unchanged runs.
- Instantly resets to `minInterval` as soon as real changes or non-silent output are detected.

### 🔄 Session Resumption & GUI Session Naming (#346, GH #9, #354, GH #10, Added in v0.3.8, Patched in v0.3.9)

- **HTTP API `sessionTitle` Persistence (v0.3.10, #354, GH #10, PR #11)**: Tasks created or updated via HTTP endpoints (`POST /dsh-cron/tasks` and `POST /dsh-cron/api/tasks`) now reliably forward and persist `sessionTitle` into the task store and runner, mirroring the `cron` tool and PATCH pathways.

- **Universal Host Resumption (`resumeSessionId`)**: DeepSeek Harness host `0.2.0-rc.2+` specifies `readonly resumeSessionId: SessionId` on `agents.resume()`. The runner now passes both `resumeSessionId` and `sessionId`, guaranteeing seamless session resumption across all DSH core versions without falling back to recreating sessions that already exist.
- **Enhanced Diagnostics on Failure**: When an existing session cannot be resumed, `dsh-cron` logs an actionable warning and, if recreating the session fails, surfaces the underlying resume error in the task run output.
- **Automatic GUI Session Naming (`sessionTitle`)**: Executed or resumed sessions now integrate with the host's `sessionTitle` service. Tasks can specify an explicit `sessionTitle` (or begin `task.title` with `[...]`) to automatically label the session in the DeepSeek Harness navigation sidebar instead of leaving it untitled (`cron-exec-...`).

### 📺 Real-Time Streaming Logs via SSE (#336)

Connect to `GET /dsh-cron/tasks/:id/stream` using Server-Sent Events (SSE) to receive live stdout/stderr chunks and execution completion events with an automatic 500-line ring buffer.

### 🪝 Incoming HTTP Webhook Triggers (#348)

Execute tasks instantaneously on external events via incoming HTTP POST requests with enterprise-grade security and dynamic template interpolation:

- **Authentication & Verification**: Supports HMAC SHA-256 signatures (`x-hub-signature-256` or `x-signature-sha256`) using task-level `webhookSecret`, bearer tokens passed via headers (`x-dsh-cron-webhook-token`, `x-webhook-token`, `Authorization: Bearer <token>`) against task `webhookToken` or master `apiToken`. Query parameter token authentication (`?token=`) is strictly rejected to prevent secret leakage in proxy logs and browser history (#358). Fail-closed security rejects unconfigured webhooks.
- **Fail-Closed API Authentication**: All REST routes verify callers via DSH `ctx.connection.requestRejection(req)`, token verification, and loopback verification. Requests without socket/remoteAddress and without valid authentication are strictly rejected with 401/403, preventing remote unauthenticated state modification and RCE (#357).
- **Deep JSON Payload Interpolation**: Dynamic prompt variables resolve incoming payload fields using dot notation (`{webhook.body.repository.full_name}`, `{webhook.headers.x_github_event}`, `{webhook.query.ref}`, `{webhook.body}`).
- **Script Environment Injection**: Script and shell tasks automatically receive the raw request body and headers in `DSH_CRON_WEBHOOK_BODY` and `DSH_CRON_WEBHOOK_HEADERS`.
- **Anti-Spam Debouncing**: Configurable per-task `webhookDebounceMs` (default 500ms) guarantees protection against webhook storms and burst duplicate executions.

### 🗣️ Multi-Lingual Natural Language Scheduling (#349)

Define schedules naturally in conversation, tool calls, and API inputs in English and Russian without wrestling with cron syntax:

- **Intervals**: `"every 15 minutes"`, `"каждые 30 минут"`, `"every 2 hours"`, `"каждые 4 часа"`.
- **Daily & Time-of-Day**: `"every day at 9:00"`, `"каждый день в 18:30"`, `"every morning at 8am"`, `"каждый вечер в 21:00"`, `"at midnight"`, `"в полночь"`, `"at noon"`, `"в полдень"`.
- **Weekdays & Weekends**: `"every weekday at 9:00"`, `"по будням в 10:00"`, `"on weekends at noon"`, `"по выходным в 12:00"`.
- **Days of the Week**: `"every Monday at 10am"`, `"каждую пятницу в 17:00"`, `"every Tuesday and Thursday at 14:00"`.
- **Relative One-Shots**: `"in 15 minutes"`, `"через 2 часа"`, `"in 3 days at 10:00"`, `"через 30 минут"`.

The dedicated parser (`lib/nl-schedule.js`) translates expressions into strict Croner expressions or deterministic one-shot execution timestamps seamlessly.

---

## 🖼️ Visual verification

The exact 0.4.0 release candidate in the light theme with synthetic task and workspace data: the interactive SVG DAG editor in Edit mode with ports and the Merge barrier popover, cycle blocking with a red conflict preview, the GitOps Sync diff plan with conflict resolution, task Tags / Include in GitOps repo export fields, and the applied Pull result.

![dsh-cron 0.4.0 visual acceptance](media/visual-verification.png)

## 🧪 Testing & Preflight Verification

Run the automated test suite covering schedule parsing, the scheduler engine, atomic storage, HTTP helpers, notifications and tool contracts:

```bash
npm test
```

Run the local preflight gate to verify syntax, zero empty catch blocks, theme token compliance, package boundaries and leak protection:

```bash
node scripts/ci-preflight.mjs
```

---

## 📄 License

MIT © [GooDAnDReaDY](https://github.com/GooDAnDReaDY)

### Event-Driven Wake Triggers (v0.3.33)

Wake agent tasks reactively based on local events:
- **File Count Threshold**: trigger when `>= N` matching files appear in a directory (batch processing).
- **Marker / Flag File**: trigger when a flag file (e.g., `build.ready`) appears, with automatic consumption.
- **Process Exit**: monitor a PID or `.pid` file and trigger post-processing as soon as the background job completes.
Context is automatically injected into prompts (`{{trigger.type}}`, `{{trigger.fileCount}}`) and process environment variables (`DSH_CRON_WAKE_TYPE`, `DSH_CRON_WAKE_PATH`).

### Time-Boxing & Work Windows (v0.3.34)

- **Time-Boxing (`timeBoxMinutes`)**: Set a maximum wall-clock execution limit per run. When exceeded, the agent turn aborts gracefully.
- **Work Windows (`workWindow`)**: Restrict resource-intensive tasks to run only within specific hours (e.g., `22:00-07:00`) or days.
- **Outside Policy**: Choose to either `skip` runs outside the window or `defer` execution until the window opens.

### Daily & Morning Digest (v0.3.35)

- **Dedicated Digest Tasks (`type: "digest"`)**: Schedule consolidated summary reports (e.g., daily at 09:00 AM) that aggregate runs, errors, token usage, and cost across all tasks.
- **REST API**: Inspect digests on-demand via `GET /dsh-cron/digest` or trigger delivery via `POST /dsh-cron/digest/send`.
- **Channel Routing**: Automatically delivers formatted summaries to Telegram, Feishu, or webhook channels.

### Cron-as-Code (`.dsh/cron.yaml`)
Declare recurring tasks directly in your repository. `dsh-cron` automatically detects and synchronizes `.dsh/cron.yaml`, `.dsh/cron.yml`, or `.dsh/cron.json`:
```yaml
tasks:
  - id: nightly-audit
    title: Nightly Security Audit
    schedule: "0 2 * * *"
    command: npm audit
    timeBoxMinutes: 15
```
Git-managed tasks are isolated with zero interference to manual GUI tasks.

### In-Session Quick Action Bar
Control scheduled workflows directly within active DSH chat sessions (`conversation.session.header.actions`):
- **Turn into Recurring Task (`+ Cron`)**: Turn any ongoing discussion or prompt into an automated recurring schedule with pre-populated parameters.
- **Live Status & Run Now**: View associated task execution status directly in the conversation header and trigger immediate runs with a single click.

### Security & Safe Execution
- **Hardened Path Validation**: Wake trigger markers and file watchers strictly disallow access to system directories (`/etc`, `/proc`, `/sys`, `C:\Windows`).
- **SSRF Guard**: Automated blocking of cloud metadata endpoints (`169.254.169.254`).
