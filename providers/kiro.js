const { num, toMs } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

function regionFromArn(arn) {
  const m = String(arn || '').match(/^arn:aws:codewhisperer:([a-z0-9-]+):/i);
  const region = m ? m[1] : '';
  return /^[a-z]{2}(-[a-z]+)+-\d+$/.test(region) ? region : 'us-east-1';
}

// GetUsageLimits response -> { windows, plan } or { error }
function parseLimits(body) {
  if (!body || typeof body !== 'object') return { error: 'kiro_format' };
  const breakdowns = Array.isArray(body.usageBreakdownList) ? body.usageBreakdownList : [];
  const windows = [];

  for (const b of breakdowns) {
    if (!b || typeof b !== 'object') continue;
    const type = String(b.resourceType || '').toUpperCase();
    if (type && type !== 'CREDIT') continue;
    const used = num(b.currentUsageWithPrecision ?? b.currentUsage);
    const limit = num(b.usageLimitWithPrecision ?? b.usageLimit);
    if (used !== null && limit !== null && limit > 0) {
      windows.push({
        key: 'kiro_credits',
        percent: clamp((used / limit) * 100),
        resetsAt: toMs(b.nextDateReset),
        detail: `${+used.toFixed(2)} / ${+limit.toFixed(2)}`,
      });
    }
    const trial = b.freeTrialInfo;
    if (trial && typeof trial === 'object' && !windows.some((w) => w.key === 'kiro_free_trial')) {
      const tUsed = num(trial.currentUsageWithPrecision ?? trial.currentUsage);
      const tLimit = num(trial.usageLimitWithPrecision ?? trial.usageLimit);
      if (tUsed !== null && tLimit !== null && tLimit > 0) {
        windows.push({
          key: 'kiro_free_trial',
          percent: clamp((tUsed / tLimit) * 100),
          resetsAt: toMs(trial.freeTrialExpiry ?? b.nextDateReset),
          detail: `${+tUsed.toFixed(2)} / ${+tLimit.toFixed(2)}`,
        });
      }
    }
    break;
  }

  if (!windows.length) return { error: 'kiro_noquota' };
  const title = body.subscriptionInfo && body.subscriptionInfo.subscriptionTitle;
  const plan = typeof title === 'string' && title.trim() ? title.trim() : null;
  return plan ? { windows, plan } : { windows };
}

async function run(cfg = {}) {
  const key = cfg.kiroApiKey;
  if (!key) return { action: 'key', error: 'kiro_nokey' };
  const arn = typeof cfg.kiroProfileArn === 'string' ? cfg.kiroProfileArn.trim() : '';
  const region = regionFromArn(arn);
  const body = arn ? { profileArn: arn } : {};
  const r = await netFetch(`https://q.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Target': 'AmazonCodeWhispererService.GetUsageLimits',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'kiro_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'Kiro', status: r.status } };
  let parsed = null;
  try {
    parsed = await r.json();
  } catch (_) {}
  return parseLimits(parsed);
}

module.exports = {
  id: 'kiro',
  name: 'Kiro',
  loginUrl: null,
  settings: [
    { key: 'kiroApiKey', type: 'secret' },
    { key: 'kiroProfileArn', type: 'string' },
  ],
  run,
  parseLimits,
  regionFromArn,
};;
