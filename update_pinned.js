const db = require('./database');
const { topExclusionWhere } = require('./utils');
const fs = require('fs');
const path = require('path');

// URL мини-аппа AXE PASS из .env. Кэш 30с: перезапущенный туннель подхватывается,
// но .env не читается с диска при каждом обновлении закрепа.
const BATTLEPASS_CACHE_TTL = 30000;
let battlePassCache = { url: null, at: 0 };

function getBattlePassUrl() {
  const now = Date.now();
  if (battlePassCache.url !== null && now - battlePassCache.at < BATTLEPASS_CACHE_TTL) {
    return battlePassCache.url;
  }

  try {
    const env = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    const m = env.match(/^BATTLEPASS_URL=(.*)$/m);
    let url = '';
    if (m && /^https:\/\//.test(m[1].trim())) url = m[1].trim();
    battlePassCache = { url, at: now };
    return url;
  } catch (e) { /* .env нет — пункт без ссылки */ }
  battlePassCache = { url: '', at: now };
  return '';
}

let axePassCache = { url: null, at: 0 };
function getAxePassUrl() {
  const now = Date.now();
  if (axePassCache.url !== null && now - axePassCache.at < BATTLEPASS_CACHE_TTL) {
    return axePassCache.url;
  }
  let url = process.env.AXE_PASS_URL || '';
  if (url && !/^https:\/\//.test(url)) url = '';
  axePassCache = { url, at: now };
  return url;
}

const pinnedMessageIds = new Map();
const pendingUpdates = new Map();
const configuredChatId = () => String(process.env.GENERAL_CHAT_ID || '-1003986505552');
const pinnedKey = (chatId) => `pinned_message_id:${chatId}`;

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function savePinnedMessageId(messageId, chatId = configuredChatId()) {
  pinnedMessageIds.set(String(chatId), messageId);
  // Закреп задан в .env: для обновления сообщения запись в БД не нужна.
  if (String(chatId) === configuredChatId() && Number(process.env.PINNED_MESSAGE_ID) === messageId) return;
  await dbRun('INSERT OR REPLACE INTO stats (key, value) VALUES (?, ?)', [pinnedKey(chatId), String(messageId)])
    .catch((err) => console.error('Error saving pinned message ID:', err));
}

async function loadPinnedMessageId(chatId = configuredChatId()) {
  try {
    const configuredId = String(chatId) === configuredChatId() ? Number(process.env.PINNED_MESSAGE_ID) : 0;
    const row = configuredId ? null : await dbGet('SELECT value FROM stats WHERE key = ?', [pinnedKey(chatId)]);
    const messageId = configuredId || Number(row?.value);
    if (Number.isSafeInteger(messageId) && messageId > 0) pinnedMessageIds.set(String(chatId), messageId);
    console.log('📌 Загружен ID закрепленного сообщения:', chatId, pinnedMessageIds.get(String(chatId)));
  } catch (error) {
    console.error('Error loading pinned message ID:', error);
  }
}

async function findCurrentPinnedMessageId(bot, chatId) {
  try {
    const chat = await bot.getChat(chatId);
    const currentPinnedId = chat?.pinned_message?.message_id;

    const me = bot.options?.username || process.env.BOT_USERNAME;
    if (currentPinnedId && chat.pinned_message.from?.is_bot &&
        chat.pinned_message.from?.username?.toLowerCase() === me?.replace(/^@/, '').toLowerCase()) {
      await savePinnedMessageId(currentPinnedId, chatId);
      console.log('📌 Использую текущий закреп из чата:', currentPinnedId);
      return currentPinnedId;
    }
  } catch (error) {
    console.error('Error getting current pinned message:', error.message);
  }

  return null;
}

async function getUsdRate() {
  try {
    const saved = await dbGet('SELECT value FROM stats WHERE key = ?', ['usd_rate']);
    const manualRate = Number(saved?.value);
    if (Number.isFinite(manualRate) && manualRate > 0) return manualRate;

    const response = await fetch('https://api.exchangerate-api.com/v4/latest/USD');
    const data = await response.json();
    return Math.round(data.rates.RUB);
  } catch (error) {
    console.error('Error fetching USD rate:', error);
    return 0;
  }
}

function moscowDay() {
  return new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
}

function dailyBounds(day = moscowDay()) {
  const dayStart = new Date(day + 'T00:00:00+03:00');
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const startStr = dayStart.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
  const endStr = dayEnd.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');

  return [startStr, endStr];
}

async function dailyBalance(bounds) {
  const row = await dbGet(`
    SELECT COALESCE(SUM(p.amount), 0) AS daily_total
    FROM profits p JOIN users u ON u.user_id = p.user_id
    WHERE p.created_at >= ? AND p.created_at < ?
      AND ${topExclusionWhere('u')}
  `, bounds);
  return Number(row.daily_total);
}

async function getDailyStats(day) {
  const [startStr, endStr] = dailyBounds(day);
  const dailyTotal = await dailyBalance([startStr, endStr]);

  const topWorker = await dbGet(`
    SELECT u.user_id, u.username, u.name, SUM(p.amount) AS total_earned
    FROM users u
    JOIN profits p ON u.user_id = p.user_id
    WHERE p.created_at >= ? AND p.created_at < ?
      AND ${topExclusionWhere('u')}
    GROUP BY u.user_id
    HAVING total_earned > 0
    ORDER BY total_earned DESC
    LIMIT 1
  `, [startStr, endStr]);

  return {
    dailyTotal,
    topWorker
  };
}

const EXCLUDED_NAMES = ['#sss', '#Testovhik', '#тестик', 'тестик', '#testovhik', 'testovhik'];
const EXCLUDED_USERNAMES = ['sss'];

async function createPinnedMessageText(day = moscowDay()) {
  const excludedNameList = EXCLUDED_NAMES.map(n => `'${n.replace(/'/g, "''")}'`).join(',');
  const excludedUserList = EXCLUDED_USERNAMES.map(n => `'${n.replace(/'/g, "''")}'`).join(',');
  const balanceRow = await dbGet(`SELECT SUM(amount) as total FROM profits p JOIN users u ON p.user_id = u.user_id WHERE LOWER(TRIM(COALESCE(u.name, ''))) NOT IN (${excludedNameList}) AND LOWER(TRIM(COALESCE(u.username, ''))) NOT IN (${excludedUserList})`);
  const projectBalance = parseInt(balanceRow?.total || '0', 10);
  const { dailyTotal, topWorker } = await getDailyStats(day);

  const usdRate = await getUsdRate();
  const botUsername = (process.env.BOT_USERNAME || 'Dezik_xBOT').replace(/^@/, '');
  const topWorkerName = topWorker && Number(topWorker.total_earned) > 0
    ? (topWorker.name && topWorker.name !== '#' ? topWorker.name : `#${topWorker.username || topWorker.user_id}`)
    : '';
  const topWorkerLink = topWorker && Number(topWorker.total_earned) > 0
    ? `https://t.me/${botUsername}?start=profile_${topWorker.user_id}`
    : '';
  const topWorkerAmount = topWorker && Number(topWorker.total_earned) > 0
    ? Number(topWorker.total_earned).toLocaleString('ru-RU')
    : '0';

  const topWorkerLine = topWorker && Number(topWorker.total_earned) > 0
    ? `<tg-emoji emoji-id="5447351568917636032">🌶</tg-emoji><b>ТОП 1 ЗА СУТКИ</b> - <a href="${topWorkerLink}"><b>${String(topWorkerName).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</b></a> - ${topWorkerAmount}₽`
    : `<tg-emoji emoji-id="5447351568917636032">🌶</tg-emoji><b>ТОП 1 ЗА СУТКИ</b> -`;

  const battlePassUrl = getBattlePassUrl();
  const axePassUrl = getAxePassUrl();

  return `<tg-emoji emoji-id="5445088267181531740">🪓</tg-emoji><b>AXE TEAM</b><tg-emoji emoji-id="5445088267181531740">🪓</tg-emoji>

<tg-emoji emoji-id="5445152270784178138">💰</tg-emoji><b>Касса проекта -</b> ${projectBalance.toLocaleString('ru-RU')}₽
<tg-emoji emoji-id="5445164597340316440">📊</tg-emoji><b>Касса за сутки -</b> ${dailyTotal.toLocaleString('ru-RU')}₽
<tg-emoji emoji-id="5445368135840475106">💵</tg-emoji><b>Курс USD/RUB:</b> ${usdRate}₽

${topWorkerLine}

<tg-emoji emoji-id="5445361044849467275">🏗️</tg-emoji><b>Инфраструктура</b>
┣<b>Основной бот -</b> <a href="https://t.me/${botUsername}"><b>ССЫЛКА</b></a>
┣<b>Feedback -</b> <a href="https://t.me/FeedbackAXEbot"><b>ССЫЛКА</b></a>
┣<b>Материалы -</b> <a href="https://t.me/+_ar-kJayFPExNmMy"><b>ССЫЛКА</b></a>
┣<b>Профиты -</b> <a href="https://axe.crystalcards.store/?v=2"><b>ОТКРЫТЬ</b></a>
┣<b>AXE PASS -</b> <a href="https://axe.crystalcards.store/pass"><b>ОТКРЫТЬ</b></a>
┣<b>AXE NEWS -</b> <a href="https://t.me/+hycJ-0Zv4d4yOGRi"><b>ССЫЛКА</b></a>
┣<b>AXE SPAM -</b> <a href="https://t.me/Axe_spm_xBOT"><b>ССЫЛКА</b></a>
┣<b>AXE SMS -</b> <a href="https://t.me/AXE_SMS_xBot"><b>ССЫЛКА</b></a>
┣<b>AXE PROXI -</b> <a href="https://t.me/AxeProxyrobot"><b>ССЫЛКА</b></a>
┣<b>AXE VPN -</b> <a href="https://t.me/AXE_VPNxBot"><b>ССЫЛКА</b></a>
┣<b>AXE DICE -</b> <a href="https://t.me/AXE_DICE_xBot"><b>ССЫЛКА</b></a>
┗<b>AXE Poker Project -</b> <a href="https://t.me/AXE_PokerProject_xBot"><b>ССЫЛКА</b></a>

<tg-emoji emoji-id="5445080531945432925">⌨️</tg-emoji><b>Команды чата</b>
┣<b>Топ -</b> <b>/top</b>
┣<b>Профиль -</b> <b>/me</b>
┣<b>Администрация -</b> <b>/staff</b>
┣<b>Материалы -</b> <b>/materials</b>
┗<b>Актуальный реквизит -</b> <b>/card</b>

<tg-emoji emoji-id="5447245070908564837">🎁</tg-emoji><b>Активные бонусы</b>
<b>1.</b> #AXE в нике аккаунта +3% к выплате профита.
<b>2.</b> Топ 1 суток +5% к выплате профита
<b>3.</b> <tg-emoji emoji-id="5449873797052148929">🎟</tg-emoji><a href="${battlePassUrl || 'https://axe.crystalcards.store/pass'}"><b>AXE PASS</b></a><tg-emoji emoji-id="5449873797052148929">🎟</tg-emoji>

<tg-emoji emoji-id="5445101435551261855">⚡️</tg-emoji><a href="https://t.me/boost?c=${configuredChatId().replace(/^-100/, '')}"><b>BOOST CHAT</b></a>

<b>AXE TEAM</b> - "Все великие достижения требовали времени."`;
}

async function editPinnedMessage(bot, chatId, messageId, messageText) {
  const options = {
    chat_id: chatId,
    message_id: messageId,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  try {
    await bot.editMessageText(messageText, options);
  } catch (error) {
    if (!isCustomEmojiParseError(error)) throw error;
    console.warn('Pinned message HTML custom emoji rejected; retrying with entities');
    try {
      const { text, entities } = pinnedHtmlToEntities(messageText);
      await bot.editMessageText(text, {
        chat_id: chatId, message_id: messageId, disable_web_page_preview: true, entities
      });
    } catch (entitiesError) {
      if (String(entitiesError?.message || '').includes('message is not modified')) return;
      console.error('Pinned message entities rejected:', entitiesError.message);
      await bot.editMessageText(stripCustomEmojiTags(messageText), options);
    }
  }
}

async function createPinnedMessage(bot, chatId, messageText) {
  const options = {
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  let sentMessage;
  try {
    sentMessage = await bot.sendMessage(chatId, messageText, options);
  } catch (error) {
    if (!isCustomEmojiParseError(error)) throw error;
    console.warn('Pinned message HTML custom emoji rejected; retrying with entities');
    try {
      const { text, entities } = pinnedHtmlToEntities(messageText);
      sentMessage = await bot.sendMessage(chatId, text, { disable_web_page_preview: true, entities });
    } catch (entitiesError) {
      console.error('Pinned message entities rejected:', entitiesError.message);
      sentMessage = await bot.sendMessage(chatId, stripCustomEmojiTags(messageText), options);
    }
  }

  return sentMessage.message_id;
}

async function finishRotation(bot, chatId, state, persist) {
  if (state.pending) {
    await bot.pinChatMessage(chatId, state.id, { disable_notification: true });
    await savePinnedMessageId(state.id, chatId);
    state.pending = false;
    await persist(state);
  }
  if (state.old && state.old !== state.id) {
    try {
      await bot.unpinChatMessage(chatId, { message_id: state.old });
    } catch (error) {
      if (!/message to unpin not found|message is not pinned|message not found/i.test(error.message)) throw error;
    }
    delete state.old;
    await persist(state);
  }
}

function isCustomEmojiParseError(error) {
  return /can't parse entities:.*tg-emoji/i.test(String(error?.message || ''));
}

function stripCustomEmojiTags(html) {
  return String(html).replace(/<\/?tg-emoji\b[^>]*>/gi, '');
}

function pinnedHtmlToEntities(html) {
  const source = String(html);
  const token = /<(\/)?(tg-emoji|b|a)\b([^>]*)>/gi;
  const decode = (value) => value.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({
    amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'"
  })[name]);
  const entities = [];
  const open = [];
  let text = '';
  let cursor = 0;
  for (const match of source.matchAll(token)) {
    text += decode(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const item = open.pop();
      if (!item || item.tag !== tag) throw new Error(`Unbalanced pinned markup: ${tag}`);
      item.entity.length = text.length - item.entity.offset;
      if (item.entity.length > 0) entities.push(item.entity);
      continue;
    }
    const entity = { type: tag === 'b' ? 'bold' : tag === 'a' ? 'text_link' : 'custom_emoji', offset: text.length };
    if (tag === 'a') {
      const href = match[3].match(/\bhref="([^"]*)"/i);
      if (!href) throw new Error('Pinned link is missing href');
      entity.url = decode(href[1]);
    }
    if (tag === 'tg-emoji') {
      const emojiId = match[3].match(/\bemoji-id="(\d+)"/i);
      if (!emojiId) throw new Error('Pinned custom emoji is missing ID');
      entity.custom_emoji_id = emojiId[1];
    }
    open.push({ tag, entity });
  }
  text += decode(source.slice(cursor));
  if (open.length) throw new Error('Unclosed pinned markup');
  entities.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return { text, entities };
}

function updatePinnedMessage(bot, chatId = configuredChatId()) {
  const key = String(chatId);
  if (pendingUpdates.has(key)) return pendingUpdates.get(key);
  const update = updatePinnedMessageInner(bot, key).finally(() => pendingUpdates.delete(key));
  pendingUpdates.set(key, update);
  return update;
}

async function updatePinnedMessageInner(bot, GENERAL_CHAT_ID) {
  try {
    if (!pinnedMessageIds.has(String(GENERAL_CHAT_ID))) await loadPinnedMessageId(GENERAL_CHAT_ID);
    const key = 'daily_pin:' + GENERAL_CHAT_ID;
    const persist = state => dbRun('INSERT OR REPLACE INTO stats (key, value) VALUES (?, ?)', [key, JSON.stringify(state)]);
    const row = await dbGet('SELECT value FROM stats WHERE key = ?', [key]);
    const state = row && JSON.parse(row.value);
    if (state) await finishRotation(bot, GENERAL_CHAT_ID, state, persist);
    const day = moscowDay();
    const messageText = await createPinnedMessageText(day);
    const targetPinnedId = state?.id || pinnedMessageIds.get(String(GENERAL_CHAT_ID)) || await findCurrentPinnedMessageId(bot, GENERAL_CHAT_ID);
    async function rotate(old) {
      const id = await createPinnedMessage(bot, GENERAL_CHAT_ID, messageText);
      const next = { day, id, old, pending: true };
      await persist(next);
      await finishRotation(bot, GENERAL_CHAT_ID, next, persist);
      console.log('✅ Новый закреп за', day, id);
    }
    if (state && state.day !== day) return await rotate(state.id);
    if (!state && targetPinnedId) await persist({ day, id: targetPinnedId });

    if (targetPinnedId) {
      try {
        await editPinnedMessage(bot, GENERAL_CHAT_ID, targetPinnedId, messageText);
        await savePinnedMessageId(targetPinnedId, GENERAL_CHAT_ID);
        console.log('✅ Закрепленное сообщение обновлено:', targetPinnedId);
        return;
      } catch (error) {
        if (error.message.includes('message is not modified')) {
          console.log('ℹ️ Закрепленное сообщение не изменилось');
          return;
        }

        const isMissing = error.message.includes('message to edit not found') ||
          error.message.includes('message not found') ||
          error.message.includes("message can't be edited") ||
          error.message.includes('message author required');
        if (!isMissing) {
          console.error('❌ Ошибка редактирования закрепа:', error.message);
          return;
        }
      }
    }

    const currentPinnedId = await findCurrentPinnedMessageId(bot, GENERAL_CHAT_ID);
    if (currentPinnedId && currentPinnedId !== targetPinnedId) {
      await editPinnedMessage(bot, GENERAL_CHAT_ID, currentPinnedId, messageText);
      await persist({ day, id: currentPinnedId });
      console.log('✅ Текущий закреп найден и обновлен:', currentPinnedId);
      return;
    }

    await rotate(null);
  } catch (error) {
    console.error('❌ Критическая ошибка в updatePinnedMessage:', error);
  }
}

module.exports = {
  dailyBounds,
  dailyBalance,
  loadPinnedMessageId,
  updatePinnedMessage,
  getUsdRate,
  stripCustomEmojiTags,
  pinnedHtmlToEntities
};
