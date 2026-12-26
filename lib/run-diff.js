/**
 * Run-to-run output diff and semantic change helpers (issue #534).
 *
 * Pure functions: safe to use from the scheduler, HTTP routes and tests.
 * Text sizes and line counts are bounded before any quadratic work so a
 * runaway report can never turn a diff request into an OOM/ReDoS vector.
 */
import { parseJsonAnswer } from './llm-ask.js';

export const RUN_DIFF_MAX_TEXT_BYTES = 64 * 1024;
export const RUN_DIFF_MAX_LINES = 3000;
export const RUN_DIFF_MAX_LINE_CHARS = 1000;
const LCS_MAX_CELLS = 2_000_000;
export const SEMANTIC_DIFF_THRESHOLDS = ['any', 'material'];

/** Normalise the per-task `semanticDiff` configuration (null = disabled). */
export function normalizeSemanticDiffConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!value.enabled) return null;
  const threshold = SEMANTIC_DIFF_THRESHOLDS.includes(value.threshold) ? value.threshold : 'material';
  return {
    enabled: true,
    model: typeof value.model === 'string' ? value.model.trim().slice(0, 200) : '',
    threshold,
    ignoreTimestamps: value.ignoreTimestamps !== false,
  };
}

/** Normalise text for the cheap equality check before any LLM call. */
export function normalizeComparableText(text, options = {}) {
  let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  out = out.split('\n').map((line) => line.replace(/[ \t]+$/g, '')).join('\n').trim();
  if (options.ignoreTimestamps !== false) {
    out = out
      .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '[TIMESTAMP]')
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, '[DATE]')
      .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '[DATE]')
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '[TIME]');
  }
  return out;
}

function byteSliceText(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return { text: text.slice(0, low) + '\n...[truncated]', truncated: true };
}

function normalizeDiffLines(text) {
  let truncated = false;
  const bounded = byteSliceText(String(text == null ? '' : text).replace(/\r\n?/g, '\n'), RUN_DIFF_MAX_TEXT_BYTES);
  let lines = bounded.text.split('\n');
  truncated = bounded.truncated;
  if (lines.length > RUN_DIFF_MAX_LINES) {
    lines = lines.slice(0, RUN_DIFF_MAX_LINES);
    truncated = true;
  }
  lines = lines.map((line) => {
    if (line.length <= RUN_DIFF_MAX_LINE_CHARS) return line;
    truncated = true;
    return line.slice(0, RUN_DIFF_MAX_LINE_CHARS) + '…';
  });
  return { lines, truncated };
}

function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > LCS_MAX_CELLS) {
    const ops = [];
    for (const line of a) ops.push({ type: 'removed', text: line });
    for (const line of b) ops.push({ type: 'added', text: line });
    return ops;
  }
  const cols = m + 1;
  const dir = new Uint8Array((n + 1) * cols); // 1 = up (removed), 2 = left (added), 3 = diagonal (equal)
  const prev = new Uint32Array(cols);
  const curr = new Uint32Array(cols);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (a[i - 1] === b[j - 1]) {
        curr[j] = prev[j - 1] + 1;
        dir[i * cols + j] = 3;
      } else if (prev[j] >= curr[j - 1]) {
        curr[j] = prev[j];
        dir[i * cols + j] = 1;
      } else {
        curr[j] = curr[j - 1];
        dir[i * cols + j] = 2;
      }
    }
    prev.set(curr);
    curr.fill(0);
  }
  const reversed = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && dir[i * cols + j] === 3) {
      reversed.push({ type: 'equal', text: a[i - 1] });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dir[i * cols + j] === 2)) {
      reversed.push({ type: 'added', text: b[j - 1] });
      j -= 1;
    } else {
      reversed.push({ type: 'removed', text: a[i - 1] });
      i -= 1;
    }
  }
  reversed.reverse();
  return reversed;
}

export function diffLines(oldText, newText) {
  const oldBounded = normalizeDiffLines(oldText);
  const newBounded = normalizeDiffLines(newText);
  const a = oldBounded.lines;
  const b = newBounded.lines;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const middle = lcsOps(a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix));
  const raw = [
    ...a.slice(0, prefix).map((text) => ({ type: 'equal', text })),
    ...middle,
    ...a.slice(a.length - suffix).map((text) => ({ type: 'equal', text })),
  ];
  const lines = [];
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  let oldNo = 1;
  let newNo = 1;
  for (const op of raw) {
    const entry = { type: op.type, text: op.text, oldLine: null, newLine: null };
    if (op.type === 'equal') {
      entry.oldLine = oldNo++;
      entry.newLine = newNo++;
      unchanged += 1;
    } else if (op.type === 'removed') {
      entry.oldLine = oldNo++;
      removed += 1;
    } else {
      entry.newLine = newNo++;
      added += 1;
    }
    lines.push(entry);
  }
  return {
    lines,
    added,
    removed,
    unchanged,
    truncated: oldBounded.truncated || newBounded.truncated,
    unified: lines.map((l) => (l.type === 'equal' ? ' ' : (l.type === 'added' ? '+' : '-')) + l.text).join('\n'),
  };
}

export function buildSideBySide(lines) {
  const rows = [];
  let pendingRemoved = [];
  const flush = (addedLine) => {
    if (pendingRemoved.length === 0) {
      if (addedLine) {
        rows.push({ left: null, right: { line: addedLine.newLine, text: addedLine.text } });
      }
      return;
    }
    const max = Math.max(pendingRemoved.length, addedLine ? 1 : 0);
    for (let i = 0; i < max; i++) {
      const left = pendingRemoved[i] ? { line: pendingRemoved[i].oldLine, text: pendingRemoved[i].text } : null;
      const right = i === 0 && addedLine ? { line: addedLine.newLine, text: addedLine.text } : null;
      rows.push({ left, right });
    }
    pendingRemoved = [];
  };
  for (const line of lines) {
    if (line.type === 'removed') {
      pendingRemoved.push(line);
    } else if (line.type === 'added') {
      flush(line);
    } else {
      flush(null);
      rows.push({ left: { line: line.oldLine, text: line.text }, right: { line: line.newLine, text: line.text } });
    }
  }
  flush(null);
  return rows;
}

function deltaMetric(fromValue, toValue) {
  const from = Number(fromValue) || 0;
  const to = Number(toValue) || 0;
  return { from, to, delta: Number((to - from).toFixed(6)) };
}

export function buildRunDiff(fromRun, toRun) {
  const from = fromRun && typeof fromRun === 'object' ? fromRun : {};
  const to = toRun && typeof toRun === 'object' ? toRun : {};
  const fromUsage = from.usage && typeof from.usage === 'object' ? from.usage : {};
  const toUsage = to.usage && typeof to.usage === 'object' ? to.usage : {};
  const diff = diffLines(from.output || '', to.output || '');
  const result = {
    fromRunId: from.id || null,
    toRunId: to.id || null,
    metrics: {
      durationMs: deltaMetric(from.durationMs, to.durationMs),
      tokensIn: deltaMetric(fromUsage.inputTokens, toUsage.inputTokens),
      tokensOut: deltaMetric(fromUsage.outputTokens, toUsage.outputTokens),
      costUsd: deltaMetric(from.costUsd, to.costUsd),
      status: { from: from.status || '', to: to.status || '', changed: (from.status || '') !== (to.status || '') },
    },
    diff: {
      lines: diff.lines,
      unified: diff.unified,
      added: diff.added,
      removed: diff.removed,
      unchanged: diff.unchanged,
      truncated: diff.truncated,
    },
  };
  return result;
}

export function buildRunPairDiff(fromRun, toRun, options = {}) {
  const base = buildRunDiff(fromRun, toRun);
  if (options.format === 'side-by-side') {
    base.diff.sideBySide = buildSideBySide(base.diff.lines);
  }
  return base;
}

/** Read the { changed, summary } verdict from a semantic-diff model answer. */
export function readSemanticVerdict(text) {
  const parsed = parseJsonAnswer(text);
  if (!parsed || typeof parsed.changed !== 'boolean') {
    return { ok: false, error: 'the model did not answer with a semantic change verdict' };
  }
  return { ok: true, changed: parsed.changed, summary: String(parsed.summary || '').trim().slice(0, 500) };
}

export function buildSemanticDiffPrompt(task, previousOutput, currentOutput, config = {}) {
  const threshold = config.threshold === 'any' ? 'any' : 'material';
  const instruction = threshold === 'any'
    ? 'Any meaningful difference in meaning counts as changed; pure wording or formatting differences do not.'
    : 'Only material changes in facts, numbers, statuses, risks or recommendations count as changed; minor rewording, ordering or formatting is unchanged.';
  const prev = String(previousOutput || '').slice(0, 4000);
  const curr = String(currentOutput || '').slice(0, 4000);
  return [
    `Task: ${task.title || 'scheduled task'} (type: ${task.type || 'script'})`,
    `Threshold: ${threshold}. ${instruction}`,
    config.ignoreTimestamps !== false ? 'Dates and timestamps were normalised before comparison.' : '',
    '',
    'Answer with a single JSON object and nothing else:',
    '{"changed": true|false, "summary": "one short sentence describing what changed"}',
    '',
    'Previous report:',
    '```',
    prev || '(empty)',
    '```',
    '',
    'Current report:',
    '```',
    curr || '(empty)',
    '```',
  ].filter((line) => line === '' || line.trim() !== '').join('\n').replace(/\n{3,}/g, '\n\n');
}
