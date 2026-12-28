const { num, toMs, parseJson, isCloudflare } = require('./util');
const { pageFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

function usageFrom(entry, key, resetsAt, label) {
  if (!entry || typeof entry !== 'object') return null;
  let pct = num(entry.totalPercentUsed ?? entry.percentUsed);
  if (pct === null) {
    const used = num(entry.used);
    const limit = num(entry.limit);
    if (used !== null && limit !== null && limit > 0) pct = (used / limit) * 100;
  }
  if (pct === null || !isFinite(pct)) return null;
  const out = { key, percent: clamp(pct), resetsAt };
  if (label) out.label = label;
  return out;
}

// GET /api/usage-summary -> { windows, plan } or { error }
function parseUsage(body) {
  if (!body || typeof body !== 'object') return { error: 'cursor_format' };
  const resetsAt = toMs(body.billingCycleEnd);
  const individual = body.individualUsage || {};
  const team = body.teamUsage || {};
  const plan = individual.plan || individual.overall || team.overall || null;

  const windows = [];
  const total = usageFrom(plan, 'cursor_included', resetsAt);
  if (total) windows.push(total);
  for (const [field, key] of [
    ['autoPercentUsed', 'cursor_auto'],
    ['apiPercentUsed', 'cursor_api'],
  ]) {
    const pct = num(plan && plan[field]);
    if (pct !== null && pct >= 0) windows.push({ key, percent: clamp(pct), resetsAt });
  }

  if (!windows.length) return { error: 'cursor_noquota' };
  const membership = typeof body.membershipType === 'string' && body.membershipType.trim() ? body.membershipType.trim() : null;
  return membership ? { windows, plan: membership } : { windows };
}

async function run() {
  const origin = 'https://cursor.com';
  const r = await pageFetch('cursor', origin, '/api/usage-summary');
  if (isCloudflare(r.text)) return { error: 'cloudflare' };
  if (r.status === 401 || r.status === 403 || r.status === 0) return { action: 'login' };
  const body = parseJson(r);
  if (r.status !== 200 || !body) return { error: 'http', errorParams: { name: 'Cursor', status: r.status } };
  return parseUsage(body);
}

module.exports = {
  id: 'cursor',
  name: 'Cursor',
  loginUrl: 'https://cursor.com/dashboard',
  settings: [],
  run,
  parseUsage,
};
