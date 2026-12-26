/**
 * HTTP helpers shared by the dsh-cron REST routes.
 * The plugin is served from the local DSH web UI, so mutating endpoints
 * accept only same-origin browser requests (Issue #86) and bounded bodies.
 */
import { timingSafeEqual } from 'node:crypto';
import { logger } from './logger.js';

export const MAX_BODY_BYTES = 1024 * 1024;
export const SCRIPT_CONFIRM_HEADER = 'x-dsh-cron-confirm';
export const REDACTED_SECRET = '[REDACTED]';

/**
 * Check if an IP address is a local loopback address.
 */
export function isLoopbackAddress(addr) {
  if (!addr || typeof addr !== 'string') return false;
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr === 'localhost'
  );
}

/**
 * Extract bearer authorization or custom token from request headers.
 */
export function extractBearerToken(req) {
  const auth = req?.headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const custom = req?.headers?.['x-dsh-cron-token'];
  if (typeof custom === 'string') {
    return custom.trim();
  }
  return '';
}

/**
 * Parse a JSON request body with a hard byte size cap.
 * Chunks are accumulated as Buffers so multi-byte UTF-8 characters split
 * across chunk boundaries decode correctly (#106, #97 follow-up).
 * Rejects with err.statusCode = 413 when the body exceeds the limit.
 */
export function parseJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > limit) {
        fail(Object.assign(new Error('Request body exceeds the allowed size'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', fail);
  });
}

/**
 * Safe helper to get the DSH connection service from context or request (#357).
 * Defensively degrades when context is a Cordis proxy throwing without inject (#366, GH #13).
 *
 * Cordis's property proxy throws for a service the plugin does not declare in
 * `inject`, so probe the unchecked accessor (`ctx.get`) first: it returns the
 * live instance or undefined and never throws. Relying on the proxy alone made
 * the request guard fail closed — `connection` stayed null and every
 * non-loopback socket was rejected with 403 before token or origin checks
 * could apply (issue #480).
 */
export function getConnection(ctx) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') {
      const connection = ctx.get('connection');
      if (connection) return connection;
    }
  } catch (getErr) {
    // Older Cordis without an unchecked accessor: fall through to the proxy.
    logger.debug?.('[dsh-cron] ctx.get(connection) unavailable:', getErr);
  }
  try {
    return Reflect.get(ctx, 'connection') || ctx.connection || null;
  } catch (_err) {
    // Degrade gracefully if context is a Cordis proxy throwing without inject (GH #13)
    return null;
  }
}

export function getDshConnection(req, options = {}) {
  if (options.connection) return options.connection;
  if (options.ctx) {
    const conn = getConnection(options.ctx);
    if (conn) return conn;
  }
  if (req) {
    if (req.connectionService) return req.connectionService;
    if (req.ctx) {
      const conn = getConnection(req.ctx);
      if (conn) return conn;
    }
  }
  return null;
}

/**
 * Determine if an incoming request should be rejected, and with which HTTP status (401 or 403).
 * Returns undefined if the request is admitted, or 401 / 403 if rejected (#357).
 *
 * Rules:
 * 1. If DSH connection service is available, consult its admission first.
 *    - Connection service rejection 403 (untrusted Host / Origin / CSRF) is strictly rejected.
 *    - Connection service admission (undefined rejection) admits the request (browser session / Peer).
 * 2. Token authentication: valid Bearer token matching options.apiToken, DSH_AUTH_TOKEN or DSH_TOKEN.
 * 3. Local loopback caller: 127.0.0.1 or ::1 when connection service is not bound (standalone/CLI/test).
 * 4. FAIL-CLOSED: if connection service is bound, request must have DSH admission or valid API token.
 *    If connection service is not bound, request must have valid API token or verified loopback IP.
 *    Requests with missing socket / missing remoteAddress and no token are rejected (401).
 * 5. Origin and Sec-Fetch-Site: cannot be null, Origin host must match Host, Sec-Fetch-Site must be same-origin or none.
 */

/**
 * Check if request contains non-loopback forwarding headers (e.g. proxied from LAN/Tailscale) (#371, GH #20).
 */
export function hasNonLoopbackForwarding(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  if (xff && typeof xff === 'string') {
    const ips = xff.split(',').map((s) => s.trim());
    if (ips.some((ip) => ip && !isLoopbackAddress(ip))) return true;
  }
  const xRealIp = req?.headers?.['x-real-ip'];
  if (xRealIp && typeof xRealIp === 'string' && !isLoopbackAddress(xRealIp.trim())) {
    return true;
  }
  return false;
}

/**
 * Check whether an incoming HTTP request carries a DeepSeek Harness session cookie (#295, GH #20).
 * DSH core sets 'dsh-auth-<hash>=v1...' as a SameSite=Strict HttpOnly cookie.
 */
export function hasDshAuthCookie(req) {
  if (!req || !req.headers) return false;
  const cookie = String(req.headers.cookie || '');
  return cookie.includes('dsh-auth-');
}

/**
 * Check whether an incoming HTTP request originates from an authentic local Desktop shell (GH #20).
 * Verified against local loopback socket, absence of external proxy forwarding, and
 * authentic Desktop shell signatures (UA @deepseek-ai/dsh-desktop/ or dsh-desktop,
 * dsh-auth- cookie, host 'app', or internal auth headers).
 */
export function isDesktopShellRequest(req, options = {}) {
  if (!req || !req.headers) return false;
  if (hasNonLoopbackForwarding(req)) return false;

  const remote = req.socket?.remoteAddress || req.connection?.remoteAddress || '';
  if (!isLoopbackAddress(remote)) return false;

  if (options.connectionAdmitted === true) return true;

  const conn = options.conn || getDshConnection(req, options);
  if (!conn) return false;
  const decision = evaluateConnectionAdmission(conn, req, options);
  return decision.available && decision.rejection === undefined;
}

function evaluateConnectionAdmission(conn, req, options = {}) {
  if (!conn) return { available: false, rejection: undefined };
  if (typeof conn.requestRejection === 'function') {
    try {
      return { available: true, rejection: conn.requestRejection(req) };
    } catch (_err) {
      return { available: true, rejection: 403 };
    }
  }
  if (typeof conn.admit === 'function') {
    try {
      const admission = conn.admit(req);
      if (admission && typeof admission === 'object' && 'rejection' in admission) {
        return { available: true, rejection: admission.rejection };
      }
      return { available: true, rejection: admission ? undefined : 403 };
    } catch (_err) {
      // DSH 0.3 Cordis rejects `connection.authentication` access through a
      // host-service proxy unless the caller declares that nested dependency.
      // Mirror HostConnection.admit using unchecked services so older DSH
      // versions without connection.authentication are not forced to inject it.
      return evaluateFallbackAdmission(conn, req, options);
    }
  }
  return { available: false, rejection: undefined };
}

function evaluateFallbackAdmission(conn, req, options = {}) {
  try {
    if (typeof conn.isTrustedRequest !== 'function' || !conn.isTrustedRequest(req)) {
      return { available: true, rejection: 403 };
    }
    const auth = options.ctx && typeof options.ctx.get === 'function'
      ? options.ctx.get('connection.authentication')
      : null;
    if (!auth || typeof auth.authenticate !== 'function') {
      return { available: true, rejection: 403 };
    }
    const admission = auth.authenticate(req);
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      return { available: true, rejection: admission.rejection };
    }
    return { available: true, rejection: admission ? undefined : 403 };
  } catch (_err) {
    return { available: true, rejection: 403 };
  }
}

export function getRequestRejection(req, options = {}) {
  if (!req) return 403;

  const headers = req.headers || {};
  const origin = headers.origin;
  const referer = headers.referer;
  const host = headers.host || '';

  // 1. Check token authentication first: Bearer auth or custom header (#54, #86, #371).
  // Constant-time compare (audit 2026-11-29): the same token gates every
  // panel route, so the plain string comparison leaked timing.
  const token = extractBearerToken(req);
  const expectedToken = options.apiToken || process.env.DSH_AUTH_TOKEN || process.env.DSH_TOKEN;
  let isTokenAuthenticated = false;
  if (expectedToken && token) {
    try {
      const a = Buffer.from(String(expectedToken), 'utf8');
      const b = Buffer.from(String(token), 'utf8');
      isTokenAuthenticated = a.length === b.length && timingSafeEqual(a, b);
    } catch (_err) {
      isTokenAuthenticated = false;
    }
  }

  // 2. Check DSH connection service if available (#357, #517)
  const conn = getDshConnection(req, options);
  const connDecision = evaluateConnectionAdmission(conn, req, options);
  const connRejection = connDecision.available ? connDecision.rejection : undefined;
  if (connRejection === 403) {
    return 403;
  }

  // Valid Bearer / API token admits caller immediately without browser origin checks (#54, #371)
  if (isTokenAuthenticated) {
    return undefined;
  }

  // 3. Validate Origin header if present: cannot be null, host must match Host (CSRF guard)
  if (origin !== undefined) {
    if (origin === 'null') {
      if (!isDesktopShellRequest(req, { conn, connectionAdmitted: connDecision.available && connRejection === undefined })) return 403;
    } else if (!origin) {
      return 403;
    } else {
      try {
        const parsed = new URL(origin);
        if (parsed.protocol === 'dsh-app:') {
          const appHost = parsed.host.toLowerCase();
          if (appHost && appHost !== 'app' && appHost !== 'localhost') return 403;
          if (hasNonLoopbackForwarding(req)) return 403;
        } else {
          if (!parsed.host || !host || parsed.host.toLowerCase() !== host.toLowerCase()) return 403;
        }
      } catch {
        return 403;
      }
    }
  }

  // 4. Validate Sec-Fetch-Site header if present
  const site = headers['sec-fetch-site'];
  if (site !== undefined) {
    if (site !== 'same-origin' && site !== 'none') {
      return 403;
    }
  }

  // 5. Check socket loopback address & remote connection (#357)
  const remote = req.socket?.remoteAddress || req.connection?.remoteAddress;
  const hasRemote = Boolean(remote && typeof remote === 'string');
  const isLoopback = Boolean(hasRemote && isLoopbackAddress(remote));

  // FAIL-CLOSED AUTHENTICATION CHECK (#357):
  if (conn) {
    if (connRejection !== undefined) {
      return connRejection;
    }
  } else {
    if (!hasRemote) {
      return 401;
    }
    if (!isLoopback) {
      return 403;
    }
  }

  // 6. Source authorization gate (Issue #371, #488):
  // A loopback socket alone is not trusted for write actions or private reads:
  // dsh-lanmode proxies LAN/Tailscale clients into the host over loopback.
  // Browsers attach Origin/Referer; non-browser calls without one are rejected fail-closed.
  // The gate covers every private /dsh-cron route (including the /action alias,
  // history, runs, chains, digest, analytics and settings), not only /tasks.
  const method = String(req.method || 'GET').toUpperCase();
  const isMutating = method !== '' && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  const pathOnly = String(req.url || '').split('?')[0];
  const isPublicPluginPath =
    pathOnly === '/dsh-cron/health' ||
    pathOnly === '/dsh-cron/locales.json' ||
    pathOnly === '/dsh-cron/client.css' ||
    pathOnly === '/dsh-cron/metrics';
  const isPrivatePluginRead = !isMutating && !isPublicPluginPath && (
    pathOnly === '/dsh-cron' ||
    pathOnly.startsWith('/dsh-cron/') ||
    pathOnly === '/tasks' ||
    pathOnly.startsWith('/tasks')
  );

  const hostStr = host.toLowerCase().split(':')[0];
  const isLoopbackHost = hostStr === '' || hostStr === 'localhost' || hostStr === '127.0.0.1' || hostStr === '::1' || hostStr === 'app';
  const requireSource = Boolean(options.requireSource || isMutating || (isPrivatePluginRead && !isLoopbackHost));

  if (requireSource) {
    if (!origin && !referer) {
      // GH #20: Allow authentic local Desktop shell requests lacking Origin/Referer
      if (isDesktopShellRequest(req, { conn, connectionAdmitted: connDecision.available && connRejection === undefined })) {
        return undefined; // Admitted Desktop shell
      }
      return 403;
    }
    if (!origin && referer) {
      try {
        const parsedRef = new URL(referer);
        if (parsedRef.protocol === 'dsh-app:') {
          const appHost = parsedRef.host.toLowerCase();
          if (appHost && appHost !== 'app' && appHost !== 'localhost') return 403;
          if (hasNonLoopbackForwarding(req)) return 403;
        } else {
          if (!parsedRef.host || !host || parsedRef.host.toLowerCase() !== host.toLowerCase()) {
            return 403;
          }
        }
      } catch {
        return 403;
      }
    }
  }

  return undefined; // Admitted
}

export function isTrustedRequest(req, options = {}) {
  return getRequestRejection(req, options) === undefined;
}

/**
 * Backward-compatible helper for checking cross-origin browser headers (Origin / Sec-Fetch-Site).
 */
export function isCrossOrigin(req, options) {
  if (!req) return true;
  const headers = req.headers || {};
  const origin = headers.origin;
  const host = headers.host || '';
  if (origin !== undefined) {
    if (origin === 'null' || !origin) return true;
    try {
      const parsed = new URL(origin);
      if (!parsed.host || !host || parsed.host !== host) return true;
    } catch {
      return true;
    }
  }

  const site = headers['sec-fetch-site'];
  if (site !== undefined) {
    if (site !== 'same-origin' && site !== 'none') {
      return true;
    }
  }
  return false;
}

/**
 * Extract only whitelisted task fields from a PATCH body so that
 * service-owned state (stats, timestamps) cannot be overwritten (Issue #90).
 */
export function pickPatchableFields(body, allowed) {
  const patch = {};
  if (!body || typeof body !== 'object') return patch;
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      patch[key] = body[key];
    }
  }
  return patch;
}

export function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

export function rejectCrossOrigin(req, res, options = {}) {
  if (isTrustedRequest(req, options)) {
    return false;
  }
  const rejection = getRequestRejection(req, options) || 403;
  const errorMsg = rejection === 401
    ? 'Unauthorized: authentication required'
    : 'Forbidden: untrusted or cross-origin request';
  sendJson(res, rejection, { ok: false, error: errorMsg });
  return true;
}

export async function readBody(req, res) {
  try {
    return { body: await parseJsonBody(req) };
  } catch (err) {
    sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    return { error: true };
  }
}

/**
 * Fetch an external endpoint with a hard deadline (#500). The delivery layer
 * already bounds channels; routes, heartbeat, Telegram helpers and LLM actions
 * must not hang indefinitely either.
 */
export function fetchWithTimeout(url, options = {}, timeoutMs = 15000, fetchFn = globalThis.fetch) {
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try { controller.abort(new Error(`Request timed out after ${ms} ms`)); } catch (abortErr) { logger.debug?.('[dsh-cron] abort after timeout failed:', abortErr); }
  }, ms);
  const externalSignal = options && options.signal;
  const onExternalAbort = () => {
    try { controller.abort(externalSignal && externalSignal.reason); } catch (abortErr) { logger.debug?.('[dsh-cron] external abort forwarding failed:', abortErr); }
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else if (typeof externalSignal.addEventListener === 'function') externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  return Promise.resolve()
    .then(() => fetchFn(url, { ...options, signal: controller.signal }))
    .finally(() => {
      clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    });
}

/**
 * Redact sensitive fields (env, httpHeaders, httpBody) from task records before returning in GET responses (Issue #86).
 */
export function redactTaskSecrets(task) {
  if (!task || typeof task !== 'object') return task;
  // Issue #310 / GH #5: sanitize to lossless JSON by omitting any undefined properties
  const clone = {};
  for (const [k, v] of Object.entries(task)) {
    if (v !== undefined) {
      clone[k] = v;
    }
  }

  if (clone.env && typeof clone.env === 'object') {
    const redactedEnv = {};
    for (const [k, v] of Object.entries(clone.env)) {
      redactedEnv[k] = v ? REDACTED_SECRET : v;
    }
    clone.env = redactedEnv;
  }

  if (clone.httpHeaders) {
    if (typeof clone.httpHeaders === 'object' && clone.httpHeaders !== null) {
      const redactedHeaders = {};
      for (const [k, v] of Object.entries(clone.httpHeaders)) {
        redactedHeaders[k] = v ? REDACTED_SECRET : v;
      }
      clone.httpHeaders = redactedHeaders;
    } else if (typeof clone.httpHeaders === 'string') {
      try {
        const parsed = JSON.parse(clone.httpHeaders);
        if (parsed && typeof parsed === 'object') {
          const redactedHeaders = {};
          for (const [k, v] of Object.entries(parsed)) {
            redactedHeaders[k] = v ? REDACTED_SECRET : v;
          }
          clone.httpHeaders = JSON.stringify(redactedHeaders);
        } else {
          clone.httpHeaders = REDACTED_SECRET;
        }
      } catch {
        clone.httpHeaders = REDACTED_SECRET;
      }
    }
  }

  if (clone.httpBody) {
    clone.httpBody = REDACTED_SECRET;
  }
  if (clone.webhookToken) {
    clone.webhookToken = REDACTED_SECRET;
  }
  if (clone.webhookSecret) {
    clone.webhookSecret = REDACTED_SECRET;
  }
  // The nested webhookTrigger object carries live credentials too
  // (api-task-webhook.js reads token/secret from it), so it must be masked
  // exactly like the flat fields (audit 2026-11-29).
  if (clone.webhookTrigger && typeof clone.webhookTrigger === 'object') {
    clone.webhookTrigger = {
      ...clone.webhookTrigger,
      ...(clone.webhookTrigger.token ? { token: REDACTED_SECRET } : {}),
      ...(clone.webhookTrigger.secret ? { secret: REDACTED_SECRET } : {}),
    };
  }

  return clone;
}

/**
 * Restore redacted secret fields from the existing record when updating a task (Issue #86).
 */
export function restoreTaskSecrets(incoming, current) {
  if (!incoming || typeof incoming !== 'object' || !current || typeof current !== 'object') {
    return incoming;
  }
  const restored = { ...incoming };

  // Restore env values
  if (restored.env && typeof restored.env === 'object' && current.env && typeof current.env === 'object') {
    const mergedEnv = { ...restored.env };
    for (const [k, v] of Object.entries(mergedEnv)) {
      if (v === REDACTED_SECRET && current.env[k] !== undefined) {
        mergedEnv[k] = current.env[k];
      }
    }
    restored.env = mergedEnv;
  }

  // Restore httpHeaders values
  if (restored.httpHeaders && current.httpHeaders) {
    if (typeof restored.httpHeaders === 'object' && typeof current.httpHeaders === 'object') {
      const mergedHeaders = { ...restored.httpHeaders };
      for (const [k, v] of Object.entries(mergedHeaders)) {
        if (v === REDACTED_SECRET && current.httpHeaders[k] !== undefined) {
          mergedHeaders[k] = current.httpHeaders[k];
        }
      }
      restored.httpHeaders = mergedHeaders;
    } else if (typeof restored.httpHeaders === 'string') {
      try {
        const parsedRestored = JSON.parse(restored.httpHeaders);
        const parsedCurrent = typeof current.httpHeaders === 'object'
          ? current.httpHeaders
          : JSON.parse(current.httpHeaders);
        if (parsedRestored && typeof parsedRestored === 'object' && parsedCurrent && typeof parsedCurrent === 'object') {
          for (const [k, v] of Object.entries(parsedRestored)) {
            if (v === REDACTED_SECRET && parsedCurrent[k] !== undefined) {
              parsedRestored[k] = parsedCurrent[k];
            }
          }
          restored.httpHeaders = JSON.stringify(parsedRestored);
        }
      } catch {
        if (restored.httpHeaders === REDACTED_SECRET) {
          restored.httpHeaders = current.httpHeaders;
        }
      }
    }
  }

  // Restore httpBody value
  if (restored.httpBody === REDACTED_SECRET && current.httpBody !== undefined) {
    restored.httpBody = current.httpBody;
  }

  if (restored.webhookToken === REDACTED_SECRET && current.webhookToken !== undefined) {
    restored.webhookToken = current.webhookToken;
  }
  if (restored.webhookSecret === REDACTED_SECRET && current.webhookSecret !== undefined) {
    restored.webhookSecret = current.webhookSecret;
  }
  // Mirror of the nested webhookTrigger redaction above: a UI round-trip
  // carrying the masked values back must not overwrite the stored secrets
  // (audit 2026-11-29).
  if (restored.webhookTrigger && typeof restored.webhookTrigger === 'object' && current.webhookTrigger && typeof current.webhookTrigger === 'object') {
    restored.webhookTrigger = {
      ...restored.webhookTrigger,
      ...(restored.webhookTrigger.token === REDACTED_SECRET && current.webhookTrigger.token !== undefined ? { token: current.webhookTrigger.token } : {}),
      ...(restored.webhookTrigger.secret === REDACTED_SECRET && current.webhookTrigger.secret !== undefined ? { secret: current.webhookTrigger.secret } : {}),
    };
  }
  return restored;
}
