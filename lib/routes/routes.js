import { collectDigestMetrics, formatDigestReport, dispatchDigest } from '../digest.js';
import { readFileSync } from 'node:fs';
import { handleTaskWebhookRoute } from './api-task-webhook.js';
import { calculateCostHeatmap } from '../timeline.js';
import { buildAnalyticsDigest, formatDigestMarkdown, sendAnalyticsDigest } from '../analytics-digest.js';
import { listVerifiedRecipes } from '../recipes-catalog.js';
import { randomUUID } from 'node:crypto';
import { createCronApiHandler } from './api.js';
import { createMetricsHandler } from './metrics.js';
import { createExternalApiHandler, EXTERNAL_API_PREFIX } from './external-api.js';
import { getModelsHandler } from '../models-handler.js';
import { chatStartHandler } from '../chat-start.js';
import { distillSessionHandler, DistillError, validateSessionId } from '../session-distiller.js';
import { sendJson, rejectCrossOrigin, readBody, parseJsonBody, SCRIPT_CONFIRM_HEADER } from '../http-utils.js';
import { recipesByCategory } from '../recipes.js';
import { sendTelegramMessage, createTelegramTaskKeyboard } from '../telegram.js';
import { createKanbanCard } from '../integrations.js';
import { sanitizeSettingsPayload, applySettingsToScope } from '../settings.js';
import { buildTaskGraphModel } from '../dag.js';
import { buildScheduleImport, IMPORT_FORMATS } from '../importers.js';
import { simulateTimeline, simulateChain } from '../schedule-sim.js';
import { listIncidents, resolveIncident } from '../incidents.js';
import { executeCreateTask } from '../task-create.js';
import { hasCodeExecutingTask } from '../store/task-transfer.js';
import { resolveTelegramSecrets } from '../secrets.js';
import { fetchWithTimeout } from '../http-utils.js';
import { handleNotificationQueueRoute } from './api-notifications.js';
import { handleCostAdvisorRoute } from './api-cost-advisor.js';
import { handleDagApplyRoute } from './api-dag.js';
import { handleGitopsWorkspacesRoute, handleGitopsActionRoute } from './api-gitops.js';


const CLIENT_CSS = readFileSync(new URL('../client.css', import.meta.url), 'utf8');
const LOCALES_JSON = readFileSync(new URL('../locales.json', import.meta.url), 'utf8');


export function registerRoutes(ctx, { store, scheduler, recommendations }) {
  // Growth pack: SLO incidents (item 5) — list and manual resolve.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/incidents',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      const url = new URL(req.url, 'http://127.0.0.1');
      const status = url.searchParams.get('status') || 'all';
      sendJson(res, 200, { ok: true, incidents: listIncidents(store, { status }) });
    }
  }), 'dsh-cron: /incidents');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/incidents/resolve',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('POST only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      const { body, error } = await readBody(req, res);
      if (error) return;
      if (!body || !body.id) {
        sendJson(res, 400, { ok: false, error: 'id is required' });
        return;
      }
      const result = resolveIncident(store, String(body.id), { by: body.by || 'web-user', note: body.note || '' });
      if (!result.ok) {
        sendJson(res, 404, result);
        return;
      }
      if (typeof store.flushAsync === 'function') await store.flushAsync();
      sendJson(res, 200, { ok: true, incident: result.incident });
    }
  }), 'dsh-cron: /incidents/resolve');

  // Notification digest queue (#536): status and manual flush.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/notifications/flush',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        await handleNotificationQueueRoute({
          store,
          scheduler,
          req,
          res,
          apiToken: settings.apiToken,
          ctx,
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
      }
    }
  }), 'dsh-cron: /notifications/flush');

  // Cost optimization recommendations (#537).
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/cost-advisor',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        const url = new URL(req.url, 'http://127.0.0.1');
        await handleCostAdvisorRoute({
          store,
          req,
          res,
          url,
          apiToken: settings.apiToken,
          ctx,
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
      }
    }
  }), 'dsh-cron: /cost-advisor');

  // Interactive DAG editor save (#538).
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/dag/apply',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        await handleDagApplyRoute({
          store,
          scheduler,
          req,
          res,
          apiToken: settings.apiToken,
          ctx,
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
      }
    }
  }), 'dsh-cron: /dag/apply');

  // GitOps sync (#539): registered workspaces, plan and store-file sync.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/gitops/workspaces',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        await handleGitopsWorkspacesRoute({
          req,
          res,
          apiToken: settings.apiToken,
          ctx,
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
      }
    }
  }), 'dsh-cron: /gitops/workspaces');

  for (const action of ['plan', 'export', 'import']) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: `/dsh-cron/gitops/${action}`,
      handler: async (req, res) => {
        try {
          const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
          await handleGitopsActionRoute({
            action,
            store,
            scheduler,
            req,
            res,
            apiToken: settings.apiToken,
            ctx,
          });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
        }
      }
    }), `dsh-cron: /gitops/${action}`);
  }

  // Growth pack: schedule simulator (item 4) — next occurrences, scope/duplicate
  // conflicts over a bounded horizon, and chain dry-runs with mocked outcomes.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/schedule/simulate',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      const url = new URL(req.url, 'http://127.0.0.1');
      const days = Number(url.searchParams.get('days')) || 7;
      const limit = Number(url.searchParams.get('limit')) || 50;
      const tasks = store.list({ status: 'all' });
      const result = simulateTimeline({
        tasks,
        days,
        maxPerTask: limit,
        getHistory: (taskId) => (typeof store.getHistory === 'function' ? store.getHistory(taskId) : []),
      });
      sendJson(res, 200, { ok: true, ...result });
    }
  }), 'dsh-cron: /schedule/simulate');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/schedule/chain-simulate',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('POST only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      const { body, error } = await readBody(req, res);
      if (error) return;
      if (!body || !body.taskId) {
        sendJson(res, 400, { ok: false, error: 'taskId is required' });
        return;
      }
      const tasks = store.list({ status: 'all' });
      const tasksById = new Map(tasks.map((t) => [t.id, t]));
      if (!tasksById.has(String(body.taskId))) {
        sendJson(res, 404, { ok: false, error: 'Task not found' });
        return;
      }
      const result = simulateChain({
        taskId: body.taskId,
        tasksById,
        mocks: body.mocks && typeof body.mocks === 'object' ? body.mocks : {},
        maxDepth: body.maxDepth,
      });
      sendJson(res, 200, result);
    }
  }), 'dsh-cron: /schedule/chain-simulate');

  // Growth pack: schedule importers — read-only format list plus a dry-run/apply
  // endpoint that turns crontab / GitHub Actions / CronJob entries into paused
  // dsh-cron drafts.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/import/formats',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      sendJson(res, 200, {
        ok: true,
        formats: [
          { id: 'crontab', label: 'User crontab', example: '*/15 * * * * /usr/local/bin/backup.sh' },
          { id: 'github-actions', label: 'GitHub Actions workflow', example: 'on:\n  schedule:\n    - cron: \'0 2 * * *\'' },
          { id: 'kubernetes-cronjob', label: 'Kubernetes CronJob', example: 'spec:\n  schedule: "0 2 * * *"' },
        ],
      });
    }
  }), 'dsh-cron: /import/formats');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/import/schedule',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('POST only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
      const { body, error } = await readBody(req, res);
      if (error) return;
      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { ok: false, error: 'JSON body is required: { format, content, dryRun? }' });
        return;
      }
      if (!IMPORT_FORMATS.includes(String(body.format || '').toLowerCase())) {
        sendJson(res, 400, { ok: false, error: `format must be one of: ${IMPORT_FORMATS.join(', ')}` });
        return;
      }
      let built;
      try {
        built = buildScheduleImport({
          format: body.format,
          content: body.content,
          existingTasks: store.list({ status: 'all' }),
        });
      } catch (parseErr) {
        sendJson(res, 400, { ok: false, error: `import failed: ${parseErr.message}` });
        return;
      }
      if (!built.ok) {
        sendJson(res, 400, { ok: false, error: (built.errors && built.errors[0]) || 'import failed', details: built.errors });
        return;
      }
      // Schedule drafts can execute code (crontab commands, CronJob command):
      // they need the same explicit confirmation as any other HTTP import
      // (#86).
      if (hasCodeExecutingTask(built.plan.add) && req.headers[SCRIPT_CONFIRM_HEADER] !== 'script') {
        sendJson(res, 403, {
          ok: false,
          error: `Importing code-executing tasks over HTTP requires the ${SCRIPT_CONFIRM_HEADER}: script header`,
        });
        return;
      }
      const summary = {
        format: built.format,
        add: built.plan.add.length,
        skipped: built.plan.skipped.length,
        warnings: built.warnings,
        errors: built.errors,
      };
      if (body.dryRun) {
        sendJson(res, 200, {
          ok: true,
          dryRun: true,
          summary,
          preview: built.plan.add.map((task) => ({ title: task.title, schedule: task.schedule, type: task.type, origin: task.origin })),
        });
        return;
      }
      const created = [];
      const failures = [];
      for (const draft of built.plan.add) {
        try {
          const result = executeCreateTask(store, scheduler, draft);
          created.push({ id: result.task.id, title: result.task.title, schedule: result.task.scheduleText || result.task.schedule, type: result.task.type, origin: result.task.origin });
        } catch (createErr) {
          failures.push({ title: draft.title, error: createErr.message });
        }
      }
      await store.flushAsync();
      sendJson(res, 200, {
        ok: failures.length === 0,
        summary: { ...summary, created: created.length, failed: failures.length },
        created,
        failures,
        warnings: built.warnings,
      });
    }
  }), 'dsh-cron: /import/schedule');

  // Monthly history archives collection route (#391)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/history/archives',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      const apiToken = settings.apiToken;
      if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      const archives = typeof store?.listMonthlyArchives === 'function' ? store.listMonthlyArchives() : [];
      res.end(JSON.stringify({ ok: true, archives }));
    }
  }), 'dsh-cron: /history/archives');

  // Specific monthly history archive route (#391)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/history/archive/',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      const apiToken = settings.apiToken;
      if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
      const url = new URL(req.url, 'http://127.0.0.1');
      const month = url.pathname.replace(/^\/dsh-cron\/history\/archive\//, '').replace(/\/$/, '');
      if (!/^\d{4}-\d{2}$/.test(month)) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid month format, expected YYYY-MM' }));
        return;
      }
      const archive = typeof store?.getMonthlyArchive === 'function' ? store.getMonthlyArchive(month) : null;
      if (!archive) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: `Archive for month "${month}" not found` }));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({ ok: true, month, archive }));
    }
  }), 'dsh-cron: /history/archive/:month');

  // Health probe route (#384)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'anonymous',
    path: '/dsh-cron/health',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      });
      const tasks = typeof store?.list === 'function' ? store.list().length : 0;
      res.end(JSON.stringify({
        status: 'ok',
        plugin: '@goodandready/dsh-cron',
        tasks,
        uptimeSec: Math.floor(process.uptime()),
      }));
    }
  }), 'dsh-cron: /health');

  // Client locales route (#374)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'anonymous',
    path: '/dsh-cron/locales.json',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=300'
      });
      res.end(LOCALES_JSON);
    }
  }), 'dsh-cron: /locales.json');

  // Client CSS stylesheet route (#374)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'anonymous',
    path: '/dsh-cron/client.css',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('GET only');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/css; charset=utf-8',
        'cache-control': 'public, max-age=300'
      });
      res.end(CLIENT_CSS);
    }
  }), 'dsh-cron: /client.css');

  // handler per route family; registered WITHOUT the trailing slash (#96)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/tasks',
    handler: createCronApiHandler(store, scheduler, { recommendations, ctx })
  }), 'dsh-cron: /tasks[...]');

  // Alias route /dsh-cron/action/:id/:action for backward compatibility (#66)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/action',
    handler: createCronApiHandler(store, scheduler, { ctx })
  }), 'dsh-cron: /action/:id/:action');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/telegram',
    handler: createCronApiHandler(store, scheduler, { ctx })
  }), 'dsh-cron: /telegram[...]');

  // Incoming HTTP Webhook triggers (#348)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/webhook',
    handler: (req, res) => handleTaskWebhookRoute({ store, scheduler, req, res })
  }), 'dsh-cron: /webhook[...]');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/heartbeat-ping',
    handler: createCronApiHandler(store, scheduler, { ctx })
  }), 'dsh-cron: /heartbeat-ping[...]');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/schedule',
    handler: createCronApiHandler(store, scheduler, { ctx })
  }), 'dsh-cron: /schedule[...]');


  // Chain retry from failed step (#319)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/chains',
    handler: (req, res) => handleChainRoutes(store, scheduler, req, res, ctx)
  }), 'dsh-cron: /chains[...]');

  // Run artifacts listing, download and safe preview (#321)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/runs',
    handler: (req, res) => handleRunArtifactRoutes(store, req, res, ctx)
  }), 'dsh-cron: /runs[...]');

  // GET /dsh-cron/metrics (#53) — Prometheus text exposition
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'anonymous',
    path: '/dsh-cron/metrics',
    handler: createMetricsHandler({ store, scheduler })
  }), 'dsh-cron: /metrics');

  // External REST API under /dsh-cron/api/* (#54, ADR-0001): the only surface
  // guarded by a bearer token, so CI and host automation can drive the
  // scheduler without a browser session. The token is read per request, so a
  // settings change applies without a restart.
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: EXTERNAL_API_PREFIX,
    handler: createExternalApiHandler({
      store,
      scheduler,
      getToken: () => store.getSettings().apiToken || ''
    })
  }), 'dsh-cron: /api[...]');

  // GET /dsh-cron/models
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/models',
    handler: async (req, res) => {
      const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
      const apiToken = settings.apiToken;
      if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
      await getModelsHandler(ctx, req, res, sendJson);
    }
  }), 'dsh-cron: /models');

  // POST /dsh-cron/chat/start
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/chat/start',
    handler: async (req, res) => {
      if (req.method === 'POST' && rejectCrossOrigin(req, res, { ctx })) return;
      await chatStartHandler(ctx, req, res, parseJsonBody, sendJson, randomUUID);
    }
  }), 'dsh-cron: /chat/start');

  // POST /dsh-cron/sessions/:sessionId/distill (issue #532)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/sessions',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        if (rejectCrossOrigin(req, res, { apiToken: settings.apiToken, ctx })) return;
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        const url = new URL(req.url, 'http://127.0.0.1');
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length !== 4 || parts[0] !== 'dsh-cron' || parts[1] !== 'sessions' || parts[3] !== 'distill') {
          sendJson(res, 404, { ok: false, error: 'Not found' });
          return;
        }
        let sessionId;
        try {
          sessionId = validateSessionId(decodeURIComponent(parts[2]));
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message, code: err.code || 'distill-invalid-session' });
          return;
        }
        const { body, error } = await readBody(req, res);
        if (error) return;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object', code: 'distill-invalid-body' });
          return;
        }
        const controller = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) controller.abort(new Error('Session distillation request was cancelled'));
        };
        if (typeof res.on === 'function') res.on('close', onClose);
        const timer = setTimeout(() => controller.abort(new Error('Session distillation timed out')), 45000);
        if (typeof timer.unref === 'function') timer.unref();
        try {
          const payload = body;
          const draft = await distillSessionHandler({
            ctx,
            body: { ...payload, sessionId, signal: controller.signal },
          });
          sendJson(res, 200, { ok: true, draft });
        } catch (err) {
          const status = err instanceof DistillError ? err.statusCode : (err.statusCode || 500);
          sendJson(res, status, {
            ok: false,
            error: (err && err.message) || String(err),
            ...(err && err.code ? { code: err.code } : {}),
          });
        } finally {
          clearTimeout(timer);
          if (typeof res.removeListener === 'function') res.removeListener('close', onClose);
        }
      } catch (err) {
        sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /sessions/distill');

  // GET & POST /dsh-cron/digest (#414)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/digest',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        const apiToken = settings.apiToken;
        if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

        const url = new URL(req.url, 'http://127.0.0.1');
        const hours = Number(url.searchParams.get('hours')) || 24;
        const metrics = collectDigestMetrics(store, { windowMs: hours * 3600000 });
        const report = formatDigestReport(metrics);

        if (req.method === 'GET') {
          sendJson(res, 200, { ok: true, metrics, report });
          return;
        }

        if (req.method === 'POST') {
          const resolvedTelegram = await resolveTelegramSecrets(ctx, settings);
          const results = await dispatchDigest(report, {
            ...settings,
            botToken: resolvedTelegram.botToken || settings.botToken || '',
            chatId: resolvedTelegram.chatId || settings.chatId || '',
          });
          sendJson(res, 200, { ok: true, report, metrics, results });
          return;
        }

        res.statusCode = 405;
        res.end();
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /digest');

  // Analytics digest routes (#330)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-cron/analytics',
    handler: async (req, res) => {
      try {
        const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
        const apiToken = settings.apiToken;
        if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

        const url = new URL(req.url, 'http://127.0.0.1');
        const path = url.pathname;

        if (req.method === 'GET') {
          if (path === '/dsh-cron/analytics/heatmap') {
            const modelFilter = url.searchParams.get('model') || null;
            const providerFilter = url.searchParams.get('provider') || null;
            const costLedger = store.costLedger || [];
            let history = [];
            if (store.history) {
              if (typeof store.history.values === 'function') {
                for (const runs of store.history.values()) {
                  if (Array.isArray(runs)) history.push(...runs);
                }
              } else if (typeof store.history === 'object') {
                for (const runs of Object.values(store.history)) {
                  if (Array.isArray(runs)) history.push(...runs);
                }
              }
            }
            const heatmap = calculateCostHeatmap({ costLedger, history, modelFilter, providerFilter });
            sendJson(res, 200, { ok: true, heatmap });
            return;
          }
          const days = parseInt(url.searchParams.get('days') || '7', 10);
          const tasks = store.list ? store.list() : Object.values(store.tasks || {});
          let history = [];
          if (store.history) {
            if (typeof store.history.values === 'function') {
              for (const runs of store.history.values()) {
                if (Array.isArray(runs)) history.push(...runs);
              }
            } else if (typeof store.history === 'object') {
              for (const runs of Object.values(store.history)) {
                if (Array.isArray(runs)) history.push(...runs);
              }
            }
          }
          const costLedger = store.costLedger || [];
          const digest = buildAnalyticsDigest({ tasks, history, costLedger, periodDays: days });
          const markdown = formatDigestMarkdown(digest);
          sendJson(res, 200, { ok: true, digest, markdown });
          return;
        }

        if (req.method === 'POST') {
          if (rejectCrossOrigin(req, res, { ctx })) return;
          const { body, error } = await readBody(req, res);
          if (error) return;
          const days = parseInt(body?.days || url.searchParams.get('days') || '7', 10);
          const tasks = store.list ? store.list() : Object.values(store.tasks || {});
          let history = [];
          if (store.history) {
            if (typeof store.history.values === 'function') {
              for (const runs of store.history.values()) {
                if (Array.isArray(runs)) history.push(...runs);
              }
            } else if (typeof store.history === 'object') {
              for (const runs of Object.values(store.history)) {
                if (Array.isArray(runs)) history.push(...runs);
              }
            }
          }
          const costLedger = store.costLedger || [];
          const digest = buildAnalyticsDigest({ tasks, history, costLedger, periodDays: days });
          const settings = store.getSettings ? store.getSettings() : {};
          const resolvedTelegram = await resolveTelegramSecrets(ctx, settings);
          const botToken = resolvedTelegram.botToken || settings.botToken || '';
          const chatId = resolvedTelegram.chatId || settings.chatId || '';
          const deliveryConfig = {
            telegram: body?.telegram !== false && Boolean(botToken && chatId),
            webhookUrl: body?.webhookUrl || '',
          };
          const channels = {
            sendTelegram: async (text) => sendTelegramMessage({ botToken, chatId, text }),
            sendWebhook: async (targetUrl, payload) => {
              const r = await fetchWithTimeout(targetUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              }, 15000);
              return { ok: r.ok, status: r.status };
            },
          };
          const delivery = await sendAnalyticsDigest({ digest, channels, deliveryConfig });
          if (body?.telegram !== false && !deliveryConfig.telegram && !delivery.telegram) {
            delivery.telegram = { error: 'telegram botToken or chatId is not configured' };
          }
          sendJson(res, 200, { ok: true, digest, delivery });
          return;
        }

        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /analytics');

  // GET /dsh-cron/recipes (#48): the built-in recipe catalog.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/recipes',
    handler: async (req, res) => {
      try {
        if ((req.method || 'GET') !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const settings = store.getSettings ? store.getSettings() : {};
        const apiToken = settings.apiToken;
        if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
        const categories = recipesByCategory();
        const recipes = listVerifiedRecipes(settings);
        sendJson(res, 200, { ok: true, categories, recipes });
      } catch (err) {
        sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /recipes');

  // GET /dsh-cron/heartbeat (#16): liveness probe for external monitors.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/heartbeat',
    handler: async (req, res) => {
      try {
        if ((req.method || 'GET') !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const settings = store.getSettings ? store.getSettings() : {};
        const apiToken = settings.apiToken;
        if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

        const tasks = store.list({ status: 'active' });
        const lastRuns = tasks.map((t) => t.lastRunAt || 0);
        sendJson(res, 200, {
          ok: true,
          activeTasks: tasks.length,
          running: scheduler.runningCount(),
          lastRunAt: lastRuns.length ? Math.max(...lastRuns) : null,
          serverTime: Date.now(),
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /heartbeat');

  // POST /dsh-cron/telegram/test
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/telegram/test',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        if (rejectCrossOrigin(req, res, { ctx })) return;
        const { body, error } = await readBody(req, res);
        if (error) return;
        const settings = store.getSettings();
        const botToken = body.botToken || settings.botToken;
        const chatId = body.chatId || settings.chatId;

        if (!botToken || !chatId) {
          sendJson(res, 400, { ok: false, error: 'botToken or chatId is not configured' });
          return;
        }

        const text = `🔔 *dsh-cron test notification*\n\nConnection between DSH Cron and Telegram is working! Checked at: \`${new Date().toISOString()}\``;
        const replyMarkup = createTelegramTaskKeyboard(undefined, undefined);
        await sendTelegramMessage({ botToken, chatId, text, replyMarkup });
        sendJson(res, 200, { ok: true, message: 'Test message sent successfully' });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /telegram/test');

  // POST /dsh-cron/kanban/test
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-cron/kanban/test',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        if (rejectCrossOrigin(req, res, { ctx })) return;
        const { body, error } = await readBody(req, res);
        if (error) return;
        const settings = store.getSettings();
        const kanbanBaseUrl = body.kanbanBaseUrl || settings.kanbanBaseUrl || 'http://127.0.0.1:3000';

        const result = await createKanbanCard({
          title: '[Test] dsh-cron -> Kanban connectivity check',
          body: `Test card created automatically by the \`dsh-cron\` module at ${new Date().toISOString()}.`,
          board: 'main',
          column: 'backlog',
          labels: ['cron', 'test'],
          kanbanBaseUrl
        });

        if (result.success) {
          sendJson(res, 200, { ok: true, task: result.task });
        } else {
          sendJson(res, 500, { ok: false, error: result.error });
        }
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
    }
  }), 'dsh-cron: /kanban/test');
}


/**
 * Handler for chain step retries (#319)
 */
export async function handleChainRoutes(store, scheduler, req, res, ctx) {
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  const apiToken = settings.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  const url = new URL(req.url, 'http://localhost');

  // GET /dsh-cron/chains/:chainRunId (#334)
  const getMatch = url.pathname.match(/^\/dsh-cron\/chains\/([^\/]+)$/);
  if (getMatch && req.method === 'GET') {
    const chainRunId = getMatch[1];
    const snapshots = store.chainCheckpointManager ? store.chainCheckpointManager.getChainSnapshots(chainRunId) : [];
    const relevantTasks = [];
    const stepIds = new Set(snapshots.map((s) => s.stepTaskId));
    if (store.tasks) {
      for (const t of Object.values(store.tasks)) {
        if (t && (stepIds.has(t.id) || t.onSuccess || t.onFailure || t.dependsOn)) {
          relevantTasks.push(t);
        }
      }
    }
    const graph = buildTaskGraphModel(relevantTasks, snapshots);
    sendJson(res, 200, { ok: true, chainRunId, snapshots, graph });
    return;
  }

  // POST /dsh-cron/chains/:chainRunId/retry-from/:stepTaskId (#319, #328)
  const m = url.pathname.match(/^\/dsh-cron\/chains\/([^\/]+)\/retry-from\/([^\/]+)$/);
  if (!m) {
    sendJson(res, 404, { ok: false, error: 'Route not found' });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const [, chainRunId, stepTaskId] = m;
  const result = await store.chainCheckpointManager.retryChainFromStep(scheduler, chainRunId, stepTaskId);
  if (!result.ok) {
    sendJson(res, 400, result);
    return;
  }
  sendJson(res, 200, result);
}

/**
 * Handler for run artifacts (#321)
 */
export async function handleRunArtifactRoutes(store, req, res, ctx) {
  const url = new URL(req.url, 'http://localhost');
  const m = url.pathname.match(/^\/dsh-cron\/runs\/([^\/]+)\/artifacts(?:\/([^\/]+)(?:\/(preview))?)?$/);
  if (!m) {
    sendJson(res, 404, { ok: false, error: 'Route not found' });
    return;
  }
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  const apiToken = settings.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

  const [, runId, artifactId, action] = m;
  if (!artifactId) {
    const artifacts = store.getArtifactsForRun(runId);
    sendJson(res, 200, { ok: true, runId, artifacts });
    return;
  }
  const artifacts = store.getArtifactsForRun(runId);
  const record = artifacts.find((a) => a.id === artifactId);
  if (!record) {
    sendJson(res, 404, { ok: false, error: 'Artifact record not found' });
    return;
  }
  if (action === 'preview') {
    const preview = store.artifactManager.generatePreview(artifactId, record.name);
    sendJson(res, preview.ok ? 200 : 404, preview);
    return;
  }
  const buf = store.artifactManager.readArtifact(artifactId, record.name);
  if (!buf) {
    sendJson(res, 404, { ok: false, error: 'Artifact file missing from disk (expired or removed)' });
    return;
  }
  res.writeHead(200, {
    'Content-Type': record.mimeType || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(record.name)}"`,
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}
