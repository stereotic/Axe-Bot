const test = require('node:test');
const assert = require('node:assert/strict');
const templates = require('../message_templates');
const { mentors, getMentorByUsername, getMentorByCurrentUsername, getMentorByUser, displayCuratorUsername } = require('../curators');
const keyboards = require('../keyboards');

const visibleLength = (html) => html.replace(/<[^>]*>/g, '').length;

test('info keeps live totals and the supplied service links remain intact', () => {
  assert.match(templates.info(34360878, 3028), /34,360,878₽/);
  assert.match(templates.info(34360878, 3028), /3,028 шт/);
  assert.match(templates.bookmaker, /href="https:\/\/limebet\.top\/"/);
  assert.match(templates.exchange, /href="https:\/\/enixbit\.com\/"/);
  assert.match(templates.info(34360878, 3028), /emoji-id="5415994480840979316"/);
  assert.match(templates.info(34360878, 3028), /emoji-id="5228747861084123812"/);
});

test('menu keeps information at the bottom and uses its custom emoji', () => {
  const rows = keyboards.menu.inline_keyboard;
  assert.deepEqual(rows.at(-1), [{
    text: 'Информация', icon_custom_emoji_id: '5451737714074364923', callback_data: 'information'
  }]);
  assert.ok(!rows.flat().some((button) => /AXE SMS|AXE DICE|AXE Poker/i.test(button.text)));
  assert.equal(rows.flat().find((button) => button.text === 'Букмекер').icon_custom_emoji_id, '5228747861084123812');
  assert.equal(rows.flat().find((button) => button.text === 'Биржа').icon_custom_emoji_id, '5415994480840979316');
});

test('old curator records display the new tag without authorizing the old username', () => {
  assert.equal(mentors[1].username, 'arach_axe');
  assert.equal(getMentorByUsername('Arachnophobia_AXE'), mentors[1]);
  assert.equal(displayCuratorUsername('Arachnophobia_AXE'), 'arach_axe');
  assert.equal(getMentorByCurrentUsername('Arachnophobia_AXE'), null);
  assert.equal(getMentorByCurrentUsername('arach_axe'), mentors[1]);
});

test('curator panel belongs to the bound Telegram ID', () => {
  assert.equal(mentors[1].userId, 8247581610);
  assert.equal(mentors[1].percent, 20);
  assert.equal(getMentorByUser(8247581610, undefined), mentors[1]);
  assert.equal(getMentorByUser(123456789, 'arach_axe'), null);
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
