const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('bot.js');

test('only the new transfer flow appears in settings', () => {
  assert.doesNotMatch(read('keyboards.js'), /transfer_profile/);
  assert.match(read('keyboards.js'), /move:new/);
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

const { DatabaseSync } = require('node:sqlite');
const { transition, parseInvite } = require('../profile_move');
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE users(user_id PRIMARY KEY, username, name, status DEFAULT 'NEW',
    worker_number, balance DEFAULT 0, application_approved DEFAULT 1, total_earned DEFAULT 0,
    profit_count DEFAULT 0, battlepass_earned DEFAULT 0, battlepass_xp DEFAULT 0,
    profile_hidden DEFAULT 1, curator, percent);
    INSERT INTO users(user_id,username) VALUES(1,'old'),(2,'new'),(3,'other');
    UPDATE users SET name='Test',status='PRO',total_earned=100,profit_count=1 WHERE user_id=1;
    CREATE TABLE profits(id,user_id,amount); INSERT INTO profits VALUES(7,1,100);
    CREATE TABLE community_profits(profit_id,user_id); INSERT INTO community_profits VALUES(7,1);
    CREATE TABLE withdrawals(user_id,status);
    CREATE TABLE tickets(user_id,username); INSERT INTO tickets VALUES(1,'old');
    CREATE TABLE chat_unlocks(user_id);
    CREATE TABLE curator_detach_requests(student_id,status);`);
  const {token} = transition(db,1,'new',null,100);
  return {db,token,run:(id,action,now=200) => transition(db,id,action,token,now)};
}

test('only original owner can finalize once for the bound recipient', t => {
  const {db,token,run} = fixture(t);
  assert.equal(parseInvite('/start move_' + token),token);
  assert.throws(() => run(1,'accept'));
  assert.throws(() => run(1,'confirm'));
  run(2,'accept');
  assert.throws(() => run(3,'accept'));
  assert.throws(() => run(2,'confirm'));
  assert.throws(() => run(3,'confirm'));
  run(1,'confirm');
  assert.throws(() => run(1,'confirm'));
  assert.equal(db.prepare('SELECT user_id FROM profits').get().user_id,2);
  assert.equal(db.prepare('SELECT user_id FROM community_profits').get().user_id,2);
  assert.equal(db.prepare('SELECT username FROM tickets').get().username,'new');
  assert.deepEqual(db.prepare('SELECT total_earned FROM users ORDER BY user_id').all().map(x=>x.total_earned),[0,100,0]);
});

test('expiry and cancellation invalidate the invitation', t => {
  const a = fixture(t);
  assert.throws(() => a.run(2,'accept',600100));
  const b = fixture(t);
  b.run(2,'accept');
  b.run(2,'cancel');
  assert.throws(() => b.run(1,'confirm'));
});

for (const sql of [
  "INSERT INTO withdrawals VALUES(1,'pending')",
  'UPDATE users SET balance=100 WHERE user_id=1',
  'UPDATE users SET battlepass_xp=1 WHERE user_id=2',
  "CREATE TRIGGER fail BEFORE UPDATE ON tickets BEGIN SELECT RAISE(ABORT,'failure'); END"
]) test('no partial transfer on ' + sql, t => {
  const {db,run} = fixture(t);
  run(2,'accept');
  db.exec(sql);
  assert.throws(() => run(1,'confirm'));
  assert.equal(db.prepare('SELECT user_id FROM profits').get().user_id,1);
  assert.equal(db.prepare('SELECT total_earned FROM users WHERE user_id=1').get().total_earned,100);
});
