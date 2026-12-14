const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBroadcastAudience, selectBroadcastRecipients } = require('../broadcast_audience');

test('broadcast command selects the intended audience without falling back on a typo', () => {
  assert.equal(parseBroadcastAudience('/broadcast'), 'all');
  assert.equal(parseBroadcastAudience('/broadcast pro'), 'pro');
  assert.equal(parseBroadcastAudience('/broadcast@Dezik_xBOT PRO'), 'pro');
  assert.equal(parseBroadcastAudience('/broadcast master'), null);
});

test('PRO broadcast includes higher statuses and excludes NEW and synthetic accounts', () => {
  const users = [
    { user_id: 1, total_earned: 29999 },
    { user_id: 2, total_earned: 30000 },
    { user_id: 3, total_earned: 1000000 },
    { user_id: 900000000001, total_earned: 5000000 }
  ];
  assert.deepEqual(selectBroadcastRecipients(users, 'pro', 900000000000).map((u) => u.user_id), [2, 3]);
  assert.deepEqual(selectBroadcastRecipients(users, 'all', 900000000000), users);
});
