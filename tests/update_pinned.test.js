const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function fixture(store = new Map()) {
  const state = { total: 1000, daily: 100, worker: 100, edits: [], writes: [] };
  state.now = Date.parse('2026-12-19T20:59:59Z');
  const db = {
    get(sql, params, cb) {
      if (params[0]?.startsWith?.('daily_pin:')) return cb(null, store.get(params[0]));
      if (sql.includes('daily_total')) state.bounds = Array.from(params);
      if (sql.includes('FROM stats')) return cb(null, params[0] === 'usd_rate' ? { value: '92' } : { value: '863' });
      if (sql.includes('daily_total')) return cb(null, { daily_total: state.daily });
      if (sql.includes('GROUP BY')) return cb(null, state.worker ? { user_id: 42, name: '<Worker>', total_earned: state.worker } : undefined);
      cb(null, { total: state.total });
    },
    run(sql, params, cb) { store.set(params[0], { value: params[1] }); state.writes.push(params); cb(null); }
  };
  const context = {
    Date: class extends Date { static now() { return state.now; } },
    module: { exports: {} }, console: { log() {}, warn() {}, error() {} },
    __dirname: path.join(__dirname, '..'),
    process: { env: { GENERAL_CHAT_ID: '-1005994593887', PINNED_MESSAGE_ID: '118', BOT_USERNAME: 'Main_AXExBOT' } },
    require(name) {
      if (name === './database') return db;
      if (name === './utils') return { topExclusionWhere: () => '1 = 1' };
      return require(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'update_pinned.js'), 'utf8'), context);
  state.update = context.module.exports.updatePinnedMessage;
  state.toEntities = context.module.exports.pinnedHtmlToEntities;
  state.bot = { async editMessageText(text, options) { state.edits.push({ text, options }); } };
  return state;
}

test('new chat edits message 118, recalculates totals and top, then resets daily stats', async () => {
  const s = fixture();
  await s.update(s.bot);
  assert.equal(s.edits[0].options.chat_id, '-1005994593887');
  assert.equal(s.edits[0].options.message_id, 118);
  assert.match(s.edits[0].text, /&lt;Worker&gt;/);
  assert.match(s.edits[0].text, /Main_AXExBOT\?start=profile_42/);
  assert.match(s.edits[0].text, /boost\?c=5994593887/);
  s.total = 2000; s.daily = 500; s.worker = 500;
  await s.update(s.bot);
  assert.match(s.edits[1].text, /Касса проекта -<\/b> 2\s000₽/);
  assert.match(s.edits[1].text, /Касса за сутки -<\/b> 500₽/);
  s.daily = 0; s.worker = 0;
  await s.update(s.bot);
  assert.match(s.edits[2].text, /Касса за сутки -<\/b> 0₽/);
  assert.doesNotMatch(s.edits[2].text, /profile_42/);
  assert.equal(s.writes.length, 1);
});

test('Moscow midnight rotates once and resumes failed pin after restart', async () => {
  const store = new Map();
  const s = fixture(store);
  await s.update(s.bot);
  s.now += 1000;
  s.daily = 0;
  const calls = [];
  s.bot.sendMessage = async (_, text) => {
    calls.push('send');
    assert.match(text, /Касса за сутки -<\/b> 0₽/);
    return { message_id: 555 };
  };
  s.bot.pinChatMessage = async () => { throw Error('offline'); };
  s.bot.unpinChatMessage = async () => calls.push('unexpected');
  await Promise.all([s.update(s.bot), s.update(s.bot)]);
  assert.deepEqual(s.bounds, ['2026-12-19 21:00:00', '2026-12-20 21:00:00']);
  const restarted = fixture(store);
  restarted.now = s.now;
  restarted.bot.pinChatMessage = async (_, id) => calls.push('pin ' + id);
  restarted.bot.unpinChatMessage = async (_, options) => calls.push('unpin ' + options.message_id);
  await restarted.update(restarted.bot);
  await restarted.update(restarted.bot);
  assert.deepEqual(calls, ['send', 'pin 555', 'unpin 118']);
  assert.equal(restarted.edits.at(-1).options.message_id, 555);
});

test('concurrent refreshes share one request and preserve premium emoji markup', async () => {
  const s = fixture();
  await Promise.all([s.update(s.bot), s.update(s.bot), s.update(s.bot)]);
  assert.equal(s.edits.length, 1);
  assert.equal((s.edits[0].text.match(/<tg-emoji /g) || []).length, 12);
});

test('pinned message retries with premium emoji entities when Telegram rejects HTML markup', async () => {
  const s = fixture();
  s.bot.editMessageText = async (text, options) => {
    s.edits.push({ text, options });
    if (s.edits.length === 1) {
      throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse entities: Can\'t find end tag corresponding to start tag "tg-emoji"');
    }
  };
  await s.update(s.bot);
  assert.equal(s.edits.length, 2);
  assert.doesNotMatch(s.edits[1].text, /tg-emoji/);
  assert.match(s.edits[1].text, /Касса за сутки - 100₽/);
  assert.equal(s.edits[1].options.parse_mode, undefined);
  assert.equal(s.edits[1].options.entities.filter((e) => e.type === 'custom_emoji').length, 12);
  assert.ok(s.edits[1].options.entities.some((e) => e.type === 'bold'));
  assert.ok(s.edits[1].options.entities.some((e) => e.type === 'text_link'));
  assert.equal(s.edits[1].options.message_id, 118);
});

test('entity offsets use Telegram UTF-16 positions and decode escaped labels', () => {
  const s = fixture();
  const result = s.toEntities('<tg-emoji emoji-id="123">🪓</tg-emoji><b>&lt;Имя&gt;</b>');
  assert.equal(result.text, '🪓<Имя>');
  assert.equal(result.entities[0].offset, 0);
  assert.equal(result.entities[0].length, 2);
  assert.equal(result.entities[1].offset, 2);
  assert.equal(result.entities[1].length, 5);
});

test('unchanged premium entities do not trigger the standard emoji fallback', async () => {
  const s = fixture();
  s.bot.editMessageText = async (text, options) => {
    s.edits.push({ text, options });
    if (options.parse_mode === 'HTML') {
      throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse entities: Can\'t find end tag corresponding to start tag "tg-emoji"');
    }
    throw new Error('ETELEGRAM: 400 Bad Request: message is not modified: specified new message content and reply markup are exactly the same');
  };
  await s.update(s.bot);
  assert.equal(s.edits.length, 2);
  assert.equal(s.edits[1].options.entities.filter((e) => e.type === 'custom_emoji').length, 12);
});
