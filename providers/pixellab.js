const { num } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));
const qty = (v) => (Number.isInteger(v) ? String(v) : String(+v.toFixed(2)));

// GET /v2/balance -> { windows, plan?, note?, noteParams? } or { error }
function parseBalance(body) {
  if (!body || typeof body !== 'object') return { error: 'pixellab_format' };

  const windows = [];
  const sub = body.subscription && typeof body.subscription === 'object' ? body.subscription : null;
  if (sub && String(sub.status || 'active').toLowerCase() === 'active') {
    const remaining = num(sub.generations ?? sub.remaining ?? sub.remainingGenerations);
    const total = num(sub.total ?? sub.allowance ?? sub.limit);
    if (remaining !== null && total !== null && total > 0) {
      const used = Math.max(0, total - remaining);
      windows.push({
        key: 'pixellab_generations',
        percent: clamp((used / total) * 100),
        resetsAt: null,
        detail: `${qty(remaining)} / ${qty(total)}`,
      });
    }
  }

  const creditsObj = body.credits;
  const credits =
    creditsObj && typeof creditsObj === 'object'
      ? num(creditsObj.usd ?? creditsObj.remaining ?? creditsObj.balance)
      : num(creditsObj);
  const noteParams = credits !== null && credits > 0 ? { amount: credits.toFixed(2) } : null;

  if (!windows.length && !noteParams) return { error: 'pixellab_noquota' };
  const out = { windows };
  const plan = sub && typeof sub.plan === 'string' && sub.plan.trim() ? sub.plan.trim() : null;
  if (plan) out.plan = plan;
  if (noteParams) {
    out.note = 'credits_left';
    out.noteParams = noteParams;
  }
  return out;
}

async function run(cfg = {}) {
  const key = cfg.pixellabApiKey;
  if (!key) return { action: 'key', error: 'pixellab_nokey' };
  const r = await netFetch('https://api.pixellab.ai/v2/balance', {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'pixellab_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'PixelLab', status: r.status } };
  let body = null;
  try {
    body = await r.json();
  } catch (_) {}
  return parseBalance(body);
}

module.exports = {
  id: 'pixellab',
  name: 'PixelLab',
  loginUrl: null,
  settings: [{ key: 'pixellabApiKey', type: 'secret' }],
  run,
  parseBalance,
};
