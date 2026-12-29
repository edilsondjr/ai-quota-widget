// Tests for the newer provider parsers (Cursor, Windsurf, Gemini CLI, Zed,
// Qwen/Model Studio, Amp, Factory Droid and Kiro). Fixtures are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');

const cursor = require('../providers/cursor');
const windsurf = require('../providers/windsurf');
const gemini = require('../providers/gemini');
const zed = require('../providers/zed');
const qwen = require('../providers/qwen');
const amp = require('../providers/amp');
const factory = require('../providers/factory');
const kiro = require('../providers/kiro');
const pixellab = require('../providers/pixellab');
const elevenlabs = require('../providers/elevenlabs');

const iso = (s) => Date.parse(s);

// ---------- Cursor ----------
test('cursor: maps included, auto and API usage from usage-summary', () => {
  const r = cursor.parseUsage({
    billingCycleStart: '2030-01-02T00:00:00.000Z',
    billingCycleEnd: '2030-02-02T00:00:00.000Z',
    membershipType: 'pro',
    individualUsage: {
      plan: {
        used: 500,
        limit: 2000,
        totalPercentUsed: 25,
        autoPercentUsed: 10,
        apiPercentUsed: 40,
      },
    },
  });
  assert.equal(r.plan, 'pro');
  assert.deepEqual(
    r.windows.map((w) => [w.key, w.percent]),
    [
      ['cursor_included', 25],
      ['cursor_auto', 10],
      ['cursor_api', 40],
    ]
  );
  assert.equal(r.windows[0].resetsAt, iso('2030-02-02T00:00:00.000Z'));
});

test('cursor: falls back to used/limit and reports no quota when missing', () => {
  const r = cursor.parseUsage({ individualUsage: { overall: { used: 3, limit: 4 } } });
  assert.equal(r.windows[0].key, 'cursor_included');
  assert.equal(r.windows[0].percent, 75);
  assert.equal(cursor.parseUsage({}).error, 'cursor_noquota');
  assert.equal(cursor.parseUsage(null).error, 'cursor_format');
});

// ---------- Windsurf ----------
test('windsurf: converts remaining percentages into used windows', () => {
  const r = windsurf.parsePlanStatus({
    planStatus: {
      planInfo: { planName: 'Pro' },
      dailyQuotaRemainingPercent: 80,
      weeklyQuotaRemainingPercent: 45,
      dailyQuotaResetAtUnix: '1893492000',
      weeklyQuotaResetAtUnix: '1893690000',
    },
  });
  assert.equal(r.plan, 'Pro');
  assert.deepEqual(
    r.windows.map((w) => [w.key, w.percent]),
    [
      ['daily', 20],
      ['weekly', 55],
    ]
  );
  assert.equal(r.windows[0].resetsAt, 1893492000 * 1000);
  assert.equal(windsurf.parsePlanStatus({}).error, 'windsurf_noquota');
});

// ---------- Gemini CLI ----------
test('gemini: picks the tightest bucket and exposes the tier as plan', () => {
  const r = gemini.parseQuota(
    {
      buckets: [
        { modelId: 'gemini-2.5-pro', remainingFraction: 0.9, resetTime: '2030-01-02T00:00:00Z' },
        { modelId: 'gemini-2.5-flash', remainingFraction: 0.25, resetTime: '2030-01-02T00:00:00Z' },
      ],
    },
    'standard-tier'
  );
  assert.equal(r.plan, 'standard-tier');
  assert.deepEqual(r.windows, [
    { key: 'gemini_daily', percent: 75, resetsAt: iso('2030-01-02T00:00:00Z') },
  ]);
  assert.equal(gemini.parseQuota({ buckets: [] }).error, 'gemini_noquota');
  assert.equal(gemini.parseQuota(null).error, 'gemini_format');
});

test('gemini: parses project and tier from loadCodeAssist', () => {
  assert.deepEqual(gemini.parseProject({ cloudaicompanionProject: 'proj-1', currentTier: { id: 'free-tier' } }), {
    project: 'proj-1',
    tier: 'free-tier',
  });
  assert.deepEqual(gemini.parseProject({ cloudaicompanionProject: { id: 'proj-2' } }), {
    project: 'proj-2',
    tier: null,
  });
  assert.deepEqual(gemini.parseProject(null), { project: null, tier: null });
});

// ---------- Zed ----------
test('zed: maps token spend and edit predictions, ignoring unlimited limits', () => {
  const r = zed.parseUsage({
    plan: 'zed_pro',
    current_usage: {
      token_spend: { spend_in_cents: 250, limit_in_cents: 1000 },
      edit_predictions: { used: 0, limit: null },
    },
  });
  assert.equal(r.plan, 'zed_pro');
  assert.deepEqual(r.windows.map((w) => [w.key, w.percent, w.detail]), [
    ['zed_tokens', 25, '$2.50 / $10.00'],
  ]);
  const limited = zed.parseUsage({
    current_usage: { edit_predictions: { used: 5, limit: { limited: 20 } } },
  });
  assert.equal(limited.windows[0].key, 'zed_predictions');
  assert.equal(limited.windows[0].percent, 25);
  assert.equal(zed.parseUsage({ plan: 'free', current_usage: {} }).error, 'zed_noquota');
  assert.equal(zed.parseUsage(null).error, 'zed_format');
});

// ---------- Qwen / Model Studio ----------
test('qwen: maps monthly spend, per-model rows and balance', () => {
  const r = qwen.parseQuotas({
    code: 'Success',
    data: {
      monthly_spend: 5,
      spend_limit: 20,
      available: 12.5,
      billing_period: { end: '2030-02-01T00:00:00Z' },
    },
  });
  assert.equal(r.windows[0].key, 'monthly');
  assert.equal(r.windows[0].percent, 25);
  assert.equal(r.windows[0].resetsAt, iso('2030-02-01T00:00:00Z'));
  assert.equal(r.note, 'balance');
  assert.deepEqual(r.noteParams, { amount: '$12.50' });

  const models = qwen.parseQuotas({
    code: 'Success',
    data: { models: [{ name: 'qwen-plus', used: 10, limit: 100 }] },
  });
  assert.equal(models.windows[0].label, 'qwen-plus');
  assert.equal(models.windows[0].percent, 10);
  assert.equal(qwen.parseQuotas({ code: 'Error' }).error, 'qwen_format');
  assert.equal(qwen.parseQuotas({ code: 'Success', data: {} }).error, 'qwen_noquota');
});

// ---------- Amp ----------
test('amp: parses free daily percentage, tier dollars and credits', () => {
  const free = amp.parseDisplayText('Signed in as user\nAmp Free: 61% remaining today (resets daily)\nIndividual credits: $9.86 remaining');
  assert.equal(free.windows[0].key, 'daily');
  assert.equal(free.windows[0].percent, 39);
  assert.equal(free.windows[0].resetsAt, null);
  assert.equal(free.note, 'credits_left');
  assert.deepEqual(free.noteParams, { amount: '9.86' });

  const tier = amp.parseDisplayText(
    'Amp Megawatt Tier: agent usage $80 of $100 remaining\nperiod 2030-01-01 to 2030-02-01'
  );
  assert.equal(tier.plan, 'Megawatt');
  assert.equal(tier.windows[0].key, 'monthly');
  assert.equal(tier.windows[0].percent, 20);
  assert.equal(tier.windows[0].resetsAt, iso('2030-02-01T00:00:00Z'));

  assert.equal(amp.parseResponse({ ok: false, error: { code: 'auth-required' } }).error, 'amp_badkey');
  assert.equal(amp.parseResponse({ ok: true, result: {} }).error, 'amp_format');
  assert.equal(amp.parseDisplayText('nothing recognizable').error, 'amp_noquota');
});

// ---------- Factory Droid ----------
test('factory: maps standard and spent core buckets, skipping unlimited', () => {
  const now = iso('2030-01-15T12:00:00Z');
  const r = factory.parseLimits(
    {
      hasActiveSubscription: true,
      extraUsageBalanceCents: 150,
      limits: {
        standard: {
          fiveHour: { usedPercent: 40, windowEnd: '2030-01-15T17:00:00Z' },
          weekly: { usedPercent: 0, windowEnd: null },
          monthly: { usedPercent: 33, windowEnd: '2030-02-15T00:00:00Z' },
        },
        core: {
          fiveHour: { usedPercent: 0, windowEnd: null },
          weekly: { usedPercent: 12, windowEnd: '2030-01-22T00:00:00Z' },
          monthly: { usedPercent: 0, unlimited: true },
        },
      },
    },
    now
  );
  assert.deepEqual(
    r.windows.map((w) => [w.key, w.percent]),
    [
      ['five_hour', 40],
      ['weekly', 0],
      ['monthly', 33],
      ['factory_core_weekly', 12],
    ]
  );
  assert.equal(r.note, 'credits_left');
  assert.deepEqual(r.noteParams, { amount: '1.50' });
  assert.equal(factory.parseLimits({ hasActiveSubscription: false }).error, 'factory_nosub');
  assert.equal(factory.parseLimits({ limits: {} }).error, 'factory_noquota');
});

// ---------- Kiro ----------
test('kiro: maps credits, free trial and plan title', () => {
  const r = kiro.parseLimits({
    nextDateReset: 1893492000,
    subscriptionInfo: { subscriptionTitle: 'KIRO PRO' },
    usageBreakdownList: [
      {
        resourceType: 'CREDIT',
        currentUsage: 282.49,
        usageLimit: 5000,
        nextDateReset: 1893492000,
        freeTrialInfo: { currentUsage: 1, usageLimit: 10, freeTrialExpiry: 1893690000 },
      },
    ],
  });
  assert.equal(r.plan, 'KIRO PRO');
  assert.equal(r.windows[0].key, 'kiro_credits');
  assert.ok(Math.abs(r.windows[0].percent - 5.6498) < 0.001);
  assert.equal(r.windows[0].resetsAt, 1893492000 * 1000);
  assert.equal(r.windows[1].key, 'kiro_free_trial');
  assert.equal(r.windows[1].percent, 10);
  assert.equal(kiro.parseLimits({ usageBreakdownList: [] }).error, 'kiro_noquota');
  assert.equal(kiro.parseLimits(null).error, 'kiro_format');
  assert.equal(kiro.regionFromArn('arn:aws:codewhisperer:eu-central-1:123:profile/x'), 'eu-central-1');
  assert.equal(kiro.regionFromArn('not-an-arn'), 'us-east-1');
  assert.equal(kiro.regionFromArn(''), 'us-east-1');
});

// ---------- PixelLab ----------
test('pixellab: maps subscription generations and USD credits', () => {
  const r = pixellab.parseBalance({
    credits: { type: 'usd', usd: 1.25 },
    subscription: {
      type: 'generations',
      status: 'active',
      plan: 'Tier 2: Pixel Artisan',
      generations: 1281,
      total: 5000,
    },
  });
  assert.equal(r.plan, 'Tier 2: Pixel Artisan');
  assert.equal(r.windows.length, 1);
  assert.equal(r.windows[0].key, 'pixellab_generations');
  assert.ok(Math.abs(r.windows[0].percent - ((5000 - 1281) / 5000) * 100) < 1e-9);
  assert.equal(r.windows[0].detail, '1281 / 5000');
  assert.equal(r.note, 'credits_left');
  assert.deepEqual(r.noteParams, { amount: '1.25' });

  const creditsOnly = pixellab.parseBalance({ credits: { usd: 3 }, subscription: { status: 'inactive' } });
  assert.deepEqual(creditsOnly.windows, []);
  assert.equal(creditsOnly.note, 'credits_left');
  assert.equal(pixellab.parseBalance({ credits: { usd: 0 } }).error, 'pixellab_noquota');
  assert.equal(pixellab.parseBalance(null).error, 'pixellab_format');
});

// ---------- ElevenLabs ----------
test('elevenlabs: maps character usage, reset and tier', () => {
  const r = elevenlabs.parseSubscription({
    tier: 'creator',
    character_count: 2500,
    character_limit: 10000,
    next_character_count_reset_unix: 1893492000,
  });
  assert.equal(r.plan, 'creator');
  assert.deepEqual(r.windows, [
    {
      key: 'elevenlabs_characters',
      percent: 25,
      resetsAt: 1893492000 * 1000,
      detail: '2500 / 10000',
    },
  ]);
  assert.equal(elevenlabs.parseSubscription({ tier: 'free' }).error, 'elevenlabs_noquota');
  assert.equal(elevenlabs.parseSubscription(null).error, 'elevenlabs_format');
});
