const { num, toMs } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));
const strip = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\*\*/g, '');

// amp usage display text -> { windows, note?, noteParams? } or { error }
function parseDisplayText(text) {
  const raw = strip(text).trim();
  if (!raw) return { error: 'amp_format' };
  const windows = [];
  const seen = new Set();
  const push = (w) => {
    if (!w || seen.has(w.key)) return;
    seen.add(w.key);
    windows.push(w);
  };

  const freeDollar = raw.match(/Amp Free:\s*\$([\d.]+)\s*\/\s*\$([\d.]+)\s*remaining/i);
  if (freeDollar) {
    const remaining = num(freeDollar[1]);
    const limit = num(freeDollar[2]);
    if (remaining !== null && limit !== null && limit > 0) {
      push({ key: 'daily', percent: clamp(((limit - remaining) / limit) * 100), resetsAt: null });
    }
  }
  if (!seen.has('daily')) {
    const freePct = raw.match(/Amp Free:\s*([\d.]+)%\s*remaining today/i);
    const remaining = freePct ? num(freePct[1]) : null;
    if (remaining !== null) push({ key: 'daily', percent: clamp(100 - remaining), resetsAt: null });
  }

  let plan = null;
  const tier = raw.match(/Amp\s+([^\n:]+?)\s+Tier:\s+agent usage\s*\$([\d.]+)\s+of\s+\$([\d.]+)\s+remaining/i);
  if (tier) {
    plan = tier[1].trim();
    const remaining = num(tier[2]);
    const limit = num(tier[3]);
    if (remaining !== null && limit !== null && limit > 0) {
      const period = raw.match(/period\s+\d{4}-\d{2}-\d{2}\s+to\s+(\d{4}-\d{2}-\d{2})/i);
      push({
        key: 'monthly',
        percent: clamp(((limit - remaining) / limit) * 100),
        resetsAt: period ? toMs(period[1] + 'T00:00:00Z') : null,
      });
    }
  }

  const credits = raw.match(/Individual credits:\s*\$([\d.]+)\s+remaining/i);
  const creditsVal = credits ? num(credits[1]) : null;
  const noteParams = creditsVal !== null ? { amount: creditsVal.toFixed(2) } : null;

  if (!windows.length && !noteParams) return { error: 'amp_noquota' };
  const out = { windows };
  if (plan) out.plan = plan;
  if (noteParams) {
    out.note = 'credits_left';
    out.noteParams = noteParams;
  }
  return out;
}

// POST /api/internal?userDisplayBalanceInfo -> { windows, ... } or { error }
function parseResponse(body) {
  if (!body || typeof body !== 'object') return { error: 'amp_format' };
  if (body.ok === false) {
    const code = body.error && body.error.code;
    return { error: code === 'auth-required' ? 'amp_badkey' : 'amp_format' };
  }
  const text = (body.result && body.result.displayText) || body.displayText;
  if (typeof text !== 'string' || !text.trim()) return { error: 'amp_format' };
  return parseDisplayText(text);
}

async function run(cfg = {}) {
  const key = cfg.ampApiKey;
  if (!key) return { action: 'key', error: 'amp_nokey' };
  const r = await netFetch('https://ampcode.com/api/internal?userDisplayBalanceInfo', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ method: 'userDisplayBalanceInfo', params: {} }),
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'amp_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'Amp', status: r.status } };
  let body = null;
  try {
    body = await r.json();
  } catch (_) {}
  return parseResponse(body);
}

module.exports = {
  id: 'amp',
  name: 'Amp',
  loginUrl: null,
  settings: [{ key: 'ampApiKey', type: 'secret' }],
  run,
  parseDisplayText,
  parseResponse,
};
