## 0.4.1 (2026-12-27)

### Compatibility
- DSH `0.4.0-rc.1`: `engines.dsh` and DSH `@deepseek-ai/dsh-*` peer ranges extended with `>=0.4.0-rc.1 <0.5.0-0` while preserving 0.2/0.3 support (#548).
- Verified DSH 0.4 runtime/UI contracts and added semver regression coverage.

## 0.4.0 (2026-12-26)

Full audit after the four-release cycle (0.3.67–0.3.70): scheduler/store reliability, GitOps/DAG safety and UI consistency fixes.

### Fixed
- **Scheduler & store**: superseded/aborted runs no longer release a newer run's slot or write-scope lock; `pauseTask`/`removeTask` release stale scope locks; `scheduler.runner` is assigned so input-hash uses the task cwd; `timeoutSeconds`/`executionTimeoutMs` are capped at `2147483647` ms in schema and runtimes; retry `attempts` reset only after `beginRun` succeeds; deferred work-window runs release the slot and drain the queue; `logStreamer` ignores events from an older `runId`; digest flush groups by channel set and restores only failed groups; task-level `quietHours` gets its own digest deadline; monthly archive pruning honors the largest declared `maxArchiveMonths`; an async store rename can no longer leave disk stale after an interleaved synchronous save.
- **GitOps & DAG**: raw secrets in string `httpHeaders`/`httpBody` (JSON or raw text) are rejected; UI-only store edits are reported as conflicts instead of being silently overwritten; hand-written YAML without `scheduleText` hashes consistently; import is transactional (rollback of task/history/task-state/manifest, projected DAG/cycle validation, reserved ID refusal, slug collision avoidance, 500-file/10 MiB limits and single-pass reads); `x-dsh-cron-confirm: script` is required only when the import actually applies a code-executing task; decision nodes can no longer mix Branch/else with Success/Failure edges (client and runtime fallback to standard `onSuccess`/`onFailure` when no branch matches and no `elseTask` is set).
- **Client UI**: settings save is gated on a successful settings load (error banner, disabled Save); Escape closes diff/replay modals first and invokes the latest dirty-check closure; edit modal takes an initial form snapshot (no false discard prompt on untouched Cancel); quick-action bar refreshes when `visible` changes; task highlight waits for the panel to open; GitOps tag edits clear stale conflict resolutions and Pull requires a fresh plan; DAG nodes/edges are keyboard-accessible with ARIA labels and focus-visible styles; CSS theme tokens apply to `[data-dsh-plugin="dsh-cron"]` surfaces too.
- **Bundle**: `lib/client.js` is 255,198 B (below the 256,000 B soft target and 262,144 B hard limit); repeated `dsh-cron-form-group` literal extracted to `CLS_FORM_GROUP`. Tests: new `test/audit-0.4.0.test.mjs` plus GitOps/UI regression cases and notification digest coverage.

## 0.3.70 (2026-12-26)

Release 4 of the four-release cycle — interactive DAG builder (#538) and GitOps Sync (#539):

### Added
- **Interactive DAG builder (#538)**: the chain graph modal now has a **View / Edit** toggle. Edit mode renders an interactive SVG graph over a deterministic layered layout with clickable **Success / Failure / Branch / Depends** ports, a live preview line, clickable edges with **×** removal, a **Merge barrier** popover (`all_success` / `any_success` for `joinPolicy`), **Add existing task** and **New task** (prefilled parent dependency), **Undo**, **Discard**, and **Save Graph**. Client-side cycle detection blocks conflicting edges with a red dashed prospective edge and highlighted nodes; the server repeats validation atomically on `POST /dsh-cron/dag/apply` (schema validation, config-owned refusal 409, rollback on persistence error, rescheduling active tasks, cycle details in 400 responses). Existing read-only status/checkpoint/retry behavior stays intact for task and run graphs.
- **GitOps Sync (#539)**: new `lib/gitops-sync.js` stores synced tasks as deterministic `.dsh-cron/<slug>.yaml` + `<slug>.prompt.md` pairs (`promptFile` reference, fixed field ordering, no external YAML dependency). Tasks are selected by tag or `syncToRepo: true`. `plan` reports create/update/delete/conflict/unchanged using `lastSyncedHash` in `.dsh-cron/.sync-state.json`; conflicts require an explicit `ui` or `file` resolution; imports preserve task run history/statistics and default `deleteMissing: false`. Export/import reject raw secrets (short env/header values included), allow `credential://` references, validate paths inside `<workspace>/.dsh-cron` including symlinks, and never run git commands. New routes `GET /dsh-cron/gitops/workspaces`, `POST /dsh-cron/gitops/{plan,export,import}`; workspace paths stay server-side and code imports require `x-dsh-cron-confirm: script`. Task fields `tags` and `syncToRepo` are supported in schema, create/patch/tool APIs and the task form.
- **Import / Export window and GitOps UI (#539)**: toolbar export/import now opens an **Import / Export** modal with **JSON** and **GitOps Sync** tabs. GitOps Sync provides a registered workspace selector, optional tag filter, **Refresh plan**, **Export** and **Pull** buttons, export candidate preview, plan summary, change rows and per-conflict **Keep UI / Keep file** selectors.

### Fixed / Audit
- Client bundle stays under the 256 KiB limit (253,926 B): DAG/GitOps styles moved to `lib/client.css`, classes/short locale keys compacted, and `keepNames` removed from esbuild (its helper cost ~8 KiB); bundle contract tests continue to use unminified `lib/client-src` and stable literals/behavior.
- GitOps secret detection rejects any non-empty raw value under secret env/header keys, not only long token-shaped strings; symlink and realpath checks close path escapes; plan/hash normalization strips schema defaults to avoid phantom updates after validation.
- DAG apply validates only updated tasks' targets (not unrelated legacy dangling edges) and checks the full resulting graph for cycles; task form dirty snapshots include `tags`/`syncToRepo`; new UI visibility switches `showDagBuilder` and `showGitOpsSync` can hide the editor/tab without disabling APIs.

### Tests
- New suites `test/dag-builder-api.test.mjs`, `test/gitops-sync.test.mjs` and `test/dag-gitops-ui.test.mjs`; total 956 tests passing. Test server candidate verified with real DAG/GitOps API round-trip; preflight PASS; deep security scan 0 findings.

## 0.3.69 (2026-12-26)

Release 3 of the four-release cycle — notification batching/escalation (#536) and model downgrade advisor (#537):

### Added
- **Notification batching and quiet hours (#536)**: new `lib/notification-queue.js` with persistent FIFO queue (`notification-queue.json`, cap 200) and grouped digest rendering with chunk splitting under chat length limits. Global settings `deliveryMode` (`immediate` default | `digest`), `quietHours` (e.g. `22:00-08:00`, timezone-aware), `digestSchedule` (cron or `hourly`/`daily`/`weekly`), task-level overrides (`deliveryMode`, `quietHours`, `digestSchedule`), scheduler timer for scheduled flushes, `GET/POST /dsh-cron/notifications/flush` (status and manual flush), and a **Flush digest now** button in the delivery settings card.
- **Alert escalation (#536)**: task field `escalation: { notifyAfterFailures, urgentAfterFailures?, notifyOnRecovery }` with persisted `consecutiveFailures`; failures below threshold are recorded silently, `urgentAfterFailures` bypasses quiet hours/digest, and the first success after a failure series sends a short recovery notice. Burn Guard alerts are always urgent.
- **Model downgrade advisor (#537)**: new `lib/cost-advisor.js` ranks expensive recurring model tasks (7/30 days, `minRuns`, `minSuccessRate`, `minCostUsd`/`minCostShare`) over dynamically discovered DSH providers/models, with savings forecasts when model pricing metadata is available. New `GET /dsh-cron/cost-advisor`, `POST /dsh-cron/tasks/:id/model-benchmark` (1–3 recent successful inputs, isolated read-only replay with budgets and optional equivalence scoring), and a **Cost Optimization** block in the Analytics Digest modal with candidate selection, side-by-side outputs, savings and one-click **Switch task to this model**.
- **UI and locales**: Quiet hours/digest settings in the delivery form, escalation fields in the task form, Cost Optimization UI; new English/Chinese strings sent to `goodandready/dsh-russian-lang`.

### Fixed / Audit
- Client bundle identifier minification (`minifyIdentifiers: true` + `keepNames: true`) reduces `lib/client.js` to ~234 KiB, creating headroom for the remaining releases while preserving function names; bundle contract tests now assert on unminified client sources/stable string literals and runtime behavior instead of renamed identifiers.
- Task form dirty-state snapshot includes escalation fields; escalation values normalize on create/patch/HTTP paths; digest output is generated under the template engine's 2000-character field cap.

### Tests
- New suites `test/notification-digest-escalation.test.mjs` and `test/cost-advisor.test.mjs`; total 941 tests passing. Preflight PASS; deep security scan 0 findings.

## 0.3.68 (2026-12-26)

Release 2 of the four-release cycle — run-to-run diff/semantic drift (#534) and replay/time-travel sandbox (#535):

### Added
- **Run-to-run diff (#534)**: `GET /dsh-cron/tasks/:id/runs/diff?from=&to=&format=unified|side-by-side` returns bounded line-by-line diff (64 KiB/3000 lines per side, LCS fallback above 2M cells) with metric deltas (`durationMs`, `tokensIn`, `tokensOut`, `costUsd`, `status`). History rows gain a **Compare** button and modal with run selectors and theme-token added/removed highlighting.
- **Semantic change filter (#534)**: task field `semanticDiff` (`enabled`, optional `model`, `threshold: material|any`, `ignoreTimestamps`); normalized equality skips LLM and delivery, a classifier verdict suppresses unchanged notifications (`suppressed: "semantic_unchanged"` in history and a UI badge) and prefixes a "What changed" summary to notifications when changed. Model/parse errors fail open and warnings are logged.
- **Replay / time-travel sandbox (#535)**: every run persists a compact sanitized `inputSnapshot` (trigger type, webhook payload with redacted credentials, file event, previous outputs, state snapshot, rendered prompt; max 16 KiB). `POST /dsh-cron/tasks/:id/runs/:runId/replay` executes one step with prompt/script/model/snapshot overrides, blocks notifications/downstream tasks/schedule/state mutations, enforces burn and global budgets, and returns rendered prompt, output, exit code, status, usage/cost, branch decision and simulated side effects. History rows gain **Replay in Sandbox** and the modal supports editable prompt/JSON plus **Apply prompt to task**.
- **Toggleable debug UI**: plugin settings add independent visibility switches `showRunCompare`, `showRunReplay`, `showSemanticBadge` and `showSemanticDiff` (default on) for the new history buttons, suppressed badge and task-form semantic filter; hiding a control never disables the API, snapshots or scheduler. Settings persist across restarts.

### Fixed / Audit
- Skill preflight hygiene: 36 comment-only empty catch blocks replaced with explicit debug logging; README feature documentation moved from version bullets into semantic sections (EN/ZH/RU); DESIGN.md route policy and publication scope documented; client bundle kept under the 256 KiB hard limit (261,548 B) via CSS icon masks, shared CSS utility classes and generic visibility-token loops.
- Replay route validates `overrides` shape, rejects non-object bodies, and sanitizes user-edited snapshots before execution. Semantic comparison uses bounded 4000-character outputs matching history storage. Fixed a recursive client translation helper (`K`) before release and removed a duplicate React prop in run history.

### Tests
- New suites `test/run-diff.test.mjs`, `test/replay.test.mjs` and `test/run-debug-ui-visibility.test.mjs`; total 924 tests passing. Preflight PASS; deep security scan 0 findings.

## 0.3.67 (2026-12-26)

Release 1 of the four-release cycle — session-to-cron distillation (#532) and shared task KV state (#533):

### Added
- **Session-to-Cron distillation (#532)**: `lib/session-distiller.js` reads bounded session history through the host session service (`sessionController.events`, with a live-session fallback), sanitizes secrets before and after the model call, requests a strict JSON draft (`name`, `prompt`, `schedule`, `runtime`, `workspaceId`, `cwd`, `preflight`, `warnings`), validates the suggested schedule and workspace, and fails closed on missing sessions, invalid JSON or unavailable models. New `POST /dsh-cron/sessions/:sessionId/distill` route; the task modal opened from a session has a "Distill from session" action with loading/cancel and a warnings banner, filling fields for manual review and save only. The `+ Cron` session preset now actually propagates `targetSessionId` into the form.
- **Task KV state (#533)**: `lib/store/task-state.js` stores per-task (`task:<id>`) and optional shared (`shared:<namespace>`) JSON state under `<data-dir>/task-state/` with atomic temp+fsync+rename writes, 64 KiB / 100-key / depth / node limits, prototype-pollution guards, raw-secret rejection and automatic cleanup when a task is deleted. `lib/prompt-interpolation.js` supports `{{state.key}}`, `{{state.nested.key}}`, `{state.key}` and `{{state.key|default}}` (missing keys render empty/default), exposes `DSH_CRON_STATE_JSON`, and local script/node/python runs get a pre-populated `DSH_CRON_STATE_FILE` handoff; stdout markers `DSH_CRON_STATE_UPDATE:` (merge) and `DSH_CRON_STATE_REPLACE:` (replace) apply only to external runtimes and are stripped from output. The unified `cron` tool accepts `state_get`, `state_set`, `state_delete` (aliases `cron_state_get`/`cron_state_set`/`cron_state_delete`), bound to the running task session (ambiguous shared-session bindings fail closed) with `sharedNamespace` for shared state.
- **State HTTP API & UI (#533)**: `GET/PUT/PATCH/DELETE /dsh-cron/tasks/:id/state` and `DELETE /dsh-cron/tasks/:id/state/:key`; the edit-task modal has a "State (KV)" tab with key-value table, updated time, Edit JSON and Reset state. New English/Chinese strings; client bundle 260,087 B (<256 KiB).

### Fixed
- Session quick action `+ Cron` dropped `targetSessionId` because the preset branch never copied it into the form state.
- Client code-execution confirmation header now also covers `shell` preflight checks, matching the server's `isCodeExecutionIntroduced` gate.

### Tests
- New suites `test/task-state.test.mjs` and `test/session-distiller.test.mjs`; coalesced `LLM` cancellation and state isolation regressions. Preflight PASS; deep security scan 0 findings.

## 0.3.66 (2026-12-26)

Ports of external GitHub PRs #34, #35 and #36 (with an audited rewrite of #36):

### Fixed
- **Resumed/borrowed persistent session model route (GitHub #34)**: after the session becomes idle and before `followup()`, the requested `prep.provider`/`prep.model` (including a fallback retry and `reasoningEffort`) is applied through `AgentModel.select()` when `current()` differs. Same-route runs stay write-free, legacy hosts without `select` log one warning, and `select()` errors propagate instead of silently using the recorded route.
- **Live prompt anchors during a run (GitHub #35)**: `finishRun()` no longer copies the run-start `promptVersion`/`promptHistory` snapshot over the live task. The outcome is recorded on the version that actually executed inside the live history; edits made while the run was in flight keep their new anchors and entries, and an executed version already evicted from the 20-entry window is skipped rather than resurrected.

### Added
- **Auto-resume run accounting (GitHub #36, improved)**: session-targeting agent runs persist an fsynced `interruptedRun` marker before execution. After a host restart where DSH `session-auto-resume` continues the same session, a bounded watcher incrementally reads the DSH session log (multi-frame zstd or plain JSONL), accepts the first terminal `turn/end` belonging to a `session-auto-resume` continuation (interrupted/aborted turns and interactive user turns are ignored), and replaces the journal's `uncertain` placeholder with the real success/error record (actual duration, `finishedAt`, assistant output or error, `resumedAfterRestart` provenance) plus a terminal journal event. Missing logs time out to `error` (never a guessed success); manual `resolveUncertain` decisions are never overwritten; inactive task markers are cleared at start; watchers stop on stopAll/pause/remove; interrupted one-shots are reconciled without a duplicate run. A notification/delivery is not generated for the reconciled outcome.
- `lib/resumed-run.js`: DSH-compatible session-id segment encoding, concatenated zstd frame scanner, path-confined log lookup, incremental reader and source-aware auto-resume turn tracker.

### Tests
- New regressions: PR #34 (6), PR #35 (6), PR #36 (13); total 882 passing. Preflight PASS; deep security scan 0 findings.

## 0.3.65 (2026-12-25)

Growth pack (issue #530) — five production capabilities plus security hardening:

### Added
- **Durable runs (#530 item 1)**: run journal moved to a side file `run-journal.jsonl` with fsync per event; recovery rehydrates QUEUED/RUNNING entries lost inside the debounce window and compacts the journal. `runId` is passed through execution and delivery. External runtimes expose `DSH_CRON_RUN_ID`/`DSH_CRON_TASK_ID`; HTTP adds `X-DSH-Cron-Run-Id`/`X-DSH-Cron-Task-Id` (explicit task headers win). Redelivery skips channels that already received the run (`markDelivered`/`hasDelivered`).
- **Cost-aware gate (#530 item 2)**: `predictRunCost` averages the last 5 priced runs; task field `maxRunCostUsd`; a predicted cost above the limit skips the run with reason `predicted_cost`; prediction is persisted in history (`predictedCostUsd`) and shown in the panel.
- **Schedule importers (#530 item 3)**: `lib/importers.js` parses crontab, GitHub Actions `on.schedule` and Kubernetes CronJob manifests into paused draft tasks (`origin: import:<format>`); `GET /dsh-cron/import/formats`, `POST /dsh-cron/import/schedule` (with `dryRun`) and a panel import modal.
- **Schedule simulator (#530 item 4)**: `lib/schedule-sim.js` predicts the next runs, reports write-scope overlaps and duplicate schedules, and dry-runs chains with mocked outcomes (`branchRules`/`elseTask`/`onSuccess`/`onFailure`, cycle warnings); `GET /dsh-cron/schedule/simulate`, `POST /dsh-cron/schedule/chain-simulate` and a panel Simulate modal.
- **SLO & incidents (#530 item 5)**: task field `slo` (`successRatePct`, `minRuns`, `windowHours`, `maxAgeMinutes`, `notifyOnBreach`) evaluated after each run and on the heartbeat sweep; `lib/incidents.js` opens one incident per task + kind, auto-resolves on recovery, persists in the store (cap 200) and notifies the task channels once; `GET /dsh-cron/incidents`, `POST /dsh-cron/incidents/resolve` and an open-incidents badge/modal in the panel.

### Security
- Preflight and self-healing commands run through `lib/shell-command.js` (spawn argv, fixed shell instead of `$SHELL`/`ComSpec`, output cap and timeout).
- Updater install arguments validated inline in `lib/updater-install.js` (option-like values rejected, `--` before the package spec, shell disabled); `hashPath` skips symlinks and stays inside the hashed root; runner shell path no longer depends on environment variables.
- esbuild `charset: 'utf8'` preserves the zh dictionary as UTF-8 literals — client bundle 251 425 B instead of 261 998 B.

### Tests
- 846 tests passing (growth pack items 1–3: 6+5+7; items 4–5: 8+8; hardening: 5); deep security scan: 0 findings.

## 0.3.64 (2026-12-24)

### Added
- Vendored internal dsh-plugin-kit 0.2.0 into lib/kit/ (no runtime package dependency).
- Standard files and scripts/dsh-plugin-check.mjs; npm run check:self.

## 0.3.63 (2026-12-21)

- feat(agent): per-task `reasoningEffort` for `llm`, `skill` and `workflow` tasks (GitHub #33, #520) — stored through schema/API/tool/export, passed in `agentOptions` on `agents.create`/`agents.resume`, exposed in the form from the selected model's `reasoning.efforts` via `GET /dsh-cron/models`, and ignored for non-agent runtimes.
- fix(updater): resolve the profile directory from `DSH_HOME`, the selected/named profile or an explicit `DSH_PROFILE_DIR`, align the spawned CLI `cwd`/`--profile`/environment, and disable automatic installation on profile-name/directory conflicts (#521).
- fix(http): fall back to `conn.isTrustedRequest` + unchecked `connection.authentication.authenticate` when `conn.admit` throws the Cordis inject error on DSH 0.3, restoring authenticated `/dsh-cron/tasks` and `/dsh-cron/settings` (403 regression from #517, #525).

## 0.3.62 (2026-12-19)

- DSH 0.3 (#516): public health/metrics/locales/client.css routes declare explicit auth anonymous.
- Security (#517): Desktop shell detection relies on verified DSH connection admission instead of unverified UA/cookie/headers; forged markers fail closed.
- Hygiene (#518): replaced 11 silent error-suppression sites with noteSuppressed debug logging.

## 0.3.61 (2026-12-17)

- Security: source-gate теперь покрывает все приватные read-маршруты `/dsh-cron/*` (включая alias `/action`, history, runs, chains, digest, analytics, settings), а не только `/tasks`; публичными оставлены health/static/metrics (Fixes #488).
- Security: SSRF-защита от cloud metadata проверяет каждый редирект (manual redirect + валидация `Location`) в HTTP-рантайме и preflight (Fixes #497).
- Fix: тип задачи `swarm` добавлен в `TASK_TYPES`/`AGENT_TASK_TYPES`, выполняется через `executeSwarmTask`; swarm-подзадачи code-типов требуют подтверждения как code-executing (Fixes #489).
- Fix: Cron-as-Code подключён к жизненному циклу (обнаружение воркспейсов при старте/появлении registry), reconciled-задачи ставятся/снимаются с планировщика, watcher обрабатывает ошибки, `origin` отражает реальный файл (Fixes #490).
- Fix: `timeBoxMinutes` реально ограничивает дедлайн выполнения ниже `timeoutSeconds` (Fixes #491).
- Fix: `dispatchDigest` использует корректные ключи настроек (`botToken`/`botTokenRef`, `chatId`) и объектный вызов `sendTelegramMessage`; `POST /dsh-cron/digest` доставляет отчёт и сообщает об ошибках (Fixes #492).
- Fix: `archiveHistoryRuns` сохраняет overflow-историю при ошибке записи архива, делает fallback на копирование при Windows `EPERM` и не теряет данные (Fixes #493).
- Fix: workWindow использует task.timezone → defaultTimezone → локальную зону вместо жёсткого UTC (Fixes #494).
- Fix: живое изменение `defaultTimezone` переармирует активные cron-задачи, увеличение `maxConcurrent` будит очередь (Fixes #495).
- Fix: обработчики git-diff/apply, doctor apply/revert/diagnose и analytics POST прекращают работу после ошибки `readBody` (400), без побочных действий и второго ответа (Fixes #496).
- Fix: Feishu-канал резолвит `feishuSecretRef` и использует его для подписи; поле добавлено в карточку настроек и локали (Fixes #498).
- Fix: невыбранные ветви decision-ноды, включая `elseTask`, получают skipped-снапшот — join-барьер all_success больше не зависает (Fixes #499).
- Fix: исходящие вызовы вне слоя доставки (telegram/kanban test, analytics webhook, heartbeat, callback query, LLM actions) ограничены таймаутом (Fixes #500).
- Fix: HTTP create/patch/import проходят единую `TaskSchema`-валидацию; невалидные типы полей отклоняются до записи (Fixes #501).
- Fix: `POST /dsh-cron/analytics` резолвит `botTokenRef`, не читает несуществующий `settings.webhookUrl`, а UI не показывает «Sent!» при пустой доставке (Fixes #505).
- Fix: GlobalBudgetManager не учитывает задачи без provider/model в лимитах чужого provider/model (Fixes #506).
- Fix client: `shellOverlayStillMounted` вынесен в общую область видимости — панель больше не падает ReferenceError после закрытия shell.overlay (Fixes #507).
- Fix: заявленная настройка `prReviewerEnabled` удалена из Config/документации как мёртвая (Fixes #504).
- CI/Tests: Windows-совместимость тестов (fileURLToPath, USERPROFILE), ESLint no-undef добавлен в devDependencies и реально выполняется, регрессионные тесты на все исправления (Fixes #502, #503).
- Docs: добавлена секция Requirements во все три README (DSH ≥0.2.1-rc.2, Node.js 20+, runtime-зависимость croner, опциональные сервисы) с точным диапазоном `engines.dsh`; убран шумный probe-лог workspaceRegistry при загрузке плагина.
- Fix client: кнопка Digest передаёт `openAnalyticsDigest` число 7, а не React SyntheticEvent; `periodDays` остаётся числом, заголовок модалки и отправка в Telegram больше не падают на circular JSON (Fixes #511).

## 0.3.60 (2026-12-14)

- Fix: клиентские фрагменты больше не глотают ошибки через `void err`/`void e`; все опциональные сбои (live-logs, localStorage сайдбара, sessions.open/refresh, locale bind, disposers, styles heal, abort) идут через `noteSuppressed(label, err)` с debug-записью.
- Test: `test/client-suppressions.test.mjs` запрещает `void` и пустые catch в `lib/client-src` и требует наличие `noteSuppressed`.

## 0.3.57 (2026-12-10)
## 0.3.59 (2026-12-12)

- Fix:  теперь покрывает предрелизы 0.3 явно (`>=0.2.1-rc.2 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0`). Прежний диапазон не включал `0.3.0-rc.1` по правилам semver для prerelease, из-за чего загрузчик dsh 0.3.0-rc.1 отсекал бандл.

## 0.3.58 (2026-12-12)

- Compat: диапазоны совместимости с ядром расширены до `>=0.2.1-rc.2 <0.4.0-0`, пиры `@deepseek-ai/dsh-*` — `>=0.3.0-alpha.1 <0.4.0-0`. Проверено установкой в чистый профиль dsh 0.3.0-alpha.1.

- feat(tools): the `cron` tool schema now declares the 21 fields a create/list/get/update flow needs plus a free-form `options` object instead of all 71 task fields top-level — the compiled schema drops from ~8.7k to ~2.4k characters, so every model turn carries ~70% less tool-schema context. Advanced fields are accepted by name inside `options`, flattened before dispatch (a top-level argument wins on collision) and type/enum-checked instead of silently coerced; `action: "help"` lists the advanced fields grouped. Idea and measurements from GitHub PR #32 by Peter-Lpt (issue #483). The exported `cronToolParameters` shape changes (core fields + `options`); the full field table is exported as `cronTaskFields`
- fix(validators): `exitCode` validators were silently dropped — `sanitizeValidators` lowercased the type and compared it against the camelCase entry in `VALIDATOR_TYPES`, and `validateRunResult` compared the lowercased value with `exitCode`, so both rejected the check before it ran. Types are now canonicalized case-insensitively, and `exitCode` validators persist and execute (issue #483)
- test: compact-schema coverage (schema size, options flattening, top-level-wins, type/enum rejection, help, full lifecycle) and the exitCode validator regression; 775 tests passing

## 0.3.56 (2026-12-09)

- fix(server): the request guard reads the DSH `connection` service through Cordis's unchecked accessor (`ctx.get('connection')`) before falling back to the property proxy. The proxy throws for a service the plugin does not declare in `inject`, so `connection` stayed null and every non-loopback request — for example a Web UI bound to a LAN address — was rejected with `403 Forbidden: untrusted or cross-origin request` before token or same-origin checks could apply (GH #13, #366; issue #480)
- fix(runner): a scheduled run started in a project directory is attached to that workspace's ledger even when the task names no `workspaceId`, and a finished run session is no longer archived after disposal — runs stay visible under their project group instead of being pushed behind the Web UI's archived filter and left ungrouped (issue #480)
- fix(client): the toggle↔layout sync is wired through `ctx.inject(['layout'])`, so a layout service that arrives after `apply` still mirrors a sidebar row selecting the panel; the main-slot screen renders `pinned` while the toggle is closed, filling the central pane immediately instead of leaving it blank until the selection reaches the toggle (issue #480)
- test: regression coverage for the unchecked-accessor guard, the cwd workspace fallback, the visible-run-session contract (three archive assertions updated), and the late layout service; 766 tests passing

## 0.3.55 (2026-12-04)

- UI: добавлена нативная ссылка `⭐ Star on GitHub` в футер карточки настроек (`settings.starCta`, `en`/`zh`). (Refs: #478)

## 0.3.53 (2026-11-29)

## 0.3.54 (2026-12-01)

- Fix(compat): `dsh.compatibility` покрывает прод-ядро `0.2.3-alpha.2`, диапазон расширен до `<0.2.4-0`, добавлен `engines.dsh` (Fixes: #469).
- Security: из публичного `lib/llm-actions.js` убраны внутренний Gitea URL, репозиторий по умолчанию и заимствованный токен — теперь только `GITEA_API_URL`/`GITEA_ISSUE_REPO`/`GITEA_TOKEN` из окружения (Fixes: #472).
- Chore(git): LF-политика `text=auto eol=lf` и разовая нормализация дерева — checkout больше не грязный (Fixes: #470).

- fix(store): the default data-dir chain skips cwd-relative paths and package-manager content stores (`.pnpm-store`), so a dependency reshuffle or `pnpm store prune` can no longer orphan `tasks.json` (GH #30); existing data in a rejected directory is migrated once to the stable location, legacy copies kept
- fix(tool): prompts above 100 000 characters are rejected with a loud error on every write path (create, update, import, duplicate — the store is the chokepoint) and `create` echoes the stored prompt length, so a truncated tool-call payload is visible immediately (GH #30)
- fix(client): task-card action buttons wrap onto extra rows at any panel width (`flex-wrap` without the media query, `min-width: 0` on the row and info block) instead of pushing the delete button past the card border (GH #31)
- fix(client): `describeCron` renders weekly day-of-week (`0 8 * * 1` → "Mondays at 08:00"), multi-day and multi-hour schedules ("Every day at 06:00, 12:00, 18:00, 22:00", "Every 6 hours"); the store refreshes `scheduleText` for rows still carrying the raw cron expression (GH #31)
- fix(scheduler): a work-window skip/defer releases the scope lock and the running slot (the first out-of-window tick used to brick the task); a superseded run no longer releases the lock of the replacing run; `finishRun` writes only its own fields onto the refetched record, so edits made mid-run are no longer reverted; pausing stops wake triggers, deferred and adaptive timers; paused tasks refuse side-channel runs (explicit "run now" still works)
- fix(scheduler): `TaskStore.patch()` exists again — `lastInputHash` is persisted and `skipIfUnchanged` works in production; wake-trigger state survives re-saving a task with an unchanged config; retry timers carry `.catch` and a 2^31 ms backoff clamp; journal recovery requeues the real run object; chain checkpoints are capped at 50 runs
- fix(security): `GET /dsh-cron/settings` masks config-declared secrets (`botToken`, `apiToken`, `feishuSecret`, `heartbeatUrl`, …) instead of serving them in clear text; the nested `webhookTrigger.token/.secret` are redacted/restored like the flat fields; sanitized export strips webhook credentials; `describeTaskPatch` no longer prints secrets into tool output; `/dsh-cron/tasks/*` reads (including the raw-secret export) pass the #371 source gate; `apiToken` is compared in constant time; the 24h timeline clamps `hours` (1–720); store errors no longer leak absolute paths to clients
- fix(client): the task form actually submits work windows, wake triggers, write scopes, input-hash paths, time boxes, chaining (`dependsOn`/`joinPolicy`/`elseTask`), `autoHeal` and `requireApproval` — the panel silently dropped all of them on create/update; the fresh-task form no longer inherits values from the previously edited task; the loading spinner cannot stick after a poll/refresh race; live-logs SSE and the fallback poll stop when the panel unmounts; Escape closes sub-modals instead of the whole panel
- fix(client): the CronScreen render gate moved below all hooks (pinned flips can no longer crash the tree); a detached conversation column tears down the stale React root; a removed shell overlay unlatches the takeover; `CSS.escape` for task/session selectors; seven missing locale keys added (en+zh); the client build fails loudly when the `_h` anchor is missing
- test: 25 new tests (GH #30/#31 verification, audit regression pack); full suite 760 passing; `pnpm audit --prod` clean

## 0.3.52 (2026-11-19)

- fix(client): the `shell.overlay` path now counts as active only after its root actually has layout (`getBoundingClientRect()`); a slot that mounts but paints nothing keeps the conversation-column mount in charge, so a broken overlay can no longer produce a blank panel (GH #29, #467)
- fix(client): both outcomes are logged — choosing the overlay at registration and falling back when it mounts without layout
- fix(compat): `dsh.compatibility.dshReleases` lists `0.2.2-rc.4` and `0.2.2-rc.5`
- test(client): the takeover assertions now target the painted flag, plus coverage for the layout measurement and the diagnostic lines

## 0.3.51 (2026-11-18)

- fix(client): when the host layout has no `[data-pane=conversation]` / `centerCol` anchor, the panel mounts into `document.body` as a fixed overlay (`.dsh-cron-overlay-fixed`) with a single console warning instead of a silent no-op; every open path (sidebar row, header chip, `layout.selectPanel`) now works on builds without that column (GH #28, #465)
- fix(client): the desktop host is also detected via Electron (`navigator.userAgent` or `process.versions.electron`), so official Electron builds get the `shell.overlay` mount even when the renderer is not served from `dsh-app://` (GH #28)
- test(client): DOM fixture without the conversation anchor asserts the body fallback and its markers; a fixture with the anchor asserts the classic in-column mount stays non-fixed

## 0.3.50 (2026-11-17)

- build(client): replace the hand-rolled comment/indent/line-merge compaction with esbuild's whitespace minifier; identifiers are preserved, template literals can no longer be corrupted by line merging, and `lib/client.js` drops from 258 288 B to 246 180 B so the soft-limit warning is gone (#463)
- test(client): bundle-shape checks now compare token sequences through a `BundleText` helper (whitespace- and quote-insensitive), and the few assertions tied to pre-minifier formatting were rewritten against the actual output (#463)
- fix(client): comment-only `catch` blocks carry an explicit `void err;` again, so the minified bundle contains no empty catch and the preflight gate stays green (#463)

## 0.3.49 (2026-11-17)

- fix(client): the desktop shell (documents served from `dsh-app://`) does not render third-party `main` entries, so the panel is now mounted into `shell.overlay` there; the legacy column overlay yields only when that shell overlay is actually mounted and auto-dismiss is suspended while the shell owns the surface (GH #27, #461)
- fix(client): the panellist icon opens the panel on click, covering hosts whose row selection never reaches the layout service (GH #27)
- fix(client): `CronScreen` accepts a `pinned` prop so a host-mounted screen renders without waiting for the internal toggle (GH #27)
- fix(client): the shell overlay is styled from `client.css` theme tokens, with no inline hardcoded colors (GH #27)
- test(client): regression coverage for desktop vs classic slot registration and for the overlay takeover guards
- test: pack17 cleanup retries directory removal so Windows file locks no longer fail the suite

## 0.3.48 (2026-11-16)

- fix(client): read the optional `layout` service through `ctx.get()` instead of a direct `ctx.layout` access; the DSH client no longer fails its sync with "cannot get property \"layout\" without inject" (GH #26, #459)
- feat(ci): add a static gate over `ctx.<service>` accesses in `lib/client-src` against the client `inject` list (GH #26)
- fix(store): debounce `TaskStore.set()`/`delete()` writes and reuse the streaming async writer instead of a synchronous pretty-printed full-file rewrite; HTTP and tool handlers await `flushAsync()` so a write failure still becomes an error response (#451)
- fix(ci): make `npm test` work on Windows (`npm.cmd` is spawned with `shell: true`) and add Windows to the CI matrix (#452)
- fix(runtime): pass shell argv verbatim on Windows so quoted script arguments are no longer truncated (#452)
- fix(runtime): terminate the whole process tree with `taskkill` on abort/timeout instead of killing `cmd.exe` first, which detached the child (#452)
- refactor(security): single `lib/path-safety.js` for watchers and wake triggers; subpaths and POSIX roots are rejected on every platform (#453)
- fix(docs): align AGENTS.md, index.md and CHANGELOG with the shipped version; preflight now fails when they drift (#454)
- fix(security): sanitize internal paths from public docs and scan every tracked text file for leaks instead of a fixed POSIX `grep` list (#455)
- fix(git-diff): normalize CRLF in captured diffs so patches stay portable (#456)
- fix(settings): drop the dead `barkKeyRef` credential check (the key was never part of the settings schema) (#457)
- test: make shell-based tests platform-neutral, pin `core.autocrlf=false` in git fixtures, and import facades via file URLs on Windows (#452)
- test: run the new client-inject, leak-scan and version-consistency guards as regression tests

## 0.3.47 (2026-11-13)

- feat(client): sidebar jobs entry migrated to the native panellist and in-session action (#448)

## 0.3.46 (2026-11-12)

- fix(reliability): eliminate silent `.catch(() => {})` across runtimes, store-io, llm-ask, webhooks, and client modals (#441)
- fix(api): propagate `scheduler.runTask` failures with HTTP 500 and warn logging in `POST /tasks/:id/approve` (#441)
- fix(api): unify request body reading via `readOptionalBody` across `prompt-rollback`, `retry-delivery`, `approve`, and `resolve-uncertain` (#445)
- fix(ui): unwrap `{ res, data }` in live-logs fallback polling to correctly display history on SSE disconnection (#444)
- test(security): remove literal private IPv4 addresses triggering CI leak scan in `test/security-audit-fixes.test.mjs` (#443)
- build(ci): pin `packageManager` to `pnpm@10.33.2`, enforce full `pnpm-lock.yaml`, and wire `pnpm audit --prod` into CI preflight (#442)
- refactor(arch): modularize monolithic stores and runtimes, optimize client bundle and exclude `lib/client-src` from npm pack (#437, #438, #439)

## 0.3.43 (2026-11-08)

- fix(store): distinguish EACCES and I/O errors from JSON/data corruption (#435)
- fix(store): enter fail-closed read-only recovery mode when tasks store or backup is unreadable (#435)
- fix(store): prevent overwriting existing store file with empty state during startup settings sync or debounced saves (#435)
- fix(scheduler): suspend task scheduling and execution while store is in read-only recovery mode (#435)
- feat(store): add `store.reload()` to restore normal operating mode after correcting file permissions (#435)
- test: add 9 automated integration tests covering EACCES, empty store, corrupted JSON, missing store, transient I/O, and plugin boot

## 0.3.42 (2026-11-07)

- chore(arch): eliminate 11 unused re-export shims and barrel files with 0 consumers (#428)
- docs(design): document and lock architectural status of 16 subsystem facades in DESIGN.md (#428)
- test: add automated regression tests verifying elimination of dead shims and facade integrity

## 0.3.41 (2026-11-07)

- fix(runner): borrow live active agent via `agents.get(targetSessionId)` when session is in memory (#431, GH #23)
- fix(runner): prevent destructive `dispose()` / `destroy()` on borrowed live user sessions (#431, GH #23)
- fix(runner): fallback create generates unique session ID on locked/colliding resume failure (#431, GH #23)
- fix(runner): call `approval.setPolicy` with agent instance instead of session to prevent TypeError (#432, GH #24)
- test: add automated regression tests for live agent borrowing, safe disposal, and approval setPolicy call

## 0.3.40 (2026-11-06)

- fix(security): move SSE log stream dispatch under rejectCrossOrigin and drop wildcard Access-Control-Allow-Origin (#424)
- fix(security): authenticate /dsh-cron/history/archives and /history/archive/:month routes and set cache-control to no-store (#425)
- fix(routes): forward ctx in handleTaskCollection to preserve DSH session connection admission (#426)
- fix(security): expand SSRF cloud metadata blocklist to AWS IMDSv6, Alibaba Cloud, and link-local subnet (#427)
- chore(repo): remove leftover build archive and ensure *.tgz gitignore hygiene (#429)
- test: add automated regression tests for SSE CORS, history archive auth, and extended cloud metadata SSRF

## 0.3.39 (2026-11-05)

- feat(client): added individual visibility settings for chat header schedule button and quick create action (#422)
- feat(client): reactive real-time toggle update without reload, backed by localStorage and persistent settings store (#422)
- feat(client): preserved main sidebar navigation button («Задачи по расписанию») unconditionally (#422)
- i18n: full parity for chat header settings labels in English and Chinese (#422)
- test: added automated tests for state persistence, default values, and reactive visibility hooks (#422)

## 0.3.38 (2026-11-05)

- fix(security): path traversal hardening in `isSafeWakePath` enforcing prefix boundary on disallowed system roots (#420)
- fix(security): added cloud metadata SSRF guard for HTTP tasks and preflight checks (#420)
- fix(cron-as-code): properly map declarative `command:` to `prompt` and `type: script` in workspace reconciliation (#420)
- docs: added section 30 to DESIGN.md and updated multi-language documentation (#420)

## 0.3.37 (2026-11-03)

- feat(client): added in-session Quick Action Bar (`lib/client-src/75-quick-action-bar.js`) mounted in `conversation.session.header.actions` (#418)
- feat(client): one-click conversion of active conversation into a recurring scheduled task with pre-populated session context (#418)
- feat(client): status badge and on-demand immediate execution button for cron-linked sessions (#418)
- docs: added section 29 to DESIGN.md and updated multi-language documentation (#418)

## 0.3.36 (2026-11-03)

- feat(cron-as-code): auto-discovery and three-way reconciliation of workspace cron configs (`.dsh/cron.yaml`, `.dsh/cron.yml`, `.dsh/cron.json`) (#416)
- feat(store): added `managedBy: "cron_as_code"` and `origin` metadata attributes to safely distinguish code-defined tasks from GUI tasks (#416)
- feat(scheduler): integrated `CronAsCodeManager` with `syncWorkspaceCronAsCode` on scheduler lifecycle (#416)
- docs: added section 28 to DESIGN.md and updated multi-language documentation (#416)

## 0.3.35 (2026-11-03)

- feat(reporting): periodic and morning digest engine (`lib/digest.js`) aggregates runs, errors, token spend, and USD costs (#414)
- feat(scheduler): dedicated task type `digest` executes scheduled summary reports and delivers formatted markdown to active channels (#414)
- feat(routes): added `GET /dsh-cron/digest` and `POST /dsh-cron/digest/send` endpoints for on-demand digest inspection and delivery (#414)
- feat(client): added digest task type option in task modal with multi-language localization (#414)

## 0.3.34 (2026-11-03)

- feat(scheduler): time-boxing (`timeBoxMinutes`) enforces wall-clock execution limits with graceful aborts (#412)
- feat(scheduler): work windows (`workWindow`) restrict runs to permitted hours and off-peak windows with `skip` or `defer` policies (#412)
- feat(client): added work window hours, policy, and time-box controls to task modal with multi-language localization (#412)

## 0.3.33 (2026-11-03)

- feat(scheduler): event-driven wake triggers (`wakeTrigger`) support file count threshold, marker/flag receipt, and process exit monitoring (#410)
- feat(interpolation): inject trigger context into prompt templates (`{{trigger.type}}`, `{{trigger.fileCount}}`) and execution environment (#410)
- feat(client): added wake trigger configuration to task modal with full EN/ZH/RU localization (#410)

## 0.3.32 (2026-11-03)

- feat(scheduler): scope locks (`writeScopes`) prevent concurrent agent tasks in the same workspace from conflicting on overlapping paths (#408)
- feat(scheduler): input hash checks (`inputHashPaths`, `skipIfUnchanged`) skip redundant runs when watched files/directories are unchanged, saving tokens and compute (#408)
- feat(client): added write scopes and input hash controls to task settings modal with multi-language localization (#408)

## 0.3.31 (2026-11-01)

- fix(sessions): `workspaceId` now binds the created agent session to the workspace ledger (`attachSession`) so runs appear in the project group instead of ungrouped (#406, GH PR #22)
- fix(sessions): ephemeral session cleanup and context-overflow rotation now archive via host `workspaceRegistry.archiveSession()`, eliminating session leak into chat list while preserving fallback for test mocks (#406, GH PR #22)

## 0.3.30 (2026-11-01)

- fix(models): `GET /dsh-cron/models` now returns `ok: true` like other JSON endpoints, populating LLM provider and model dropdowns in the task modal (#404, GH PR #21)
- fix(client): accept `data.ok !== false` in `loadModels` for backward compatibility with older servers (#404, GH PR #21)

## 0.3.29 (2026-10-31)

- fix(security): authenticate DSH Desktop requests over `dsh-app://` custom protocol without Origin/Referer (#402, GH #20)
- fix(security): recognize `Host: app` from `dsh-app://app/` as a valid local desktop host in `getRequestRejection`
- fix(security): prevent LAN/Tailscale proxy spoofing of desktop headers via `hasNonLoopbackForwarding` check
- fix(client): set `credentials: 'same-origin'` in `fetchWithTimeout` for guaranteed session cookie forwarding in desktop webview

## 0.3.28 (2026-10-30)

- fix(ui): universal outside-click panel dismissal rule `shouldDismissPanel` replacing fragile session row heuristics and self-healing sidebar jobs seat anchoring via `sidebarJobsSeatIsCurrent` (#399, #266)
- feat(channels): Feishu (飞书 / Lark) custom-bot notification delivery channel with HMAC-SHA256 signature verification (`feishuSign`), settings synchronization, and TUI delivery section fields (#400)

## 0.3.27 (2026-10-29)

- feat(tui): terminal UI settings section `ns: 'dsh-cron'` via host seam `tuiSettingsSections` with delivery credentials, timezones, concurrency, and daily cost budgets (#387)
- feat(commands): native slash commands `/cron` (list, status, run, pause, resume) via `commands` service (#388)
- refactor(lib): domain decomposition of backend modules into `lib/routes/`, `lib/scheduler/`, `lib/runtimes/`, and `lib/store/` with barrel `index.js` exports and 100% backward-compatible facades (#389)

## 0.3.25 (2026-10-29)

- feat(ui): modular client bundle build via `esbuild`, structured component manifest `MODULES`, atomic file assembly, `--check` drift validation, and removal of legacy #150 line limit (#386)
- feat(sse): realtime task execution log streaming via `GET /dsh-cron/tasks/:id/logs/stream`, W3C `Last-Event-ID` resumption in `LogStreamer`, and client modal EventSource with safe polling fallback (#392)

## 0.3.24 (2026-10-29)

- feat(store): versioned store schema (`CURRENT_SCHEMA_VERSION = 2`) with `runStoreMigrations` and pre-migration backup (`.bak-v1-${Date.now()}`) (#390)
- feat(store): monthly history archiving into `tasks-history-YYYY-MM.json.gz` using `node:zlib` (level 9), retention pruning and HTTP endpoints (`/dsh-cron/history/archives`, `/dsh-cron/history/archive/:month`) (#391)
- feat(runtime): script execution guardrails: execution timeout (15m default) with SIGTERM/SIGKILL escalation, `maxLogBytesPerRun` stream truncation, and memory limits (ulimit, Node max-old-space-size, Docker flags) (#393)

## 0.3.23 (2026-10-29)

- feat(core): declarative compatibility matrix `dsh.compatibility` for DSH `>=0.2.1-rc.2 <0.2.2-0` (#384)
- feat(core): `/dsh-cron/health` endpoint and multi-version E2E runner `scripts/test-engines.mjs` (`npm run test:engine`) (#384)
- refactor(cordis): minimal static `inject` (`['tools', 'webServer']`) with safe dynamic fallback for optional services (#385)
- feat(schema): canonical Schemastery `TaskSchema = z.object({...})`, `validateTaskRecord`, and `validateTaskPatch` (#394)

## 0.3.22 (2026-10-27)

- **fix(i18n)**: полная китайская локализация (zh) и регистрация через `ctx.effect` (#382, GH #19).
  - **Полный словарь zh (#382, GH #19, PR @rowancy66)**: в `lib/client-src/10-locales.js` словарь `zh` расширен с 1 до 399 ключей с полным соответствием ключам `en` и корректными плейсхолдерами, устраняя откат на английский интерфейс для пользователей с китайской локалью.
  - **Регистрация словарей через `ctx.effect` (#382, GH #19)**: в `lib/client-src/90-close.js` регистрация словарей обёрнута в `ctx.effect(() => ctx.locale.register(NS, STRINGS), 'dsh-cron: locale dictionaries')` с безопасным fallback-вызовом. При HMR или перезагрузке плагина регистрация корректно очищается (disposer) без бросания ошибок `already has locale` в проглоченный catch.
  - **Синхронизация `lib/locales.json` (#382, GH #19)**: файл серверной локализации полностью синхронизирован со словарем клиента (удалены 47 устаревших, добавлены 113 актуальных ключей), исправлена опечатка в `transfer.imported`.
  - **Архитектурная декомпозиция и тесты (#382)**: ключи `zh` сгруппированы по 2 на строку для соблюдения ограничения <= 600 строк на фрагмент (484 строки), добавлен регрессионный тест на паритет ключей в `test/i18n-compliance.test.mjs`.

## 0.3.21 (2026-10-26)

- **fix(store,runner)**: ограничение захвата Git diff, защита архива истории и поддержка SandboxMode `danger-full-access` (#379, #380, GH #17, GH #18).
  - **Ограничение захвата Git diff (#379, GH #17)**: автоматический захват diff переведён в строго ограниченный режим (только задачи с `worktree: true` либо с явным `captureGitDiff: true`). Для не-worktree задач по умолчанию захват отключен, предотвращая лавинообразный рост истории и блокировку event loop (в GH #17 архив разрастался до 680 МБ).
  - **Защита архива и очистка временных файлов (#379, GH #17)**: в `TaskStore.init()` добавлена автоматическая очистка осиротевших `*.tmp.*` файлов (старше 10 минут). В `TaskStore._archiveHistoryRuns()` сырой текст diff усекается до компактного `diffExcerpt` (до 500 символов, `archived: true`), и установлен общий лимит размера файла архива (макс 15 МБ). В активной истории сырой diff усекается для записей старше 10.
  - **Поддержка SandboxMode `danger-full-access` (#380, GH #18)**: пресет `permissionPreset: 'full'` автоматически маппится в канонический хостовый `SandboxMode` `danger-full-access`. В схемы и валидаторы (`cron-tool.js`, `task-create.js`, `api-collection.js`, `task-patch.js`, UI) добавлена поддержка `danger-full-access` с сохранением обратной совместимости для `full`.
  - **Устранение зависания фоновых запусков (#380, GH #18)**: для фоновых изолированных сессий агентских задач политика подтверждений (`approval`) принудительно переводится в `never`, устраняя зависание фоновых задач на интерактивных запросах подтверждения прав. Ошибки пресетов прав больше не проглатываются молча и выводятся в логирование.

## 0.3.20 (2026-10-23)

- **fix(client)**: жизненный цикл и закрытие оверлея панели cron (#377, GH #16).
  - В `mountCronScreen` добавлен `teardownPanel()` для корректной выгрузки React-компонента (`root.unmount()`) и физического удаления контейнера из DOM при закрытии панели.
  - Метод `ensure()` защищён проверкой `toggle.isOpen()`, предотвращая самовольное монтирование контейнера при загрузке страницы и блокируя повторный монтаж через `MutationObserver` при закрытом состоянии.
  - В `lib/client.css` исправлены строковые литералы селекторов с `${VIEW_ATTR}` и `${ACTIVE_ATTR}` на `[data-dsh-cron-view]` и `html[data-dsh-cron-active]`, восстановив CSS-сокрытие оверлея и отображение сессий чата.
  - Метод `createToggle().set()` обновлён для гарантированной доставки событий подписчикам даже при повторном значении `false`, исключая рассинхронизацию интерфейса и зависание оверлея при повторных кликах «Back to chat» или выборе сессии.
  - В компонент `CronScreen` добавлен защитный хук состояния `isOpen` с немедленным возвратом `null` при выключенном состоянии.

## 0.3.19 (2026-10-22)

- **security**: fail-closed защита источников и аутентификация API (#371).
  - Строгая проверка заголовков `Origin` и `Referer` на всех пишущих маршрутах (`/tasks`, `/action`, `/settings`, `/schedule`, `/chains`, `/runs`, `/chat/start`, `/telegram/test`, `/kanban/test`, `/heartbeat`) и при чтении `/tasks` с внешних/LAN хостов, устраняющая обход авторизации через мост `dsh-lanmode` поверх loopback.
  - В `/chat/start` неразбираемое тело JSON теперь отвечает `400 Bad Request` вместо 500.
- **fix(store)**: асинхронный барьер записи на диск `saveAsync` (#372).
  - Гарантированное ожидание завершения сброса целевой версии на диск через `_waitForDiskVersion` при перебивании отложенным сохранением.
- **chore(ci)**: добавление `devDependencies` ядра для чистого клонирования и тестирования (#373).
- **perf(client)**: декомпозиция бандла и контроль размера (#374).
  - Вынос CSS в `lib/client.css` и словарей локалей в `lib/locales.json`, отдающихся через маршруты `/dsh-cron/client.css` и `/dsh-cron/locales.json`.
  - Уменьшение размера `lib/client.js` до 214.5 КБ (запас более 47 КиБ до лимита).
  - Встроенный гейт размера `scripts/check-pack-size.mjs` в `npm test` (FAIL > 262,144 B).
- **refactor(hygiene)**: удаление мёртвого псевдонима `formatDigestTelegram` и подключение экспортов к продакшн путям (#375).

## 0.3.15 (2026-10-20)

- **fix(runner)**: корректное разрешение `workspaceId` через службу хоста `workspaceRegistry` DeepSeek Harness (#363, GH #12).
  - Внедрение сервиса `'workspaceRegistry'` в список `inject` плагина в `lib/index.js` для легитимного доступа в контексте Cordis.
  - Исправление резолвера `resolveCwd` в `lib/runner-worktree.js`: обращение к `ctx.workspaceRegistry` / `ctx.get('workspaceRegistry')` с извлечением `.path` сущности `Workspace`.
  - Поддержка разрешения по пути через `registry.list()` и fallback на существующую директорию на диске при передаче абсолютного пути ("Workspace id or path").
  - Сохранение обратной совместимости с `workspaces` и строгой fail-closed семантики (#231).

## 0.3.14 (2026-10-19)

- **feat(runner)**: параллельный мультиагентный запуск задач и роевая декомпозиция (Swarm Delegation) (#350).
  - Поддержка типа задачи `type: 'swarm'` с настраиваемым пулом воркеров (`concurrencyLimit` от 1 до 10, по умолчанию 3).
  - Динамическая роевая декомпозиция задач на независимые подзадачи (`subtasks`) и изоляция сбоев воркеров (частичный успех роя без срыва родительской задачи).
  - Агрегация и синтез результатов роя через настраиваемый синтезатор (`synthesizer`) или автоматический Markdown-отчёт (`synthesizeSwarmResults`).
  - Сохранение агрегированных метрик (`swarmStats.total`, `succeeded`, `failed`, `durationMs`) и индивидуальных логов каждого воркера в истории запусков.
  - Отображение статуса роя `🐝 Swarm (x/y)` в карточке задачи и истории запусков UI.
- **feat(ui)**: просмотр Git Diff изменений файлов и интерактивное подтверждение патчей (Patch Review) (#351).
  - Автоматический захват изменённых файлов (`git status --porcelain`), краткой сводки (`git diff --stat`) и полного унифицированного патча (`git diff`) для задач с git cwd/worktree (лимит 256 KiB).
  - Новые защищённые эндпоинты `/dsh-cron/tasks/:id/git-diff` (GET), `/git-diff/discard` (POST), `/git-diff/apply` (POST).
  - Интерактивный предпросмотр изменений в истории запусков с подсветкой добавленных и удалённых строк.
  - Кнопки 1-Click Discard («🗑️ Discard Diff») для безопасного сброса рабочего каталога (`git reset --hard HEAD && git clean -fd`) и Apply («✅ Apply Diff») для повторного наложения патча (`git apply --whitespace=fix`).

## 0.3.13 (2026-10-19)

- **feat(dag)**: условные развилки и решающие узлы IF/ELSE в цепочках задач (Decision Nodes) (#352).
  - Поддержка конфигурации `branchRules` (field, operator, value, targetTask) и резервной ветки `elseTask`.
  - Операторы: `equals`, `notequals`, `contains`, `notcontains`, `gt`, `gte`, `lt`, `lte`, `regex`, `exists`, `notexists`.
  - Поддержка вложенных путей контекста и JSON extraction (`output.json.severity`, `exitCode`, `error`).
  - Интеграция в планировщик с автоматической маркировкой невыбранных веток как `skipped: condition not met` для предотвращения дедлоков в барьерах синхронизации.
  - Проверка циклов в `validateDAG` и отображение условий на рёбрах в DAG Graph View.
- **feat(runner)**: автономная диагностика и авто-починка скриптов и промптов (Self-Healing Doctor) (#353).
  - Автоматическая классификация сбоев: `syntax_error`, `dependency_missing`, `rate_limit`, `auth_failed`, `schema_change`, `timeout`, `network_error`, `runtime_error`.
  - Генерация унифицированных Git-диффов изменений кода и рекомендаций по исправлению.
  - Эндпоинты `/dsh-cron/tasks/:id/doctor` (GET), `/doctor/apply` (POST), `/doctor/revert` (POST), `/doctor/diagnose` (POST).
  - Безопасное авто-лечение (`autoHeal: true`) с ограничением 1 патч в 24 часа и требованием `confidence: 'high'`.
  - Ведение до 10 ревизий кода задачи (`task.revisions`) с возможностью 1-Click отката (`revertDoctorFix`).

## 0.3.12 (2026-10-19)

- **fix(security)**: устранение обхода аутентификации API при отсутствии `socket.remoteAddress` на обёрнутых DSH-запросах, внедрение обязательной проверки DSH `ctx.connection.requestRejection(req)`, fail-closed отклонение неавторизованных удалённых запросов (401/403) для предотвращения несанкционированного доступа к задачам и удалённого выполнения кода (RCE) (#357).
- **fix(security)**: исключение приёма токенов вебхуков и мастер-токена `apiToken` из URL query-параметров (`?token=`), строгий приём токенов только через защищённые заголовки (`x-dsh-cron-webhook-token`, `x-webhook-token`, `Authorization: Bearer <token>`) для предотвращения утечки учётных данных в логи прокси и историю браузера (#358).

## 0.3.11 (2026-10-18)

- **feat(triggers)**: входящие HTTP Webhook триггеры с подстановкой JSON payload в переменные промпта и переменные окружения (`DSH_CRON_WEBHOOK_BODY`, `DSH_CRON_WEBHOOK_HEADERS`), поддержка проверки подписи HMAC SHA-256 (`x-hub-signature-256`, `x-signature-sha256`) и авторизации по токену (`x-dsh-cron-webhook-token`, Bearer), дебаунс (`webhookDebounceMs`) и защита секретов (#348).
- **feat(llm)**: естественно-языковой парсер расписаний на русском и английском языках (`lib/nl-schedule.js`), трансляция интервалов, времени суток, будней/выходных, дней недели и относительных задержек в строгие Croner-паттерны и точные отложенные дедлайны (#349).

## 0.3.6 (2026-10-14)

- **fix(client)**: устранена ошибка ReferenceError при нажатии на кнопки «📊 Digest» (`openAnalyticsDigest`) и «⏱ Timeline» (`openTimelineModal`), приводившая к белому экрану панели (GH #8, Gitea #343).
- **fix(client)**: подключены недостающие 11 реактивных состояний и рендеры модальных окон `renderAnalyticsDigestModal` и `renderTimelineHeatmapModal` в дереве диалогов (`lib/client-src/65-modal-dialogs.js`).
- **fix(client)**: устранена ошибка `editingTask is not defined` в форме создания и редактирования задач (исправлено на `selectedTaskMeta`).
- **fix(client)**: добавлен клиентский билдер графа `buildTaskGraphModel` в `lib/client-src/45-dag-graph-view.js` для предотвращения ReferenceError при переходе в граф задачи 🕸️.
- **fix(api)**: подключен обработчик `handleScheduleTimeline` для маршрута `GET /dsh-cron/schedule/timeline-24h` (`lib/api-helpers.js`, `lib/api.js`).
- **ci(preflight)**: добавлен автоматический гейт ESLint `no-undef: error` в `scripts/ci-preflight.mjs`, исключающий появление необъявленных переменных в клиентском бандле.

## 0.3.5 (2026-10-14)\n\n- **feat(ui)**: 24-часовой таймлайн расписаний и визуализация пиковых пересечений задач (Visual Timeline) (#332, #10).\n- **feat(analytics)**: аналитическая тепловая карта расходов и расхода токенов по часам и моделям (Cost Heatmap) (#333, #11).\n\n## 0.3.4 (2026-10-14)

- **feat(llm)**: версионирование промптов и A/B тестирование с отслеживанием Success Rate (Prompt Auto-Evolver) (#331, #9).
- **feat(observability)**: автоматический дайджест запусков, расходов и стабильности (Weekly AI Digest) (#330, #8).

## 0.3.3 (2026-10-14)

- **feat(scheduler)**: адаптивное расписание с экспоненциальным backoff при отсутствии изменений (Adaptive Polling) (#329, #7).
- **feat(runner)**: потоковая передача вывода выполняющихся задач в реальном времени через SSE (Streaming Logs) (#336, #14).

## 0.3.2 (2026-10-13)

### Features & Orchestration
- **DAG Fan-Out & Fan-In (#328)**: parallel branching steps and barrier synchronization (`dependsOn`, `joinPolicy: 'all_success' | 'any_success'`).
- **Predecessor Output Interpolation**: bracket notation `{prevOutputs['stepTask']}` and `{{prevOutputs['stepTask']}}` for downstream tasks.
- **Cycle Detection**: automatic DFS topological cycle validation preventing recursive deadlocks.
- **Visual Chain Graph (#334)**: lightweight interactive graph inspector for chained runs with 1-click step retry (`retryChainFromStep`).

## 0.3.1 (2026-10-13)

- **feat(triggers)**: файловый триггер (FS Watcher) для запуска задач по событиям в директории (`lib/watcher.js`, конфигурация `fileWatch`, безопасные пути, дебаунс, подстановка `{filePath}`, `{fileName}`, `{fileSize}`, `{fileEvent}`) (#327).
- **feat(security)**: динамическое разрешение учетных данных по ссылкам `credential://dsh/...` в памяти (`lib/secrets.js`, опция `enableDynamicCredentials` в настройках, нулевая утечка в хранилище и логи) (#335).

# Changelog

## 0.3.0 (2026-10-11)

### Features & Resilience
- **Durable Journal & Resilient Execution (#317)**: Pre-execution journal state tracking (`queued`, `running`, `completed`, `failed`, `cancelled`, `uncertain`), idempotency deduplication with cached response replay, restart recovery marking interrupted in-flight runs as `uncertain`, and manual operator resolution endpoint (`/dsh-cron/tasks/:id/resolve-uncertain`).
- **Chain Checkpoints & Step Retry (#319)**: Granular step-level snapshot recording (`recordStepSnapshot`), intermediate state preservation, cycle and replay guard (`canRetryFromStep`), and single-step retry endpoint (`POST /dsh-cron/chains/:chainRunId/retry-from/:stepTaskId`) without re-executing successful upstream steps.
- **Run Artifacts Management (#321)**: Sandboxed artifact storage (`ArtifactManager`) with strict path traversal prevention, safe MIME type sniffing, inline preview endpoint (`GET /dsh-cron/runs/:id/artifacts/:name/preview`), automatic retention cleanup, and storage quota enforcement.

## 0.2.52 (2026-10-11)

- **Action Approval Gate / Human-in-the-Loop (#318)**: Introduced mandatory approval mechanism for high-risk or designated tasks (`requireApproval: true`). When triggered, task run pauses into `waiting_approval` with a unique proposal tracking summary, diff, timeout and caller metadata. Created endpoints `POST /dsh-cron/tasks/:id/approve` and `POST /dsh-cron/tasks/:id/reject` with replay attack protection, decision tracking, and automatic proposal resolution.
- **Global & Provider/Model Rate Limits and Budgets (#320)**: Added global daily budget ceiling (`globalDailyCostLimitUsd`) across all tasks, plus hourly run rate limiters per provider (`providerHourlyRunLimits`) and per model (`modelHourlyRunLimits`). Integrated 2-phase reservation & settlement lifecycle in scheduler execution preventing over-budget runs.
- **Verified Recipes Catalog & Dependency Validation (#322)**: Expanded pre-configured task recipes catalog with parameter models, credential/channel validation, and dependency health checks before instantiation (`validateRecipeDependencies`).
- **WebUI & Tooling Integration**: Enhanced Cron screen with approval configuration toggles, proposal decision actions, and verified recipe cards with live dependency indicators. All client code strictly within budget limits (<600 lines per module, bundle < 256 KiB).
- **Test Infrastructure & Quality Gate**: Added `test/pack18-verification.test.mjs` verifying approval gate lifecycle, replay protection, scheduler halting on pending proposals, global budget enforcement, recipe dependency validation, and docs synchronization. All 455 unit tests passing (100% PASS, 0 regressions, clean preflight).

## 0.2.51 (2026-10-11)

- **Desktop TTS Dynamic Port Resolution (#323)**: In DSH Desktop, the web server binds to an OS-assigned ephemeral port rather than static 3080. Set `ttsBaseUrl` default to empty string `""` in `lib/settings.js` and updated `CHANNELS.tts` in `lib/channels.js` to dynamically resolve port from `settings._webServerPort` or fallback to 3080, allowing DSH Desktop users to use TTS announcements seamlessly out-of-the-box.
- **Run Card with Execution Stages, Cost Classification & Decoupled Delivery Retry (#315)**: Enhanced run history items with persistent `runId`, structured pipeline `stages` (`queue`, `preflight`, `execution`, `validation`, `delivery`), `stoppedReason`, classified `cost` (`amount`, `currency`, `kind`), and decoupled notification `delivery` status. Added `POST /dsh-cron/tasks/:id/retry-delivery` endpoint allowing users to retry notifications without re-executing task side-effects. Updated WebUI with stages flow pills, stopped reason hint, and one-click delivery retry button. Preserved full backward compatibility with older history records without stages.
- **Declarative Post-Execution Output Validators (#316)**: Added pure, deterministic output validation checks (`validators`) supporting `json`, `regex`, `text`, `exitCode`, and `file` with path-traversal protection. On validation failure, run transitions to `validation_failed`, populates `stoppedReason` and `validationError`, suppresses `onSuccess` chain triggers, activates `onFailure` triggers, and routes to notifications when `onlyOnFailure` is active.
- **Test Infrastructure & Quality Gate**: Added `test/pack17-verification.test.mjs` verifying Desktop TTS port resolution, pure validator logic, lifecycle validation status transitions and chaining suppression, run stages tracking, and decoupled delivery retry. All 449 unit tests passing (100% PASS, 0 regressions, clean preflight).

## 0.2.50 (2026-10-08)

- **WebUI Permission Preset Gating (GH #6 / #312)**: Restricted the `permissionPreset` dropdown in the task creation and editing modal exclusively to agent-driven task types (`llm`, `skill`, `workflow`). For external execution runtimes (`script`, `node`, `python`, `http`, `ssh`, `docker`), where permission presets are not used by the worker runner, the dropdown is removed and `maxRetries` occupies the full row. Enforced backend sanitization in `executeCreateTask`, `applyTaskPatch`, and `buildTaskRecord`, ensuring `permissionPreset` is always normalized to `'default'` for external runtimes.
- **WebUI Modal Backdrop Discard Guard (GH #7 / #313)**: Prevented accidental loss of unsaved task data when clicking the modal backdrop overlay (`.dsh-cron-modal-overlay`), pressing Escape, or clicking Cancel. Added comprehensive dirty state tracking (`isFormDirty` against `initialFormSnapshotRef` covering all 50 form fields); if the form is dirty, user confirmation (`modal.confirmDiscard`) is required before dismissing the modal. Added bilingual localization (`en`: "Discard unsaved changes?", `zh`: "放弃未保存的内容？").
- **Quality & Verification Gate**: Added `test/pack16-verification.test.mjs` verifying backend runtime sanitization for `permissionPreset`, frontend gating in modal templates, locale strings, and form dirty guard logic. All 443 unit tests passing (100% PASS, 0 regressions, clean preflight).

## 0.2.49 (2026-10-06)

- **Lossless JSON Compliance & Execution Store Hygiene (GH #5, #310)**: Stripped `undefined` properties from task records in `TaskStore.set()` (`lib/store.js`), `redactTaskSecrets()` (`lib/http-utils.js`), `lib/task-create.js`, and `lib/task-patch.js`. Explicitly defaulted missing `provider` and `model` to `null` instead of undefined. Guarantees that Cosmokit / DSH harness `Reflect.ownKeys()` validation never throws `value is not lossless JSON` on `cron get` or `cron update` after a scheduler execution.
- **Client Network Resiliency & Timeout Shielding (#307)**: Added unified `fetchWithTimeout` and `fetchJsonWithTimeout` helpers with caller AbortSignal chaining and default 15s timers in `lib/client-src/30-utils.js`. Converted all raw `fetch` calls across `50-cron-screen-state.js`, `52-cron-screen-actions.js`, `53-cron-screen-modal-actions.js`, `70-settings-card.js`, and `80-sidebar-jobs.js` to use signal/timeout protection, preventing frozen UI states on slow or stalled backend calls. Rebuilt `lib/client.js` with zero size regressions.
- **Runtime Exports Hygiene (#308)**: Removed dead unexported constant `DOCKER_HOST_ENV_ALLOWLIST` from `lib/runtimes.js`.
- **Repository Root Cleanliness (#309)**: Purged legacy root archive tarballs (`goodandready-dsh-cron-0.2.*.tgz`), preserving build outputs strictly within `dist/`.
- **Test Infrastructure & Quality Gate**: Added `test/pack15-verification.test.mjs` verifying lossless JSON round-trips for the `cron` tool, absence of `undefined` properties on stored/redacted tasks, dead export removal, and client-src fetch signal coverage. Total 437/437 passing unit tests (100% PASS, 0 regressions, clean preflight).

## 0.2.48 (2026-10-05)

### Bug Fixes & Code Hardening
- **Cordis Context Integration (#288)**: `getContextConfig` in `lib/index.js` safely queries `ctx.fiber.config`, `ctx.scope.config`, and `ctx.runtime.config` without evaluating `'config' in ctx` or accessing `ctx.config`, eliminating Cordis proxy reflect errors when `config` is not in `inject`.
- **Secrets Protection in Agent Tools (#289)**: `cronTool` (`get`, `update`) in `lib/cron-tool.js` and `executeCreateTask` in `lib/task-create.js` now redact task secrets (`env`, `httpHeaders`, `httpBody`) with `redactTaskSecrets`, preventing leakage of sensitive credentials into LLM conversation logs and tool responses.
- **Dynamic Settings Synchronization (#290)**: `syncVolatileConfig` and `GET /dsh-cron/settings` in `lib/index.js` now synchronize all keys declared in `SETTINGS_SYNC_KEYS` (including `apiToken` and notification channels), ensuring live settings updates apply immediately without requiring a harness restart.
- **Scheduler Interval Simplification (#291)**: Cleaned up minute-to-hour interval step parsing in `lib/scheduler.js`, eliminating the redundant/unreachable `else if (hours > 23)` branch in `@every <num>m` expressions.
- **Preflight Timer Leak Prevention (#292)**: Moved `clearTimeout(timeout)` to a `finally` block in `executePreflightCheck` (`lib/scheduler-execution.js`), guaranteeing timer clearance if `fetch` throws a network or timeout error.
- **Queue Drain Control Flow (#293)**: Replaced single-pass `while (...) { ... break; }` construct in `handleCompleteRun` (`lib/scheduler-execution.js`) with an explicit `if`, clarifying the single-admission queue draining semantics.
- **Declarative Job Logging (#294)**: `applyConfigSync` in `lib/config-jobs.js` now defaults to the plugin `logger` instead of `console`, and `lib/index.js` explicitly passes `log: logger` to ensure config sync messages follow unified logging routes.
- **Fail-Closed HTTP Loopback Verification (#295)**: `isTrustedRequest` in `lib/http-utils.js` now strictly requires explicit token authentication when `remoteAddress` is absent, preventing fail-open bypasses on requests with stripped socket addresses.
- **Task Patch Property Alignment (#296)**: `isCodeExecutionIntroduced` in `lib/task-patch.js` now correctly inspects `preflightTarget` instead of `preflightCommand` and removes the dead check against the non-existent `command` property.
- **Gitea Settings Schema Compliance (#297)**: Added `giteaLabels` and `giteaLabelIds` to the `Config` schema in `lib/settings.js` and `SETTINGS_SYNC_KEYS`, and enhanced `buildGiteaIssuePayload` in `lib/channels.js` to parse comma-separated string labels.
- **Unused Parameter Cleanup (#298)**: Removed unused destructuring of `getCronSettingsScope` in `lib/routes.js` and removed dead `apiToken` argument passed to `handleItemPost` in `lib/api.js`.

## 0.2.47 (2026-10-05)

- **Storage & State Isolation (Immutable Snapshotting on Save, #301)**: Implemented isolated deep snapshotting (`_createSnapshot()`) for tasks, history, and settings during `saveAsync()`, combined with copy-on-write history run prepending and cost ledger updates in `TaskStore.recordRun()`. Completely eliminates race conditions where concurrent in-memory mutations during chunked streaming could shift array indices, corrupting serialized JSON snapshots or producing duplicate/skipped history records.
- **Storage & Stream Resilience (Canonical Stream Pipeline & Error Handling, #303)**: Re-architected `_writeStoreStream` using Node's standard `node:stream/promises` `pipeline` and `AbortController`. Guarantees robust lifecycle management for file streams without removing error listeners prematurely, ensuring native open failures (e.g. `EISDIR`, access errors) cleanly reject promises without crashing the process (`Unhandled 'error' event`), and prevents false resolutions on write/end errors.
- **Test Infrastructure & Teardown Hygiene (Execution Engine Retry Test Hardening, #302)**: Registered `t.after(() => scheduler.stopAll())` teardown hooks in `test/execution-engine.test.mjs` test environment, ensuring background timers and scheduler jobs are unconditionally cleared even upon assertion failures. Replaced fragile static sleep delays with dynamic polling conditions for retry completion.

## 0.2.46 (2026-10-04)

- **WebUI & Polling Lifecycle (Continuous Background Polling & Stale Response Discard, #242)**: Decoupled effect lifecycle (`isDestroyed`) from per-request generation in `lib/client-src/50-cron-screen-state.js`. Calling manual `fetchTasks()` or refreshing no longer kills the background polling timer in `finally`, while late responses from superseded in-flight polling requests are cleanly discarded.
- **Storage & Concurrency (Non-Blocking Streamed Store Serialization, #244)**: Replaced monolithic synchronous `JSON.stringify(data)` in `TaskStore.saveAsync()` with fine-grained streaming serialization (`_writeStoreStream`). Yields every 10 tasks and 15 history runs via `setImmediate`, reducing continuous event loop freeze from ~70ms to <10ms on large 21MB stores (~100 tasks x 100 runs) while retaining strict atomic rename and crash-resilient rollback guarantees.
- **Documentation (Complete Version & Historical Reference Alignment, #245)**: Synchronized package version to `0.2.46` across `package.json`, `index.md`, and `AGENTS.md`. Updated `index.md` "Previous release" to reflect `0.2.45` / `0.2.44` and moved legacy 0.2.7/0.2.8 notes into historical archive subsection. Removed orphaned duplicate fragment from `AGENTS.md`.
- **Test**: Added `test/pack12-verification.test.mjs` verifying polling lifecycle resilience, store streaming lag <20ms, and documentation consistency. Total 415+ tests passing (100% pass, 0 failures, clean preflight).

## 0.2.45 (2026-10-04)

- **Settings & Cordis Lifecycle (Native Context Configuration Access, #235)**: Added `getContextConfig(ctx, rawConfig)` helper in `lib/index.js` to safely query `ctx?.fiber?.config`, `ctx?.scope?.config`, `ctx?.runtime?.config`, or `rawConfig` without triggering `TypeError: cannot get property "config" without inject` in native Cordis Contexts. Live volatile updates from `loader/volatile-update` reliably synchronize to active scheduler and store settings.
- **WebUI & Network Reliability (Polling Abort & Stale Response Prevention, #242)**: Equipped background polling `doPoll` in `lib/client-src/50-cron-screen-state.js` with an `AbortController` that aborts in-flight requests on effect cleanup, preventing stale poll responses from overriding fresh user searches or tab switches.
- **Storage & Concurrency (Event Loop Yield on Large Store Saves, #244)**: Added `setImmediate` yields before and after `JSON.stringify(data)` in `TaskStore.saveAsync()` to preserve event loop responsiveness on multi-megabyte stores.
- **Documentation (Complete Status Alignment Across Documentation, #245)**: Synchronized package version to `0.2.45` across `package.json`, `index.md`, and `AGENTS.md`, replacing obsolete historical status text in `index.md:12` with current active status.
- **Test**: Added `test/pack11-verification.test.mjs` (4 unit tests). All tests passing.

## 0.2.44 (2026-10-04)

- **Config & Declarative Jobs (Schemastery Volatile Box Deep Unwrap, #282)**: Added recursive `plainConfig()` export in `lib/settings.js` and `lib/index.js` to deeply unwrap Cosmokit/Schemastery Volatile boxes around `config.jobs`, `maxConcurrent`, `defaultTimezone`, and other profile fields. Guarantees declarative profile jobs are unwrapped into plain arrays and scheduled properly upon startup and volatile updates.
- **Storage & Concurrency (Conditional ENOENT Ignore on Async Rename, #244)**: Hardened `TaskStore.saveAsync()` rename error handling to only ignore `ENOENT` when an in-flight temporary file was actively unlinked by a newer concurrent synchronous save (`_lastSyncVersion >= version`). Unexpected filesystem `ENOENT` errors without newer sync saves are strictly re-thrown.
- **WebUI & Network Reliability (Abort Propagation on JSON Body Reading, #242)**: Updated `fetchJsonWithTimeout` in `52-cron-screen-actions.js` to avoid swallowing `AbortError` during `res.json()` parsing, ensuring hung response streams cleanly trigger timeout rejection and unlock optimistic UI buttons.
- **Lifecycle & Testing (Test Heartbeat Timer Cleanup, #280)**: Updated `test/pack9-verification.test.mjs` to capture and invoke the lifecycle effect disposer in `t.after()`, guaranteeing no lingering heartbeat ping timers remain active in the event loop after test execution.
- **Documentation (Version Consistency Across index.md and AGENTS.md, #245)**: Synchronized package version to `0.2.44` across `index.md`, `AGENTS.md`, and `package.json`.
- **Test**: Added `test/pack10-verification.test.mjs` (6 unit tests). Total 406/406 tests passing (100% pass, 0 failures, clean preflight).

## 0.2.43 (2026-10-04)

- **Storage & Test Isolation (Config cronDir & Store Isolation, #280)**: `apply(ctx, rawConfig)` passes `config.cronDir` / `config.storePath` directly to `TaskStore(storePath)` instead of falling back to default user data directory. Unit tests isolate `process.env.DSH_DATA_DIR = tmpDir` with automatic cleanup in `t.after`.
- **Mirror & GitHub Packaging (Sanitized Commit Tagging, #246)**: `scripts/publish-github.sh` accepts `--tag` and pushes the tag referencing the sanitized mirror commit (`$new_commit:refs/tags/$tag`) directly to GitHub. `publish.sh` delegates tag creation without swallowing errors (`|| true`), guaranteeing public tags never point to internal Gitea repository commits.
- **Documentation & History (AGENTS.md Version Traceability, #245)**: Restored historical release notes and PR tracking for `0.2.8` (2026-09-11, PR #132) while updating current active release status to `0.2.43`.
- **Storage & Concurrency (Sync Save Unlink Race & Compact Serialization, #244)**: Synchronous `save()` records `_lastSyncVersion` and actively removes any in-flight asynchronous `.tmp` file using `bestEffort`. In-flight `saveAsync()` skips renaming if a newer synchronous save took place or ignores `ENOENT` on missing tmp. Switched `saveAsync()` to compact JSON serialization without indentation to eliminate main-thread event loop lag on large stores (~21MB).
- **WebUI & Network Reliability (Complete Action Request Timeout Coverage, #242)**: Implemented `fetchJsonWithTimeout` wrapping both HTTP headers and `res.json()` stream reading within a strict 15s deadline and `AbortController`. Prevents pending toggle and run-now button locks from freezing the interface on hung server responses.
- **Settings & Cordis Lifecycle (Plugin Loader Volatile Path Array Support, #235)**: Updated `syncVolatileConfig` in `lib/index.js` to recognize string arrays of modified property names emitted by `cordis-plugin-loader`, correctly pulling the live configuration from `ctx.config` and synchronizing scheduler and store settings without runtime errors.
- **LLM Runner & Settlement (Quiescence Verification & Terminal Turn Enforcement, #227)**: Enhanced `_executeAgentTurn` to strictly require terminal turn events (`turn/end`) when session event logs are available. Turn quiescence with 0 events or incomplete event streams without terminal completion fails immediately with `turnFailed: true`.
- **Test**: Added `test/pack9-verification.test.mjs` (8 unit tests). Total 400/400 tests passing (100% pass, 0 failures, clean preflight).

## 0.2.42 (2026-10-04)

- **Lifecycle (BestEffort Disposer Resilience, #275)**: Imported `bestEffort` in `lib/index.js` lifecycle disposer, preventing `ReferenceError: bestEffort is not defined` during Cordis context disposal and plugin unmount.
- **Settings & Schemas (Schemastery Volatile Ref Compatibility, #276)**: Enhanced configuration unwrapping and test assertions to transparently support Schemastery 3.18.4 cosmokit reactive volatile refs (`.get()`), preserving seamless compatibility across Schemastery minor versions.
- **Runtimes & SSH (Remote Profile Resolution via Settings Inspection, #273)**: Resolved SSH task `sshProfileId` credentials by inspecting `settings.describe()` namespace records (`dsh-remote-workspace`) instead of invoking non-existent `settings.get()`, restoring remote execution capabilities.
- **Security & Webhooks (Fail-Closed Telegram Webhook Authentication, #208)**: Enforced strict fail-closed rejection (HTTP 401 Unauthorized) when `webhookSecret` is not configured, eliminating unauthorized command execution risks on unconfigured instances.
- **LLM Runner (Terminal Settlement & Blocked Turn Rejection, #227)**: Hardened agent turn settlement: turns concluding with `reason.kind === 'blocked'` or missing terminal completion events are rejected as failures with descriptive error states.
- **Accounting & Cost Guard (Assistant Stream Record Ingestion & Failure Retention, #228)**: Ingested `assistant/attempt` stream chunk usage in `_extractUsage` and preserved token usage and dollar costs on failed turns, ensuring Burn Guard budgets accurately reflect model consumption.
- **Settings & Live Sync (Volatile Config In-Memory & Store Sync, #235)**: Registered `loader/volatile-update` listener in `lib/index.js` to dynamically propagate volatile configuration updates to the active scheduler, heartbeat timers, and persistent settings.
- **WebUI (Action Request Deadlines & Abort Safety, #242)**: Equipped `handleToggleTask` and `handleRunNow` with `AbortController` and a 15-second deadline, guaranteeing pending button states and optimistic UI locks cleanly resolve on slow or timed-out requests.
- **Storage & Concurrency (Monotonic Save Ordering & Sync/Async Race Prevention, #244)**: Added monotonic disk version tracking (`_lastWrittenVersion`) to `TaskStore` to prevent stale asynchronous renames from overwriting newer synchronous saves during rapid store mutations.
- **Documentation (Peer Dependencies & Environment Command Parity, #245)**: Synchronized version facts, peer dependency ranges (`^0.2.0 || ^0.3.0 || ^0.4.0`), client build commands (`node scripts/build-client.mjs`), and timezone resolution hierarchies across `README.md`, `AGENTS.md`, and `index.md`.
- **Hygiene & Release Automation (Unified Mirror Packaging, #246)**: Delegated `publish.sh` to `scripts/publish-github.sh` allowlist builder with explicit `.gitea` exclusion, ensuring reproducible and clean GitHub mirror releases.
- **Test**: Added `test/pack8-audit-reverification.test.mjs` (9 comprehensive unit tests). Total 392/392 tests passing (100% pass, 0 failures).

## 0.2.41 (2026-10-03)

- **Channels (Explicit Priority & Event Decoupling, #219)**: Explicit per-task channel selection (`task.channels`) now takes strict precedence over legacy task flags. An explicitly chosen Telegram channel is never blocked by `task.notifyTelegram: false`, and an explicitly chosen Kanban channel is never blocked by `task.kanbanMode: 'none'`. Event filters (`onlyOnFailure`, or explicit `kanbanMode: 'on_failure'`) determine whether a run triggers notifications independently of channel choice.
- **Store & API (Tri-State Global Notification Inheritance, #220)**: Replaced boolean coercion with true tri-state inheritance (`true` / `false` / `undefined`) for `notifyTelegram` and `onlyOnFailure` in `TaskStore`, `executeCreateTask`, and `buildTaskRecord`. Unset task flags remain `undefined` and dynamically inherit global `settings.notifyTelegram` and `settings.onlyOnFailure`. Explicit `true` or `false` sets an override; `null` or `'inherit'` resets the override back to inherit.
- **Channels (Gitea OpenAPI Swagger Compliance, #224)**: `buildGiteaIssuePayload` now complies with Gitea's OpenAPI Swagger specification `CreateIssueOption.labels: integer[]` (array of int64 IDs). Supports `settings.giteaLabelIds` name-to-ID lookup map, `task.giteaLabelIds`, and numeric `task.labels`. Unmapped label strings are omitted from payloads to prevent HTTP 422 Unprocessable Entity errors.
- **Runtimes (Node Interpreter Script Path Resolution, #225)**: `buildNodeInvocation` now respects `task.nodePath` when executing `.js`, `.mjs`, and `.cjs` script files as well as inline code, matching `buildPythonInvocation`. Defaults to `process.execPath` when unset.
- **Scheduler & Burn Guard (Isolated Read-Only Dry-Run, #229)**: Isolated dry-run execution branch at the immediate start of `executeTask`, before Burn Guard budget checks and attempt resets. Dry-run evaluates budget limits and preflight commands in preview mode without writing history, mutating task status to `paused`, or resetting attempt counters. Store JSON and counters before and after dry-run are 100% identical.
- **Channels (Universal Notification Template Precedence, #233)**: Unified template text resolution across all channels with strict precedence: `task.template` -> `settings.channelTemplates[channelId]` -> `settings.template` -> built-in defaults. Telegram channel overrides now function even when global `settings.template` is empty.
- **Settings & Observability (Scheduler Config Scope Synchronization, #235)**: Added `defaultTimezone`, `maxConcurrent`, `heartbeatUrl`, `heartbeatIntervalSec`, and `llmActionsEnabled` to `SETTINGS_SYNC_KEYS` and the volatile `Config` schema. `POST /dsh-cron/settings` returns HTTP 500 when scope updates fail, preventing false "Saved" confirmations. Runtime updates to concurrency, timezone, and heartbeat pinger apply live to the active scheduler and timer.
- **Reliability (Bounded Credential Resolution Deadline, #237)**: `deliverNotifications` bounds `resolveSecrets` with a 5000ms deadline timer using `Promise.race` and unreferenced timers. If the credential resolution service hangs, delivery logs a warning and proceeds without blocking task completion, queue draining, or subsequent scheduled ticks.
- **Hygiene & DSH Service Architecture (Host Logging & Headless Safety, #266)**: All host-side logging routed through `ctx.logger`. Settings service dynamically injected via `ctx.inject(['settings'], ...)` to guarantee safe headless DSH startup without required settings dependencies while mounting the settings card in web profiles.
- **Test**: Added `test/pack7-final-hardening.test.mjs` (9 comprehensive unit tests covering all 9 issues). Total 382/382 tests passing (100% pass, 0 failures).

## 0.2.40 (2026-10-03)

- **Security (Safe File Permissions, #222)**: Storage files (`tasks.json`, `.bak`, `.tmp`, `tasks-history-archive.json`) are strictly written with `0600` mode (`-rw-------`), and storage directory with `0700` mode (`drwx------`). Pre-existing loose permissions are automatically remediated during initialization and saves.
- **Performance & Tech-Debt (Non-Blocking Async Persistence, #244)**: `TaskStore.scheduleSave()` now persists via an asynchronous serialization queue (`fs.promises`) with snapshot versioning (`_saveVersion`, `_lastWrittenVersion`) and atomic rename, eliminating main-thread event loop blocks (~100ms) on large historical stores (~21MB). Synchronous `save()` and `flushSync()` remain available for transaction rollbacks and shutdown guarantees.
- **Security & UI (Honest Transfer Disclosures & Sanitized Export, #240)**: `GET /dsh-cron/tasks/export?sanitize=true` provides a sanitized configuration export that strips secret-bearing fields (`env`, `httpHeaders`, `httpBody`). UI prompts in EN/ZH clearly distinguish between sanitized and raw exports. `validateImportDocument` now strips dummy mask placeholders (`••••••••`) to prevent them from becoming literal secrets.
- **WebUI (Dry-Run & Archive Modal Field Alignment, #241)**: Dry-run modal now directly reads top-level HTTP response fields (`status`, `output`, `durationMs`, `preflight`, `error`). Archive modal now appends newly loaded runs on pagination (`offset > 0`) instead of replacing the page.
- **WebUI (Action Error Handling & Fetch Race Prevention, #242)**: `handleToggleTask` and `handleRunNow` verify HTTP response status codes and display user-visible alerts on 403, 409, and 500 errors. Added optimistic state rollback if a run trigger fails. Implemented a generation counter (`fetchGenRef`) in `fetchTasks` to prevent stale search/filter responses from overwriting current data.
- **Hygiene (Clean Public GitHub Mirror Trees, #246)**: Added `.gitea` to `publish.sh` exclusions and `.gitattributes` export-ignore, guaranteeing that internal Gitea CI workflow files never leak into public GitHub mirror trees.
- **Documentation (Test Environment Sync, #245)**: Updated `index.md` and `AGENTS.md` clean worktree setup commands to use `croner@^10.0.1`.
- **Test**: Added `test/pack6-ui-storage.test.mjs` (8 unit tests covering all 7 issues). Total 373/373 tests passing (0 failures).

## 0.2.36 (2026-10-02)

- **Agent Runner (Real Turn Output & Terminal Status, #227)**: `_executeAgentTurn` now captures the session sequence boundary (`startSeq`), extracts true assistant message text from turn events (`assistant/message`) while isolating previous turns in persistent sessions, and validates terminal turn status (`turn/end` errors or interruptions) to fail the run accordingly.
- **Accounting (Session Event Token & Cost Extraction, #228)**: `_extractUsage` aggregates actual token consumption directly from session stream events (`assistant/message`, `assistant/chunk` usage, and `assistant/attempt`), accounting for uncached input, cached reads, output tokens, and paid failed attempts across retries.
- **Burn Guard (Rolling 24h Cost Ledger, #221)**: Implemented an independent rolling 24-hour cost ledger (`task.costLedger`) persisted in `store.json`. Expenses remain fully counted across archive rotations (even when history exceeds the 100-run active display window) and survive daemon restarts.
- **Scheduler (Context-Preserving Queues, #216)**: Both the global concurrency queue and task overlap queue retain full immutable execution options (`chainDepth`, `prevOutput`, `prevTaskId`, `prevStatus`, `prevCostUsd`). When queued runs drain, options are forwarded to preserve chaining context.
- **Scheduler (Croner Overlap Policy Delegation, #218)**: Removed `protect: true` from Croner instantiation so scheduled cron ticks fire into scheduler's `beginRun` overlap policy (`skip` with history logging, `queue` with delayed execution, `replace` with clean abort).
- **Automation (Recursion-Bounded Structured LLM Actions, #230)**: `trigger_task` action directives enforce a unified recursion ceiling (`chainDepth < 4`, maximum 5 chain links), preventing unbounded loops from self-triggering tasks or cyclical directive chains, with rejections recorded in execution history.
- **Test**: Added `test/agent-accounting-pack3.test.mjs` (7 unit tests covering all 6 audit issues). Total 346/346 tests passing (0 failures).

## 0.2.35 (2026-10-02)

- **Durability (State Consistency, #215)**: `finishRun` now refetches live task records from store before updating completion state, preventing resurrection of deleted tasks and preserving concurrent user edits made during execution.
- **Durability (Shutdown Execution Guarantees, #217)**: `stopAll` drains and empties the concurrency queue immediately, marks scheduler stopped, and clears pending retry timers to guarantee no jobs or retries execute after shutdown.
- **Durability (Atomic Persistence & Rollback, #223)**: `TaskStore.save()` re-throws disk write failures (ENOSPC, EACCES, EIO); in-memory task, settings, and heartbeat mutations rollback on save errors; REST API endpoints return HTTP 500 with rollback details.
- **Durability (Shutdown Debounce Flush, #243)**: `scheduler.stopAll()` and plugin lifecycle disposal hook synchronously invoke `store.flushSync()`, guaranteeing pending run history, costs, and token counters are persisted to disk before process exit or reload.
- **Test**: Added `test/state-durability-pack2.test.mjs` (11 unit tests covering all 4 durability and shutdown vectors). Total 339/339 tests passing (0 failures).

## 0.2.34 (2026-10-02)

- **Release**: Version bump to 0.2.34 for public release.
- **Security (Telegram Webhook, #208)**: Added "X-Telegram-Bot-Api-Secret-Token" validation, fail-closed handling for empty "allowedChatId", replay prevention via "update_id" deduplication, and protected config-owned tasks from modification via Telegram.
- **Security (Code Confirmation, #212)**: Extended code execution detection to shell hooks ("preflightCommand", "preflightType: 'command'", "selfHealingCommand", "command"), enforcing confirmation headers on create, patch, import, and UI.
- **Security (Docker Isolation, #226)**: Isolated container environment in Docker runtime, preventing host process environment secrets from leaking into container process arguments.
- **Security (Worktree & Workspace Fail-Closed, #231)**: Enforced fail-closed behavior on workspace resolution and worktree creation, aborting tasks cleanly rather than falling back into base workspace.
- **Test**: Added "test/security-pack1-audit.test.mjs" (10 unit tests for all 4 security vectors). Total 328/328 tests passing.

## 0.2.33 (2026-10-02)

- **Security Pack 1**: Internal release candidate.

- **Security (Telegram Webhook, #208)**: Added `X-Telegram-Bot-Api-Secret-Token` validation, fail-closed handling for empty `allowedChatId`, replay prevention via `update_id` deduplication, and protected config-owned tasks from modification via Telegram.
- **Security (Code Confirmation, #212)**: Extended code execution detection to shell hooks (`preflightCommand`, `preflightType: 'command'`, `selfHealingCommand`, `command`), enforcing confirmation headers on create, patch, import, and UI.
- **Security (Docker Isolation, #226)**: Isolated container environment in Docker runtime, preventing host process environment secrets from leaking into container process arguments.
- **Security (Worktree & Workspace Fail-Closed, #231)**: Enforced fail-closed behavior on workspace resolution and worktree creation, aborting tasks cleanly rather than falling back into base workspace.
- **Test**: Added `test/security-pack1-audit.test.mjs` (10 unit tests for all 4 security vectors). Total 328/328 tests passing.

## 0.2.32 (2026-10-01)

- **Fix (Client)**: Fixed typo `r1.timestamp` -> `r.timestamp` in Execution Archive modal date expression (reported by @netweaver in GitHub Issue #3).
- **Test**: Added unit test in `test/automation-observability-pack.test.mjs` verifying timestamp fallback handling for `r.at`, `r.timestamp`, and `r.startedAt`.

Notable changes to `@goodandready/dsh-cron`.

## 0.2.30

### Fixed & Reliability
- **Settings Card Dynamic Versioning** (#199):
  Removed hardcoded fallback version in `CronSettingsCard`. The card now retrieves the current installed version dynamically from the server via `/dsh-cron/settings` and the updater service.
- **Strict HTTP Method Enforcement (405 Method Not Allowed)** (#200):
  Enforced HTTP GET method on `/dsh-cron/heartbeat` and `/dsh-cron/models`. Non-GET requests are rejected with `405 Method Not Allowed` and an `Allow: GET` header.
- **Export/Import Route Precedence & Method Validation** (#201):
  Fixed routing conflict on `/tasks/export` and `/tasks/import` where invalid HTTP methods previously fell through to the dynamic `/tasks/:id` route, incorrectly returning 404. Non-GET export and non-POST import requests now immediately return `405 Method Not Allowed`.

### Refactoring & Code Quality
- **Dead Export Cleanup** (#202):
  Removed obsolete unused module exports `createTaskParameters` and `createTaskOutput` from `lib/index.js`, left behind from the legacy split tool implementation.
- **DSH Theme Semantic Token Adoption** (#203):
  Replaced 80 hardcoded hex color values across client modules (`styles`, `modal-dialogs`, `modal-task-form-tail`, `settings-card`) with official DSH theme variables (`var(--dsw-alias-...)`, `var(--dsh-cron-...)`). Bundle hex count reduced to 0.
- **Cordis Context Logging Migration** (#204):
  Replaced 72 direct `console.*` calls across 14 server modules with unified Cordis context logging (`ctx.logger`) via singleton `lib/logger.js`.

## 0.2.29

### Performance & Tooling Architecture
- **Unified Model Tool Consolidation** (#196):
  Consolidated 9 separate model tools (`cron_create_task`, `cron_schedule_task`, `cron_list_tasks`, `cron_pause_task`, `cron_resume_task`, `cron_delete_task`, `cron_run_task`, `cron_get_task`, `cron_update_task`) into 1 unified tool `cron` with `action`: `create`, `list`, `get`, `update`, `pause`, `resume`, `run`, `delete`. Reduces model tool schema footprint by ~88% (~13.6k characters down to ~1.5k characters), eliminating context window bloat across all DSH sessions.
- **Separation of Concerns with DSH Core Schedule** (#196):
  Simple in-chat reminders and timed prompts belong to built-in `@deepseek-ai/dsh-schedule` (`schedule_create`). In tool descriptions and agent prompts (`lib/prompt.js`, `lib/client-src/52-cron-screen-actions.js`), models are instructed to delegate in-chat reminders to `schedule_create` and reserve `cron` for unattended background automation in separate isolated sessions, shell/code runtimes (`script`, `node`, `python`, `http`, `ssh`, `docker`), git worktree isolation, multi-channel delivery, cost guards, and failure monitoring.
- **Graceful Legacy Migration**:
  Calls with legacy tool names or legacy actions are intercepted and rejected with informative migration hints directing the agent to `cron` with the corresponding `action`.
- **DSH Core schedule vs dsh-cron Documentation**:
  Added comparison table and consolidated tool documentation in `README.md`, `README.ru.md`, and `README.zh.md`. Updated `package.json` description and `docs/design/DESIGN.md` contract.

## 0.2.28

### Security & Hardening
- **HTTP Source Guard & Remote Caller Verification** (#86):
  Hardened incoming request validation (`isTrustedRequest`). Non-loopback remote callers are rejected with `403 Forbidden` unless authenticated via `Authorization: Bearer <token>` or `x-dsh-cron-token`. Browser requests strictly require matching `Host` and `Origin` headers, disallow `Origin: null`, and enforce `Sec-Fetch-Site` (`same-origin` or `none`).
- **Heartbeat Endpoint Method Enforcement** (#86):
  Restricted `/dsh-cron/heartbeat-ping/:id` and `/dsh-cron/tasks/:id/heartbeat` endpoints strictly to the `POST` HTTP method, returning `405 Method Not Allowed` for any other methods. Caller validation prevents remote unauthorized heartbeat registration.
- **Task Secret Redaction & In-Place Restoration** (#86):
  Redacted sensitive values (`env` variables, `httpHeaders` values, and `httpBody` payload) with `'[REDACTED]'` in all task `GET` responses (`/dsh-cron/tasks` and `/dsh-cron/tasks/:id`). When updating existing tasks via `POST` or `PATCH`, any `'[REDACTED]'` values in the payload seamlessly retain their original secret values in storage.

## 0.2.27

### Fixed & Reliability
- **Safe optional Cordis service resolution for agent presets** (#192, GitHub #2):
  Replaced bare property access `ctx.agentPresets` in scheduled task runner (`lib/runner.js`) and chat starter (`lib/chat-start.js`) with safe dynamic service lookup `(typeof ctx.get === 'function' ? ctx.get('agentPresets') : ctx.agentPresets)`. This prevents Cordis Proxy traps from throwing `cannot get property "agentPresets" without inject` when the optional `agentPresets` service is not registered in the host environment, allowing the graceful fallback to operate as designed.

## 0.2.26

### Fixed & Compatibility
- **Producer-owned source kinds on DSH format v4** (#189):
  Migrated durable agent followup messages in scheduled tasks, resumed sessions (`lib/runner.js`), interactive chat setup (`lib/chat-start.js`), and helper calls (`lib/llm-ask.js`) to producer-owned source kinds (`{ kind: 'plugin:dsh-cron', form: '...' }`). This eliminates `SessionFormatError: format v4 message requires a producer-owned source kind` on `@deepseek-ai/dsh-session-format-v3-to-v4`.

## 0.2.25

### Fixed
- **Client fiber on current DSH** (#186): the browser client no longer injects `settingsScope`. Current DeepSeek Harness does not provide that service, so the fiber stayed pending and the cron UI never mounted. Host settings already use the native config editor.

## 0.2.24

### Fixed & Compatibility
- **DSH 0.1.7 Settings Migration & Schema Projections** (#184):
  Removed obsolete `sctx.settings.register` invocation, eliminating the `sctx.settings.register is not a function` warning/error on DeepSeek Harness 0.1.7 (`@deepseek-ai/dsh@0.1.7-alpha.1`).
  Declared editable settings in `Config` schema with `.volatile()` so native DSH 0.1.7 config editor projects and edits fields live via `configEditor.edit()`.
  Introduced `unwrapConfig` Proxy helper for transparent access to volatile values across scheduler and delivery transports.
  Made the `settings` service optional in plugin injection.
  Synchronized configuration writes between `TaskStore` and DSH 0.1.7 `settings.update('dsh-cron', patch)`.

## 0.2.23

### Performance & Optimizations
- **Debounced Asynchronous Storage & Compact History Archive** (#179):
  Coalesced state saves (`scheduleSave(50)`) for run completions eliminate Node.js
  event loop blocking during high-frequency execution ticks. Added synchronous `flushSync()`
  for process termination and testing. Throttled `.bak` generation to at most once per 60s
  and optimized `tasks-history-archive.json` to compact JSON.
- **Throttled Sidebar MutationObserver** (#180):
  Optimized sidebar jobs DOM observer with immediate short-circuiting when connected and
  coalesced DOM checks into `requestAnimationFrame`, eliminating UI stutter and DOM-thrashing
  during fast LLM token streaming in chat.

### Fixed & Hardened
- **Pre-flight Budget Gate & Notification Error Logging** (#181):
  Added synchronous pre-flight budget validation before starting task executions: tasks
  that have already exceeded cumulative spend, 24h rolling budget, or token limits are
  auto-paused immediately without launching expensive LLM runs. Notification errors
  during Burn Guard triggers are now properly captured and logged via `bestEffort`.
- **Client Source Modularity** (#182):
  Decomposed `52-cron-screen-actions.js` (586 lines) into two focused sub-modules
  (`52-cron-screen-actions.js` 226 lines, `53-cron-screen-modal-actions.js` 360 lines),
  bringing all client source modules comfortably within standard limits (<450 lines).

## 0.2.22

### Added
- **Task Chaining Context & Dynamic Prompt Variables** (#171):
  Tasks can interpolate execution variables into prompts at runtime, including
  `{{date}}`, `{{time}}`, `{{datetime}}`, `{{timestamp}}`, `{{year}}`, `{{month}}`,
  `{{day}}`, `{{taskId}}`, `{{taskName}}`, and `{{runCount}}`. Chained downstream
  tasks consume upstream outputs and status via `{{prev.output}}`, `{{prev.taskId}}`,
  and `{{prev.status}}` (with corresponding `$DSH_PREV_*` environment variables for shell tasks).
- **Token & Cost Burn Guard** (#173):
  Enforce strict per-task budget controls via `costLimitUsd`, `dailyCostLimitUsd`, and
  `tokenLimit`. Automatically pauses offending tasks with a descriptive `pausedReason`
  and dispatches alerts across configured notification channels.
- **Interactive Telegram Bot Commands** (#175):
  Manage and inspect scheduled tasks remotely via Telegram bot webhook
  (`/dsh-cron/api/telegram-webhook`). Supports `/status`, `/tasks`, `/run <id>`,
  `/pause <id>`, `/resume <id>`, `/log <id>`, and `/help`. Authenticated via `telegramAllowedChatIds`.
- **Quick Schedule Presets & Paused Reason UI** (#177):
  Modal form provides quick one-click schedule presets (`15m`, `1h`, `Daily 09:00`,
  `Weekdays`, `Weekly Mon`) with natural-language preview, and task cards display
  warning badges for guard-paused tasks.

## 0.2.21

### Fixed
- **Settings reachable again on the plugin's own page**: the current DSH core
  (0.1.6-alpha.2) renders a plugin's configuration page only for entries registered
  in the plugin-list seat `plugins.item`. The view-aware settings card is now
  registered there (`id: 'dsh-cron'`, order 60, static label); the row seat and the
  legacy `settings.plugin.item` seat stay as fallbacks, and the rule from #102 (no
  top-level section fallback) is preserved. Sources edited in `lib/client-src`,
  `lib/client.js` rebuilt.

## 0.2.20

### Fixed
- **Settings reachable again**: the card registered into `settings.plugin.item`, a
  slot the current DSH core (0.1.6-alpha.2) no longer renders, so the plugin's
  settings were unreachable. The surface now registers into the Plugins page row
  seat `plugins.row.config` first, keyed `@goodandready/dsh-cron#dsh-cron`
  (`rowConfigKey(package, rowId)`): the plugin's row gains a configure control whose
  page is the settings form (`view: 'page'`, open and without our card chrome — the
  host page draws the title, icon, crumb and padding) plus a one-line state for
  `view: 'summary'`. The legacy seat stays registered as a fallback, and the rule
  from #102 (no top-level section fallback) is preserved.
- The card contract test (#100) now expects the head to honour the row-seat page
  view as well as the local collapse state.

### Added
- This changelog.