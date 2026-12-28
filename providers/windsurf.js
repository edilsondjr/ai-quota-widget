const { num, toMs, parseJson, isCloudflare } = require('./util');
const { pageFetch, pageEval } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));
const timeMs = (v) => {
  const n = num(v);
  return n === null ? toMs(v) : toMs(n);
};

function percentUsed(remaining) {
  const r = num(remaining);
  if (r === null) return null;
  return clamp(100 - r);
}

// Response of GetPlanStatus -> { windows, plan } or { error }
function parsePlanStatus(body) {
  if (!body || typeof body !== 'object') return { error: 'windsurf_format' };
  const status = body.planStatus || body.plan_status || body.userStatus?.planStatus || body.userStatus?.plan_status || body;
  const info = status.planInfo || status.plan_info || body.planInfo || {};
  const planName = info.planName || info.plan_name || null;

  const windows = [];
  const daily = percentUsed(status.dailyQuotaRemainingPercent ?? status.daily_quota_remaining_percent);
  if (daily !== null) {
    windows.push({
      key: 'daily',
      percent: daily,
      resetsAt: timeMs(status.dailyQuotaResetAtUnix ?? status.daily_quota_reset_at_unix),
    });
  }
  const weekly = percentUsed(status.weeklyQuotaRemainingPercent ?? status.weekly_quota_remaining_percent);
  if (weekly !== null) {
    windows.push({
      key: 'weekly',
      percent: weekly,
      resetsAt: timeMs(status.weeklyQuotaResetAtUnix ?? status.weekly_quota_reset_at_unix),
    });
  }

  if (!windows.length) return { error: 'windsurf_noquota' };
  return planName ? { windows, plan: String(planName) } : { windows };
}

async function readLocalStorage(origin) {
  const js = `(() => {
    const keys = ['devin_session_token', 'devin_auth1_token', 'devin_account_id', 'devin_primary_org_id'];
    const out = {};
    try {
      for (const k of keys) out[k] = localStorage.getItem(k) || '';
    } catch (_) {}
    return out;
  })()`;
  return pageEval('windsurf', origin, js);
}

async function run() {
  const origin = 'https://windsurf.com';
  const tokens = await readLocalStorage(origin);
  if (!tokens || !tokens.devin_session_token) return { action: 'login' };

  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    Origin: origin,
    Referer: origin + '/profile',
    'x-auth-token': tokens.devin_session_token,
    'x-devin-session-token': tokens.devin_session_token,
  };
  if (tokens.devin_auth1_token) headers['x-devin-auth1-token'] = tokens.devin_auth1_token;
  if (tokens.devin_account_id) headers['x-devin-account-id'] = tokens.devin_account_id;
  if (tokens.devin_primary_org_id) headers['x-devin-primary-org-id'] = tokens.devin_primary_org_id;

  const r = await pageFetch(
    'windsurf',
    origin,
    '/_backend/exa.seat_management_pb.SeatManagementService/GetPlanStatus',
    headers,
    { method: 'POST', body: { authToken: tokens.devin_session_token, includeTopUpStatus: true } }
  );
  if (isCloudflare(r.text)) return { error: 'cloudflare' };
  if (r.status === 401 || r.status === 403 || r.status === 0) return { action: 'login' };
  const body = parseJson(r);
  if (r.status !== 200 || !body) return { error: 'http', errorParams: { name: 'Windsurf', status: r.status } };
  return parsePlanStatus(body);
}

module.exports = {
  id: 'windsurf',
  name: 'Windsurf',
  loginUrl: 'https://windsurf.com/profile',
  settings: [],
  run,
  parsePlanStatus,
};
