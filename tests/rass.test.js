const test = require('node:test');
const assert = require('node:assert/strict');
const { hmToMinutes, slotDelayLimit, htmlToPlainText, repairTelegramHtml, sendBroadcastContentReliable } = require('../rass');

test('scheduled copies preserve original formatting and custom emoji at 13:00 and 19:00', async () => {
  const calls = [];
  const bot = {
    copyMessage: async (...args) => { calls.push(args); return { message_id: 42 }; },
    sendMessage: () => { throw new Error('HTML reconstruction must not run'); }
  };
  for (const time of ['13:00', '19:00']) {
    await sendBroadcastContentReliable(bot, -100200, {
      time,
      content_type: 'text',
      text: '<b>AXE <tg-emoji emoji-id="123">⚡</tg-emoji></b>',
      source_chat_id: '123456',
      source_message_id: 17
    });
  }
  assert.deepEqual(calls, [[-100200, '123456', 17], [-100200, '123456', 17]]);
});

test('scheduled text survives a bot migration when the old source message cannot be copied', async () => {
  const sent = [];
  const bot = {
    copyMessage: async () => { throw new Error('Bad Request: message to copy not found'); },
    sendMessage: async (chatId, text, options) => { sent.push({ chatId, text, options }); }
  };
  await sendBroadcastContentReliable(bot, -100200, {
    time: '13:00', content_type: 'text', text: '<b>Saved message</b>',
    source_chat_id: '123456', source_message_id: 17
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, -100200);
  assert.equal(sent[0].text, '<b>Saved message</b>');
  assert.equal(sent[0].options.parse_mode, 'HTML');
});

test('scheduled media reports an inaccessible old source instead of silently sending text', async () => {
  const bot = {
    copyMessage: async () => { throw new Error('Bad Request: message to copy not found'); },
    sendPhoto: async () => { throw new Error('Should reattach media'); }
  };
  await assert.rejects(sendBroadcastContentReliable(bot, -100200, {
    time: '19:00', content_type: 'photo', text: '<b>Saved caption</b>',
    source_chat_id: '123456', source_message_id: 17
  }), /message to copy not found/);
});

test('hmToMinutes converts configured broadcast times', () => {
  assert.equal(hmToMinutes('00:00'), 0);
  assert.equal(hmToMinutes('13:00'), 780);
  assert.equal(hmToMinutes('19:00'), 1140);
});

test('catch-up window remains open until the next schedule slot', () => {
  assert.equal(slotDelayLimit('13:00'), 179);
  assert.equal(slotDelayLimit('19:00'), 119);
  assert.equal(slotDelayLimit('21:00'), 179);
  assert.equal(slotDelayLimit('00:00'), 419);
});

test('htmlToPlainText preserves visible caption content', () => {
  assert.equal(
    htmlToPlainText('<b>AXE <tg-emoji emoji-id="123">⚡</tg-emoji></b><br>&lt;19:00&gt; &amp; ready'),
    'AXE ⚡\n<19:00> & ready'
  );
});

test('repairTelegramHtml fixes formatting that crosses a custom emoji', () => {
  assert.equal(
    repairTelegramHtml('<b>Внимание <tg-emoji emoji-id="123">🚨</b></tg-emoji> розыск!</b>'),
    '<b>Внимание <tg-emoji emoji-id="123">🚨</tg-emoji></b> розыск!'
  );
});

test('repairTelegramHtml reopens ordinary formatting after crossed tags', () => {
  assert.equal(
    repairTelegramHtml('<b>bold <i>both</b> italic</i>'),
    '<b>bold <i>both</i></b><i> italic</i>'
  );
});
