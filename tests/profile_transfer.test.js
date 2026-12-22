const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('bot.js');

test('profile transfer stays out of menus and message handlers', () => {
  assert.doesNotMatch(read('keyboards.js'), /transfer_profile|Перенести профиль/);
  assert.doesNotMatch(source, /transferProfileData/);
  assert.equal(source.match(/transfer_profile/g)?.length, 1);
});

test('legacy transfer button returns before touching profile state', async () => {
  // Run only the callback preamble without starting polling or opening SQLite.
  const marker = "perf.wrap('callback_handler', ";
  const start = source.indexOf(marker);
  const end = source.indexOf('updateUsername(', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const handler = vm.runInNewContext(
    '(' + source.slice(start + marker.length, end) + 'throw Error("unexpected profile update"); })',
    { bot: { answerCallbackQuery: (id, options) => calls.push({ id, ...options }) } }
  );
  await handler({ id: 'old', data: 'transfer_profile', from: { id: 1 } });
  assert.deepEqual(calls, [{ id: 'old', text: 'Перенос профилей отключён.', show_alert: true }]);
});
