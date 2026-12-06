const test = require('node:test');
const assert = require('node:assert/strict');
const templates = require('../message_templates');
const { mentors } = require('../curators');

const visibleLength = (html) => html.replace(/<[^>]*>/g, '').length;

test('info keeps live totals and the supplied service links remain intact', () => {
  assert.match(templates.info(34360878, 3028), /34,360,878₽/);
  assert.match(templates.info(34360878, 3028), /3,028 шт/);
  assert.match(templates.bookmaker, /href="https:\/\/limebet\.top\/"/);
  assert.match(templates.exchange, /href="https:\/\/enixbit\.com\/"/);
});

test('profile shows the saved payout choice and escapes account fields', () => {
  const caption = templates.profile({
    username: 'worker', name: '<name>', payout_method: 'xrocket',
    total_earned: 1000, balance: 500, profit_count: 2
  }, 4, 'NEW');
  assert.match(caption, /XRocet/);
  assert.match(caption, /&lt;name&gt;/);
  assert.match(caption, /К выплате: 500₽/);
});

test('all photo captions fit Telegram’s 1024-character visible limit', () => {
  const captions = [
    templates.info(34360878, 3028), templates.bookmaker, templates.exchange,
    templates.profile({ username: 'worker', name: '#Mensory' }, 0, 'NEW'),
    templates.mentorCard(mentors[1], 148, '4 месяца')
  ];
  for (const caption of captions) assert.ok(visibleLength(caption) <= 1024, visibleLength(caption));
});
