const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { num, toMs } = require('./util');

const KNOWN_BUCKET_IDS = {
  'gemini-5h': 'ag_gemini_5h',
  'gemini-5-hour': 'ag_gemini_5h',
  'gemini-weekly': 'ag_gemini_weekly',
  '3p-5h': 'ag_3p_5h',
  '3p-5-hour': 'ag_3p_5h',
  '3p-weekly': 'ag_3p_weekly',
};

const ORDER = ['ag_gemini_5h', 'ag_gemini_weekly', 'ag_3p_5h', 'ag_3p_weekly'];

function resolveCliCandidates(cfg = {}, env = process.env, existsSync = fs.existsSync) {
  const explicit = typeof cfg.antigravityCliPath === 'string' ? cfg.antigravityCliPath.trim() : '';
  if (explicit) return [explicit];

  const candidates = [];
  if (env.LOCALAPPDATA) {
    const p = path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    if (existsSync(p)) candidates.push(p);
  }
  if (env.USERPROFILE) {
    const p = path.join(env.USERPROFILE, '.local', 'bin', 'agy.exe');
    if (existsSync(p)) candidates.push(p);
  }
  candidates.push('agy');
  return candidates;
}

function parseJsonOutput(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch (_) {}
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch (_) {}
  }
  return null;
}

function classifyErrorText(text) {
  const s = String(text || '');
  if (/unknown command|unrecognized|invalid option|unknown flag/i.test(s)) return 'antigravity_oldcli';
  if (/sign(?:ed)?.?in|log(?:ged)?.?in|not authenticated|unauthenticated|credential/i.test(s)) return 'antigravity_nologin';
  if (/api.?key|gemini_api_key|ai studio/i.test(s)) return 'antigravity_apikey';
  return 'antigravity_cli_error';
}

function slug(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function inferKnownKey(groupName, windowText) {
  const g = String(groupName || '').toLowerCase();
  const w = String(windowText || '').toLowerCase();
  const is5h = /5\s*-?\s*h|five\s*-?\s*hour/.test(w);
  const isWeekly = /week/.test(w);
  if (!is5h && !isWeekly) return null;
  if (g.includes('gemini')) return is5h ? 'ag_gemini_5h' : 'ag_gemini_weekly';
  if (g.includes('claude') || g.includes('gpt') || g.includes('3p') || g.includes('third')) {
    return is5h ? 'ag_3p_5h' : 'ag_3p_weekly';
  }
  return null;
}

function roundPercent(value) {
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

function bucketPercent(b) {
  const rawRem = num(b.remaining_fraction ?? b.remainingFraction);
  if (rawRem !== null) {
    const clamped = Math.max(0, Math.min(1, rawRem));
    return Math.round((1 - clamped) * 1000) / 10;
  }
  const rawUsed = num(b.used_percent ?? b.usedPercent ?? b.utilization);
  if (rawUsed !== null) {
    return roundPercent(rawUsed <= 1 ? rawUsed * 100 : rawUsed);
  }
  return null;
}

function bucketReset(b) {
  const ms = toMs(b.reset_time ?? b.resetTime ?? b.resets_at ?? b.resetsAt);
  if (ms == null || ms <= 0) return null;
  return ms;
}

function extractWindow(b, groupName) {
  if (!b || typeof b !== 'object') return null;
  const percent = bucketPercent(b);
  if (percent === null) return null;

  const rawId = String(b.id || b.bucketId || '').trim().toLowerCase();
  const winName = b.window || b.limitType || b.displayName || '';
  let key = KNOWN_BUCKET_IDS[rawId] || inferKnownKey(groupName, winName);
  let label = null;

  if (!key) {
    const base = rawId || [groupName, winName].filter(Boolean).join('_') || 'window';
    key = `ag_${slug(base) || 'window'}`;
    if (groupName && winName) label = `${groupName} (${winName})`;
    else label = b.displayName || groupName || winName || null;
  }

  const out = { key, percent, resetsAt: bucketReset(b) };
  if (label) out.label = label;
  return out;
}

function formatAmount(v) {
  return String(Number.isInteger(v) ? v : +v.toFixed(2));
}

function parseUsage(body) {
  if (!body || typeof body !== 'object') return { error: 'antigravity_format' };

  if (body.status != null && String(body.status).toUpperCase() !== 'SUCCESS') {
    const msg =
      body.error ||
      body.message ||
      body.response ||
      (body.command && (body.command.error || body.command.message)) ||
      '';
    return { error: classifyErrorText(msg) };
  }

  const data = (body.command && body.command.data) || body.data || body;
  if (!data || typeof data !== 'object') return { error: 'antigravity_format' };

  const rawPlan =
    data.plan ||
    data.tier ||
    data.plan_name ||
    data.planName ||
    (data.user_tier && data.user_tier.name) ||
    (data.userTier && data.userTier.name) ||
    (data.subscription && data.subscription.plan) ||
    null;
  const plan = typeof rawPlan === 'string' && rawPlan.trim() ? rawPlan.trim() : null;

  const seen = new Map();
  const pushWindow = (w) => {
    if (w && !seen.has(w.key)) seen.set(w.key, w);
  };

  if (Array.isArray(data.groups)) {
    for (const g of data.groups) {
      if (!g || typeof g !== 'object') continue;
      const groupName = g.name || g.displayName || g.display_name || '';
      if (!Array.isArray(g.buckets)) continue;
      for (const b of g.buckets) pushWindow(extractWindow(b, groupName));
    }
  } else if (Array.isArray(data.quotas)) {
    for (const q of data.quotas) {
      if (!q || typeof q !== 'object') continue;
      const groupName = q.modelGroup || q.name || q.displayName || '';
      pushWindow(extractWindow(q, groupName));
    }
  }

  const windows = [...seen.values()].sort((a, b) => {
    const ia = ORDER.indexOf(a.key);
    const ib = ORDER.indexOf(b.key);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });

  const creditsObj = data.credits;
  const creditsVal =
    creditsObj && typeof creditsObj === 'object'
      ? num(creditsObj.available ?? creditsObj.remaining ?? creditsObj.monthlyAvailable ?? creditsObj.balance)
      : num(creditsObj);

  const note = creditsVal !== null ? 'ag_credits' : null;
  const noteParams = creditsVal !== null ? { amount: formatAmount(creditsVal) } : null;

  if (!windows.length && !note) {
    return { error: 'antigravity_noquota', ...(plan ? { plan } : {}) };
  }

  const result = { windows };
  if (plan) result.plan = plan;
  if (note) {
    result.note = note;
    result.noteParams = noteParams;
  }
  return result;
}

function invokeCli(execFileImpl, bin, env, platform) {
  const opts = { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 };
  const isWinBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  if (isWinBatch && /[\r\n&|<>^%]/.test(bin)) {
    return Promise.resolve({ err: { code: 'INVALID_PATH' }, stdout: '', stderr: '' });
  }
  const cmd = isWinBatch ? env.ComSpec || 'cmd.exe' : bin;
  const args = isWinBatch ? ['/d', '/c', bin, 'usage', '--json'] : ['usage', '--json'];
  return new Promise((resolve) => {
    execFileImpl(cmd, args, opts, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function run(cfg = {}, deps = {}) {
  if (!cfg.antigravityUseCli) return { error: 'antigravity_disabled' };

  const execFileImpl = deps.execFileImpl || execFile;
  const env = deps.env || process.env;
  const existsSync = deps.existsSync || fs.existsSync;
  const platform = deps.platform || process.platform;

  const candidates = resolveCliCandidates(cfg, env, existsSync);
  let lastErr = null;
  let lastStdout = '';
  let lastStderr = '';

  for (const bin of candidates) {
    const { err, stdout, stderr } = await invokeCli(execFileImpl, bin, env, platform);
    if (err) {
      if (err.code === 'INVALID_PATH') return { error: 'antigravity_cli_error' };
      if (err.code === 'ENOENT') {
        lastErr = err;
        continue;
      }
      if (err.killed || err.code === 'ETIMEDOUT') return { error: 'antigravity_timeout' };
      const parsed = parseJsonOutput(stdout);
      if (parsed) return parseUsage(parsed);
      return { error: classifyErrorText(`${stderr}\n${stdout}`) };
    }
    const parsed = parseJsonOutput(stdout);
    if (!parsed) return { error: 'antigravity_format' };
    return parseUsage(parsed);
  }

  if (lastErr && lastErr.code === 'ENOENT') return { error: 'antigravity_nocli' };
  return { error: classifyErrorText(`${lastStderr}\n${lastStdout}`) };
}

module.exports = {
  id: 'antigravity',
  name: 'Google Antigravity',
  loginUrl: null,
  settings: [
    { key: 'antigravityUseCli', type: 'boolean', configures: true },
    { key: 'antigravityCliPath', type: 'string' },
  ],
  run,
  parseUsage,
  parseJsonOutput,
  resolveCliCandidates,
};
