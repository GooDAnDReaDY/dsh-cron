/**
 * Schedule importers (growth pack, issue #530, item 3).
 *
 * Pure parsers that turn existing schedules from other tools into paused
 * dsh-cron task drafts: a user crontab, a GitHub Actions workflow's
 * `on: schedule:` block, or a Kubernetes CronJob manifest. Nothing is applied
 * here — `buildScheduleImport` returns a plan the API can dry-run, and every
 * created task starts paused with an `origin` marker so the source is visible.
 */

export const IMPORT_FORMATS = ['crontab', 'github-actions', 'kubernetes-cronjob'];

const CRON_ALIASES = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

/** First 5-field cron (or a @alias) at the start of a line. */
function splitCronLine(line) {
  const trimmed = line.trim();
  const aliasMatch = trimmed.match(/^(@[a-zA-Z]+)\s+(.+)$/);
  if (aliasMatch) {
    const alias = aliasMatch[1].toLowerCase();
    if (alias === '@reboot') return { schedule: null, command: aliasMatch[2], warning: '@reboot is not supported (no boot event); entry skipped' };
    const schedule = CRON_ALIASES[alias];
    if (!schedule) return { schedule: null, command: aliasMatch[2], warning: `unknown cron alias "${aliasMatch[1]}"` };
    return { schedule, command: aliasMatch[2].trim() };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length < 6) return null;
  const schedule = parts.slice(0, 5).join(' ');
  if (!/^[\d*/,\-]+$/.test(parts[0]) || !/^[\d*/,\-]+$/.test(parts[1])) return null;
  return { schedule, command: parts.slice(5).join(' ') };
}

/**
 * Parse a crontab text. Comments directly above a schedule line become the
 * task title; environment assignments and blank lines are ignored.
 */
export function parseCrontab(text) {
  const entries = [];
  const warnings = [];
  const lines = String(text || '').split(/\r?\n/);
  let pendingComment = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { pendingComment = ''; continue; }
    if (trimmed.startsWith('#')) {
      const comment = trimmed.replace(/^#+\s?/, '').trim();
      pendingComment = comment || pendingComment;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)) { pendingComment = ''; continue; } // env assignment
    const parsed = splitCronLine(trimmed);
    if (!parsed) { pendingComment = ''; continue; }
    if (parsed.warning) { warnings.push({ line: i + 1, warning: parsed.warning }); pendingComment = ''; continue; }
    entries.push({
      title: pendingComment ? pendingComment.slice(0, 120) : `Imported cron ${entries.length + 1}`,
      schedule: parsed.schedule,
      command: parsed.command,
      source: { format: 'crontab', line: i + 1 },
    });
    pendingComment = '';
  }
  return { entries, warnings, errors: [] };
}

/**
 * Parse `on: schedule:` cron entries from a GitHub Actions workflow.
 * Deliberately a line scanner, not a YAML parser: it accepts the standard
 * shapes (`schedule:` mapping with `- cron:` items, quoted or plain) and says
 * so in warnings for anything it does not recognize.
 */
export function parseGithubActionsWorkflow(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const nameMatch = raw.match(/^name:\s*["']?(.+?)["']?\s*$/m);
  const workflowName = nameMatch ? nameMatch[1].trim() : 'GitHub Actions workflow';
  const entries = [];
  const warnings = [];
  let inSchedule = false;
  let scheduleIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const indent = line.match(/^\s*/)[0].length;
    const scheduleKey = line.match(/^\s*schedule:\s*(.*)$/);
    if (scheduleKey && !/^\s*-\s/.test(line)) {
      inSchedule = true;
      scheduleIndent = indent;
      // Inline form: schedule: [{cron: '0 2 * * *'}]
      const inline = scheduleKey[1].match(/cron:\s*['"]?([^'"}]+)['"]?/);
      if (inline) {
        entries.push({ title: `${workflowName} (schedule ${entries.length + 1})`, schedule: inline[1].trim(), source: { format: 'github-actions', line: i + 1, workflow: workflowName } });
      }
      continue;
    }
    if (inSchedule) {
      if (indent <= scheduleIndent && !/^\s*-\s/.test(line) && !/^\s*cron:/.test(line)) {
        inSchedule = false;
        continue;
      }
      const cronMatch = line.match(/^\s*-?\s*cron:\s*['"]?([^'"]+)['"]?\s*$/);
      if (cronMatch) {
        entries.push({ title: `${workflowName} (schedule ${entries.length + 1})`, schedule: cronMatch[1].trim(), source: { format: 'github-actions', line: i + 1, workflow: workflowName } });
      }
    }
  }
  if (entries.length === 0) {
    warnings.push({ warning: 'no `on: schedule:` cron entries found in the workflow' });
  }
  return { entries, warnings, errors: [] };
}

/**
 * Parse a Kubernetes CronJob manifest (subset): metadata.name, spec.schedule,
 * and the first container's command/args.
 */
export function parseKubernetesCronJob(text) {
  const raw = String(text || '');
  const entries = [];
  const warnings = [];
  const nameMatch = raw.match(/^\s{2,}name:\s*["']?([\w.-]+)["']?\s*$/m);
  const title = nameMatch ? nameMatch[1] : 'Imported CronJob';
  const scheduleMatch = raw.match(/^\s*schedule:\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/m);
  if (!scheduleMatch) {
    return { entries: [], warnings: [{ warning: 'no spec.schedule found in the manifest' }], errors: [] };
  }
  const listAfter = (key) => {
    const re = new RegExp(`^\\s*${key}:\\s*$`, 'm');
    const start = raw.search(re);
    if (start === -1) return [];
    const after = raw.slice(start).split(/\r?\n/).slice(1);
    const items = [];
    for (const line of after) {
      const item = line.match(/^\s*-\s*["']?(.+?)["']?\s*$/);
      if (!item) break;
      items.push(item[1]);
    }
    return items;
  };
  const commandParts = [...listAfter('command'), ...listAfter('args')];
  const command = commandParts.join(' ').trim();
  entries.push({
    title,
    schedule: (scheduleMatch[1] || scheduleMatch[2] || scheduleMatch[3] || '').trim(),
    ...(command ? { command } : {}),
    source: { format: 'kubernetes-cronjob', kind: 'CronJob' },
  });
  if (!command) warnings.push({ warning: `CronJob "${title}" has no command/args in the manifest; the draft needs a prompt` });
  return { entries, warnings, errors: [] };
}

/** Parse any supported format into a draft plan. */
export function parseScheduleImport(format, content) {
  const kind = String(format || '').trim().toLowerCase();
  if (!IMPORT_FORMATS.includes(kind)) {
    return { ok: false, format: kind, entries: [], warnings: [], errors: [`unknown format "${format}" (expected: ${IMPORT_FORMATS.join(', ')})`] };
  }
  if (!String(content || '').trim()) {
    return { ok: false, format: kind, entries: [], warnings: [], errors: ['content is empty'] };
  }
  const parsed = kind === 'crontab'
    ? parseCrontab(content)
    : (kind === 'github-actions' ? parseGithubActionsWorkflow(content) : parseKubernetesCronJob(content));
  return { ok: true, format: kind, ...parsed };
}

/** Draft task data for one imported entry (always paused). */
export function buildImportedTask(entry) {
  const hasCommand = Boolean(entry.command && String(entry.command).trim());
  const draft = {
    title: String(entry.title || 'Imported task').slice(0, 200),
    schedule: entry.schedule,
    type: hasCommand ? 'script' : 'llm',
    prompt: hasCommand
      ? entry.command
      : `Imported ${entry.source && entry.source.format === 'github-actions' ? 'GitHub Actions' : 'schedule'} draft "${entry.title}". Replace this prompt with the workflow's actual job (or switch the type) before enabling.`,
    status: 'paused',
    origin: `import:${(entry.source && entry.source.format) || 'schedule'}`,
  };
  if (entry.source && entry.source.line) draft.origin += `#${entry.source.line}`;
  return draft;
}

/**
 * Build an import plan against existing tasks. Dedupe key: schedule + title;
 * an entry already present is skipped instead of duplicated.
 */
export function buildScheduleImport({ format, content, existingTasks = [] } = {}) {
  const parsed = parseScheduleImport(format, content);
  if (!parsed.ok) return { ok: false, ...parsed, plan: { add: [], skipped: [] } };
  const existing = new Set(
    (existingTasks || [])
      .filter(Boolean)
      .map((task) => `${String(task.schedule || '').trim()}|${String(task.title || '').trim().toLowerCase()}`),
  );
  const add = [];
  const skipped = [];
  for (const entry of parsed.entries) {
    const key = `${String(entry.schedule || '').trim()}|${String(entry.title || '').trim().toLowerCase()}`;
    if (existing.has(key)) skipped.push(entry);
    else add.push(buildImportedTask(entry));
  }
  return { ok: true, format: parsed.format, entries: parsed.entries, warnings: parsed.warnings, errors: parsed.errors, plan: { add, skipped } };
}
