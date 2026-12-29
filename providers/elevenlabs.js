const { num, toMs } = require('./util');
const { netFetch } = require('./browser');

const clamp = (v) => Math.max(0, Math.min(100, v));

// GET /v1/user/subscription -> { windows, plan } or { error }
function parseSubscription(body) {
  if (!body || typeof body !== 'object') return { error: 'elevenlabs_format' };
  const used = num(body.character_count);
  const limit = num(body.character_limit);
  if (used === null || limit === null || limit <= 0) return { error: 'elevenlabs_noquota' };

  const windows = [
    {
      key: 'elevenlabs_characters',
      percent: clamp((used / limit) * 100),
      resetsAt: toMs(body.next_character_count_reset_unix),
      detail: `${Math.round(used)} / ${Math.round(limit)}`,
    },
  ];
  const tier = typeof body.tier === 'string' && body.tier.trim() ? body.tier.trim() : null;
  return tier ? { windows, plan: tier } : { windows };
}

async function run(cfg = {}) {
  const key = cfg.elevenlabsApiKey;
  if (!key) return { action: 'key', error: 'elevenlabs_nokey' };
  const r = await netFetch('https://api.elevenlabs.io/v1/user/subscription', {
    headers: { 'xi-api-key': key, Accept: 'application/json' },
  });
  if (r.status === 401 || r.status === 403) return { action: 'key', error: 'elevenlabs_badkey' };
  if (r.status !== 200) return { error: 'http', errorParams: { name: 'ElevenLabs', status: r.status } };
  let body = null;
  try {
    body = await r.json();
  } catch (_) {}
  return parseSubscription(body);
}

module.exports = {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  loginUrl: null,
  settings: [{ key: 'elevenlabsApiKey', type: 'secret' }],
  run,
  parseSubscription,
};
