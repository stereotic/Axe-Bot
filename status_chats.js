const db = require('./database');
const utils = require('./utils');

// Порядок статусов по возрастанию (см. STATUS_THRESHOLDS в utils.js)
const CHAT_STATUS_ORDER = ['NEW', 'PRO', 'MASTER', 'GOAT', 'GOLD', 'GG'];

// Ссылки открытых чатов (панель «Информация»)
const OPEN_CHAT_LINKS = {
  general: 'https://t.me/+IfB7hA8SPC1lODc6',
  profits: 'https://t.me/+euO9gzLMUMFhNmJi',
  news: 'https://t.me/+hycJ-0Zv4d4yOGRi',
  materials: 'https://t.me/+_ar-kJayFPExNmMy'
};
const PROFITS_APP_URL = process.env.BATTLEPASS_URL || 'https://axe.crystalcards.store';

// Закрытые чаты: разблокируются при достижении unlockStatus.
const STATUS_CHATS = [
  {
    key: 'newpro',
    label: 'PRO',
    unlockStatus: 'PRO',
    link: 'https://t.me/+_-RftIj7dlY4NGUy'
  },
  {
    key: 'mastergoat',
    label: 'MASTER-GOAT',
    unlockStatus: 'MASTER',
    link: 'https://t.me/+Mj1i5fFnJnk2Nzgy'
  },
  {
    key: 'goldgg',
    label: 'GOLD-GG',
    unlockStatus: 'GOLD',
    link: 'https://t.me/+gzMrBxBptsw5NWIy'
  }
];

const CONGRATS_EMOJI = { id: '5994502837327892086', fallback: '🎉' };
const PRO_BUTTON_EMOJI_ID = '5451849211425367548';
const MATERIALS_BUTTON_EMOJI_ID = '5451805523018033441';

const statusRank = (status) => CHAT_STATUS_ORDER.indexOf(status);

const isChatUnlocked = (status, chat) => {
  const r = statusRank(status);
  return r >= 0 && r >= statusRank(chat.unlockStatus);
};

const getChatByKey = (key) => STATUS_CHATS.find((c) => c.key === key);

const getStatus = (userId) => new Promise((resolve) => {
  db.get('SELECT total_earned FROM users WHERE user_id = ?', [userId], (err, user) => {
    resolve((!err && user) ? utils.getStatusByTotal(user.total_earned || 0) : 'NEW');
  });
});

// В панели показываем только PRO-чат: остальные уровни не рекламируем.
const buildChatButtons = (status) => {
  return STATUS_CHATS.filter((chat) => chat.key === 'newpro').map((chat) => {
    if (isChatUnlocked(status, chat)) {
      return { text: `${chat.label} чат`, icon_custom_emoji_id: PRO_BUTTON_EMOJI_ID, url: chat.link };
    }
    return { text: `${chat.label} чат`, icon_custom_emoji_id: PRO_BUTTON_EMOJI_ID, callback_data: `chat_locked_${chat.key}` };
  });
};

// Клавиатура панели «Информация»
const buildInfoKeyboard = (status) => ({
  inline_keyboard: [
    [{ text: 'Общий чат', url: OPEN_CHAT_LINKS.general }],
    buildChatButtons(status),
    [
      { text: 'Профиты', web_app: { url: PROFITS_APP_URL } },
      { text: 'Новости', url: OPEN_CHAT_LINKS.news }
    ],
    [{ text: 'Материалы', icon_custom_emoji_id: MATERIALS_BUTTON_EMOJI_ID, url: OPEN_CHAT_LINKS.materials }],
    [{ text: 'Меню', icon_custom_emoji_id: '5451767267744328949', callback_data: 'back_to_menu' }]
  ]
});

const buildInfoKeyboardForUser = async (userId) => {
  const status = await getStatus(userId);
  return buildInfoKeyboard(status);
};

// Отправляет воркеру уведомление о PRO-чате, когда он становится доступен.
// Один чат — одно уведомление за всё время (таблица chat_unlocks).
const sendPendingUnlocks = (bot, userId, status) => new Promise((resolve) => {
  db.all('SELECT chat_key FROM chat_unlocks WHERE user_id = ?', [userId], (err, rows) => {
    const sent = new Set((rows || []).map((r) => r.chat_key));
    const pending = STATUS_CHATS.filter((c) => c.key === 'newpro' && !sent.has(c.key) && isChatUnlocked(status, c));

    let i = 0;
    const next = () => {
      if (i >= pending.length) return resolve();
      const chat = pending[i++];
      bot.sendMessage(
        userId,
        `<b><tg-emoji emoji-id="${CONGRATS_EMOJI.id}">${CONGRATS_EMOJI.fallback}</tg-emoji> Поздравляем! Тебе доступен ${chat.label} чат.</b>`,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: 'Вступить в PRO чат', url: chat.link }]] }
        }
      ).catch(() => {}).finally(() => {
        db.run('INSERT OR IGNORE INTO chat_unlocks (user_id, chat_key) VALUES (?, ?)', [userId, chat.key], () => next());
      });
    };
    next();
  });
});

// Стартовая миграция: существующим воркерам с уже набранными статусами шлём уведомления
// по действующему статусу и всем пройденным ранее.
const migrateExistingWorkers = (bot) => {
  db.all('SELECT user_id, total_earned FROM users WHERE application_approved = 1', (err, users) => {
    if (err || !users) {
      console.error('Error loading users for chat migration:', err);
      return;
    }
    users.forEach((u) => sendPendingUnlocks(bot, u.user_id, utils.getStatusByTotal(u.total_earned || 0)));
  });
};

module.exports = {
  CHAT_STATUS_ORDER,
  STATUS_CHATS,
  OPEN_CHAT_LINKS,
  statusRank,
  isChatUnlocked,
  getChatByKey,
  getStatus,
  buildChatButtons,
  buildInfoKeyboard,
  buildInfoKeyboardForUser,
  sendPendingUnlocks,
  migrateExistingWorkers
};
