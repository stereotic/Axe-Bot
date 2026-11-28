const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('gift notification uses the configured new chat', async () => {
  const calls = [];
  const context = {
    module: { exports: {} }, process: { env: { GENERAL_CHAT_ID: '-1005994593887' } },
    console, setTimeout, require: () => ({})
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'prize_notifications.js'), 'utf8'), context);
  await context.module.exports.sendGiftToGeneralChat({
    sendMessage: async (...args) => { calls.push(args); return { message_id: 1 }; }
  }, '<b>Новая награда</b>');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '-1005994593887');
  assert.equal(calls[0][1], '<b>Новая награда</b>');
  assert.equal(calls[0][2].parse_mode, 'HTML');
});
