import { noteSuppressed } from './best-effort.js';

export async function getModelsHandler(ctx, req, res, sendJson) {
  if ((req.method || 'GET') !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  let current = null;
  try {
    const adm = (ctx && typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : null) || (ctx && ctx.agentDefaultModel);
    current = adm?.currentSelection?.() ?? null;
  } catch {
    current = null;
  }
  let providers = [];
  try {
    const llm = (ctx && typeof ctx.get === 'function' ? ctx.get('llm') : null) || (ctx && ctx.llm);
    if (llm && typeof llm.listProviders === 'function') {
      providers = (llm.listProviders() ?? []).map((p) => ({ id: p.id, name: p.name ?? p.id }));
    }
  } catch {
    providers = [];
  }

  const url = new URL(req.url, 'http://127.0.0.1');
  const wanted = url.searchParams.get('provider') || '';
  if (wanted === '') {
    sendJson(res, 200, { ok: true, current, providers, models: [] });
    return;
  }

  try {
    let rows = [];
    const llm = (ctx && typeof ctx.get === 'function' ? ctx.get('llm') : null) || (ctx && ctx.llm);
    if (llm && typeof llm.listModels === 'function') {
      rows = await llm.listModels(wanted);
    }
    const models = await Promise.all((rows ?? []).map(async (m) => {
      const entry = { id: m.id, name: m.name ?? m.id };
      if (m.description !== undefined) entry.description = m.description;
      if (m.pricing !== undefined) entry.pricing = m.pricing;
      if (llm && typeof llm.resolveModelInfo === 'function') {
        try {
          const info = await llm.resolveModelInfo(wanted, m.id);
          if (info && info.reasoning) entry.reasoning = info.reasoning;
          if (info && info.pricing !== undefined && entry.pricing === undefined) entry.pricing = info.pricing;
        } catch (err) {
          noteSuppressed('models.resolveModelInfo', err);
        }
      }
      return entry;
    }));
    sendJson(res, 200, {
      ok: true,
      current,
      providers,
      models,
    });
  } catch {
    sendJson(res, 200, { ok: true, current, providers, models: [] });
  }
}
