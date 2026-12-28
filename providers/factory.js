const { num, toMs } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

const STANDARD = [
  ['fiveHour', 'five_hour'],
  ['weekly', 'weekly'],
  ['monthly', 'monthly'],
];
const CORE = [
  ['fiveHour', 'factory_core_5h'],
  ['weekly', 'factory_core_weekly'],
  ['monthly', 'factory_core_monthly'],
];

function bucketWindow(b, key, now) {
  if (!b || typeof b !== 'object' || b.unlimited) return null;
  const pct = num(b.usedPercent ?? b.used_percent);
  if (pct === null) return null;
  const end = toMs(b.windowEnd ?? b.window_end);
  const activeEnd = end !== null && end > now ? end : null;
  return {
    key,
    percent: activeEnd ? clamp(pct) : 0,
    resetsAt: activeEnd,
  };
}

// GET /api/billing/limits -> { windows, note?, noteParams? } or { error }
function parseLimits(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return { error: 'factory_format' };
  const limits = body.limits;
  if (!limits || typeof limits !== 'object') {
    if (body.hasActiveSubscription === false) return { error: 'factory_nosub' };
    return { error: 'factory_noquota' };
  }

  const windows = [];
  const standard = limits.standard || {};
  for (const [field, key] of STANDARD) {
    const w = bucketWindow(standard[field], key, now);
    if (w) windows.push(w);
  }
  const core = limits.core || {};
  for (const [field, key] of CORE) {
    const w = bucketWindow(core[field], key, now);
    if (w && w.percent > 0) windows.push(w);
  }

  if (!windows.length) {
    return { error: body.hasActiveSubscription === false ? 'factory_nosub' : 'factory_noquota' };
  }

  const extra = num(body.extraUsageBalanceCents);
  const out = { windows };
  if (extra !== null && extra > 0) {
    out.note = 'credits_left';
    out.noteParams = { amount: (extra / 100).toFixed(2) };
  }
  return out;
}

async function run(cfg = {}) {
  const key = cfg.factoryApiKey;
  if (!key) return { action: 'key', error: 'factory_nokey' };
  const r = await netFetch('https://api.factory.ai/api/billing/limits', {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'factory_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'Factory', status: r.status } };
  let body = null;
  try {
    body = await r.json();
  } catch (_) {}
  return parseLimits(body);
}

module.exports = {
  id: 'factory',
  name: 'Factory Droid',
  loginUrl: null,
  settings: [{ key: 'factoryApiKey', type: 'secret' }],
  run,
  parseLimits,
};
