const { num, toMs, money } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

function slug(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// GET /api/v1/quotas -> { windows, note?, noteParams? } or { error }
function parseQuotas(body) {
  if (!body || typeof body !== 'object') return { error: 'qwen_format' };
  if (body.code != null && String(body.code).toLowerCase() !== 'success') return { error: 'qwen_format' };
  const data = body.data;
  if (!data || typeof data !== 'object') return { error: 'qwen_format' };

  const windows = [];
  const period = data.billing_period || {};
  const monthlySpend = num(data.monthly_spend ?? data.monthSpend);
  const spendLimit = num(data.spend_limit ?? data.spendLimit);
  if (monthlySpend !== null && spendLimit !== null && spendLimit > 0) {
    windows.push({
      key: 'monthly',
      percent: clamp((monthlySpend / spendLimit) * 100),
      resetsAt: toMs(period.end),
      detail: `${money('USD', monthlySpend)} / ${money('USD', spendLimit)}`,
    });
  }

  if (!windows.length && Array.isArray(data.models)) {
    for (const m of data.models) {
      if (!m || typeof m !== 'object') continue;
      const used = num(m.used);
      const limit = num(m.limit);
      if (used === null || limit === null || limit <= 0) continue;
      const name = m.name || m.model || m.id || 'model';
      windows.push({
        key: `qwen_${slug(name) || 'model'}`,
        label: String(name),
        percent: clamp((used / limit) * 100),
        resetsAt: toMs(period.end),
        detail: `${used} / ${limit}`,
      });
    }
  }

  const bal = num(data.available ?? data.credits);
  const noteParams = bal !== null ? { amount: money('USD', bal) } : null;
  if (!windows.length && bal === null) return { error: 'qwen_noquota' };
  const out = { windows };
  if (noteParams) {
    out.note = 'balance';
    out.noteParams = noteParams;
  }
  return out;
}

async function run(cfg = {}) {
  const key = cfg.qwenApiKey;
  if (!key) return { action: 'key', error: 'qwen_nokey' };
  const r = await netFetch('https://dashscope.aliyuncs.com/api/v1/quotas', {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'qwen_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'Alibaba Model Studio', status: r.status } };
  let body = null;
  try {
    body = await r.json();
  } catch (_) {}
  return parseQuotas(body);
}

module.exports = {
  id: 'qwen',
  name: 'Qwen / Model Studio',
  loginUrl: null,
  settings: [{ key: 'qwenApiKey', type: 'secret' }],
  run,
  parseQuotas,
};
