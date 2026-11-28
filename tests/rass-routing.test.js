const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('existing chat schedules send to the new chat without rewriting stored targets', async () => {
  const sends = [], writes = [];
  const context = {
    module: { exports: {} }, console: { log() {}, error() {} },
    process: { env: { GENERAL_CHAT_ID: '-1005994593887' } },
    setTimeout, setInterval,
    require: () => ({ run: (sql, params, callback) => { writes.push(sql); callback(null); } })
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'rass.js'), 'utf8');
  vm.runInNewContext(source + '\nmodule.exports.dispatch = sendScheduledRow;', context);
  const bot = { copyMessage: async (...args) => { sends.push(args); } };
  const row = { id: 1, time: '13:00', target: '-1003986505552', source_chat_id: '123', source_message_id: 17 };
  context.module.exports.dispatch(bot, row, '2026-11-29');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sends, [['-1005994593887', '123', 17]]);
  assert.equal(row.target, '-1003986505552');
  assert.equal(writes.length, 1);
  assert.match(writes[0], /SET last_sent_date/);
  assert.doesNotMatch(writes[0], /SET target/);
  context.module.exports.dispatch(bot, { ...row, id: 2, target: '-100777' }, '2026-11-29');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends[1][0], '-100777');
});

test('preview shows stored caption when old bot media cannot be sent', async () => {
  const sent = [];
  const context = {
    module: { exports: {} }, console: { log() {}, error() {} },
    process: { env: {} }, setTimeout, setInterval, require: () => ({})
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'rass.js'), 'utf8');
  vm.runInNewContext(source + '\nmodule.exports.preview=sendBroadcastPreview;', context);
  await context.module.exports.preview({
    sendPhoto: async () => { throw new Error('wrong file identifier'); },
    sendMessage: async (_chat, text) => { sent.push(text); }
  }, 123, { time: '07:00', content_type: 'photo', file_id: 'old-file', text: '<b>Saved caption</b>' });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Сохранённый текст/);
  assert.match(sent[0], /<b>Saved caption<\/b>/);
});
