const test = require('node:test');
const assert = require('node:assert/strict');
const { parseModerationCommand } = require('../moderation');

test('reply mute treats words as the reason and keeps the default duration', () => {
  assert.deepEqual(parseModerationCommand('/mute оск', 'mute', 123), {
    targetUserId: 123, minutes: 60, reason: 'оск'
  });
  assert.deepEqual(parseModerationCommand('/mute 30 спам ссылками', 'mute', 123), {
    targetUserId: 123, minutes: 30, reason: 'спам ссылками'
  });
});

test('mute by ID and ban by reply target the intended member', () => {
  assert.deepEqual(parseModerationCommand('/mute 987654321 15 оскорбление', 'mute'), {
    targetUserId: 987654321, minutes: 15, reason: 'оскорбление'
  });
  assert.deepEqual(parseModerationCommand('/ban нарушение правил', 'ban', 123), {
    targetUserId: 123, minutes: 60, reason: 'нарушение правил'
  });
  assert.deepEqual(parseModerationCommand('/mute оск', 'mute'), { error: 'target' });
  assert.deepEqual(parseModerationCommand('/mute 987654321 0 оск', 'mute'), { error: 'duration' });
});
