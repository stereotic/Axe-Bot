const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture({ hasProfit = false } = {}) {
  const calls = [];
  const db = {
    get(sql, params, callback) {
      callback(null, sql.includes('FROM profits') && !hasProfit ? undefined : { user_id: params[0] });
    },
    run(sql, params, callback) { calls.push({ sql, params }); callback(null); }
  };
  const context = {
    module: { exports: {} },
    process: { env: { GENERAL_CHAT_ID: '-1005994593887' } },
    console,
    require(name) { return name === './database' ? db : require(name); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8'), context);
  return { utils: context.module.exports, calls };
}

test('message from the configured general chat restores member access', async () => {
  const { utils, calls } = fixture();
  const bot = { getChatMember() { throw new Error('must not query current chat'); } };
  assert.equal(utils.MEMBER_CHAT_ID, '-1005994593887');
  assert.equal(await utils.ensureMemberAccess(bot, 42, { username: 'worker' }, -1005994593887), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /application_approved = 1/);
});

test('private request checks membership in the configured general chat', async () => {
  const { utils } = fixture();
  let queriedChat;
  const bot = {
    getChatMember(chatId) {
      queriedChat = chatId;
      return Promise.resolve({ status: 'member' });
    }
  };
  assert.equal(await utils.ensureMemberAccess(bot, 42, { username: 'worker' }, 42), true);
  assert.equal(queriedChat, '-1005994593887');
});

test('a command sent in another group confirms membership without a lookup', async () => {
  const { utils, calls } = fixture();
  const bot = { getChatMember() { throw new Error('must not query'); } };
  assert.equal(await utils.ensureMemberAccess(bot, 42, { username: 'worker' }, -1007777777777, 'supergroup'), true);
  assert.equal(calls.length, 1);
});

test('a temporary membership lookup error is distinct from a denied member', async () => {
  const { utils } = fixture();
  const bot = { getChatMember() { return Promise.reject(new Error('TLS unavailable')); } };
  assert.equal(await utils.ensureMemberAccess(bot, 42, { username: 'worker' }, 42, 'private'), null);
});

test('a user with a recorded profit regains access in private chat', async () => {
  const { utils, calls } = fixture({ hasProfit: true });
  const bot = { getChatMember() { throw new Error('profit should establish access'); } };
  assert.equal(await utils.ensureMemberAccess(bot, 42, { username: 'worker' }, 42, 'private'), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /application_approved = 1/);
});
