const fs = require('fs');
const path = require('path');
const { num, toMs } = require('./util');
const { netFetch } = require('./browser');

const CODE_ASSIST = 'https://cloudcode-pa.googleapis.com/v1internal';

const clamp = (v) => Math.max(0, Math.min(1, v));

// retrieveUserQuota response -> { windows, plan } or { error }
function parseQuota(body, plan = null) {
  if (!body || typeof body !== 'object') return { error: 'gemini_format' };
  const buckets = Array.isArray(body.buckets) ? body.buckets : [];
  let worst = null;
  for (const b of buckets) {
    if (!b || typeof b !== 'object') continue;
    const raw = num(b.remainingFraction ?? b.remaining_fraction);
    let remaining = raw;
    if (remaining === null) {
      const amount = num(b.remainingAmount ?? b.remaining_amount);
      if (amount === null) continue;
      remaining = amount > 0 ? 1 : 0;
    }
    remaining = clamp(remaining);
    if (!worst || remaining < worst.remaining) {
      worst = { remaining, resetsAt: toMs(b.resetTime ?? b.reset_time) };
    }
  }
  if (!worst) return { error: 'gemini_noquota' };
  const percent = Math.round((1 - worst.remaining) * 1000) / 10;
  const result = { windows: [{ key: 'gemini_daily', percent, resetsAt: worst.resetsAt }] };
  if (plan) result.plan = String(plan);
  return result;
}

function parseProject(body) {
  if (!body || typeof body !== 'object') return { project: null, tier: null };
  const raw = body.cloudaicompanionProject;
  const project =
    typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? raw.id || raw.name || null : null;
  const tierObj = body.currentTier || null;
  const tier = tierObj ? tierObj.id || tierObj.name || null : null;
  return { project: project || null, tier: tier || null };
}

function readCreds(cfg = {}, deps = {}) {
  const file = deps.fs || fs;
  const env = deps.env || process.env;
  const home = deps.home || env.USERPROFILE || env.HOME || '';
  const explicit = typeof cfg.geminiCredsPath === 'string' ? cfg.geminiCredsPath.trim() : '';
  const credsPath = explicit || path.join(home, '.gemini', 'oauth_creds.json');
  let raw = null;
  try {
    raw = file.readFileSync(credsPath, 'utf8');
  } catch (_) {
    return { error: 'gemini_nologin' };
  }
  try {
    return { creds: JSON.parse(raw) };
  } catch (_) {
    return { error: 'gemini_nologin' };
  }
}

function accessToken(cfg, deps, now) {
  const loaded = readCreds(cfg, deps);
  if (loaded.error) return loaded;
  const creds = loaded.creds || {};
  const token = creds.access_token;
  let expiry = num(creds.expiry_date ?? creds.expiry);
  if (expiry && expiry > 1e12) expiry = expiry / 1000;
  const expired = !token || (expiry && expiry * 1000 <= now + 60000);
  if (expired) return { error: 'gemini_expired' };
  return { token, creds };
}

async function postJson(fetchImpl, url, token, body) {
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let parsed = null;
  try {
    parsed = await r.json();
  } catch (_) {}
  return { status: r.status, body: parsed };
}

async function run(cfg = {}, deps = {}) {
  if (!cfg.geminiUseCli) return { error: 'gemini_disabled' };
  const fetchImpl = deps.netFetch || netFetch;
  const now = deps.now || Date.now();
  const auth = accessToken(cfg, deps, now);
  if (auth.error) return { error: auth.error };

  const assist = await postJson(fetchImpl, `${CODE_ASSIST}:loadCodeAssist`, auth.token, {
    metadata: { ideType: 'GEMINI_CLI', pluginType: 'GEMINI' },
  });
  if (assist.status === 401 || assist.status === 403) return { error: 'gemini_expired' };
  const { project, tier } = parseProject(assist.body);

  const quotaBody = project ? { project } : {};
  const quota = await postJson(fetchImpl, `${CODE_ASSIST}:retrieveUserQuota`, auth.token, quotaBody);
  if (quota.status === 401 || quota.status === 403) return { error: 'gemini_expired' };
  if (quota.status !== 200 || !quota.body) {
    return { error: 'http', errorParams: { name: 'Gemini CLI', status: quota.status } };
  }
  return parseQuota(quota.body, tier);
}

module.exports = {
  id: 'gemini',
  name: 'Gemini CLI',
  loginUrl: null,
  settings: [
    { key: 'geminiUseCli', type: 'boolean', configures: true },
    { key: 'geminiCredsPath', type: 'string' },
  ],
  run,
  parseQuota,
  parseProject,
};
