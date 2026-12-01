const test = require('node:test');
const assert = require('node:assert/strict');
const { retryTelegramTls } = require('../telegram_proxy');

test('retries a connection closed before TLS and returns the successful send', async () => {
  let attempts = 0;
  const result = await retryTelegramTls(() => {
    attempts++;
    if (attempts === 1) return Promise.reject(new Error('Client network socket disconnected before secure TLS connection was established'));
    return Promise.resolve({ message_id: 17 });
  });
  assert.equal(attempts, 2);
  assert.equal(result.message_id, 17);
});

test('does not retry a Telegram API rejection', async () => {
  let attempts = 0;
  await assert.rejects(retryTelegramTls(() => {
    attempts++;
    return Promise.reject(new Error('ETELEGRAM: 400 Bad Request'));
  }), /400 Bad Request/);
  assert.equal(attempts, 1);
});
