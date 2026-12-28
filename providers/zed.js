const { num, parseJson, isCloudflare, money } = require('./util');
const { netFetch, partitionFor } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

function limitValue(limit) {
  if (typeof limit === 'number' && isFinite(limit)) return limit;
  if (limit && typeof limit === 'object') return num(limit.limited ?? limit.limit ?? limit.value);
  return num(limit);
}

// GET /frontend/billing/usage -> { windows, plan } or { error }
function parseUsage(body) {
  if (!body || typeof body !== 'object') return { error: 'zed_format' };
  const usage = body.current_usage;
  if (!usage || typeof usage !== 'object') return { error: 'zed_format' };

  const windows = [];
  const spend = usage.token_spend;
  if (spend && typeof spend === 'object') {
    const used = num(spend.spend_in_cents);
    const limit = num(spend.limit_in_cents);
    if (used !== null && limit !== null && limit > 0) {
      windows.push({
        key: 'zed_tokens',
        percent: clamp((used / limit) * 100),
        resetsAt: null,
        detail: `${money('USD', used / 100)} / ${money('USD', limit / 100)}`,
      });
    }
  }

  const pred = usage.edit_predictions;
  if (pred && typeof pred === 'object') {
    const used = num(pred.used);
    const limit = limitValue(pred.limit);
    if (used !== null && limit !== null && limit > 0) {
      windows.push({
        key: 'zed_predictions',
        percent: clamp((used / limit) * 100),
        resetsAt: null,
        detail: `${Math.round(used)} / ${Math.round(limit)}`,
      });
    }
  }

  if (!windows.length) return { error: 'zed_noquota' };
  const plan = typeof body.plan === 'string' && body.plan.trim() ? body.plan.trim() : null;
  return plan ? { windows, plan } : { windows };
}

async function run() {
  let cookieHeader = '';
  try {
    const ses = require('electron').session.fromPartition(partitionFor('zed'));
    const cookies = await ses.cookies.get({ url: 'https://cloud.zed.dev' });
    cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch (_) {}
  const headers = { Accept: 'application/json' };
  if (cookieHeader) headers.Cookie = cookieHeader;
  const r = await netFetch('https://cloud.zed.dev/frontend/billing/usage', { headers });
  const text = await r.text();
  if (isCloudflare(text)) return { error: 'cloudflare' };
  if (r.status === 401 || r.status === 403) return { action: 'login' };
  const body = parseJson({ text });
  if (r.status !== 200 || !body) return { error: 'http', errorParams: { name: 'Zed', status: r.status } };
  return parseUsage(body);
}

module.exports = {
  id: 'zed',
  name: 'Zed',
  loginUrl: 'https://zed.dev/signin',
  settings: [],
  run,
  parseUsage,
};
