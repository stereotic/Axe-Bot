require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const { telegramRequestOptions, retryTelegramTls } = require('./telegram_proxy');
const db = require('./database');
const keyboards = require('./keyboards');
const utils = require('./utils');
const cardSystem = require('./card_system');
const { setupCardHandlers } = require('./card_handlers');
const { setupCardViewHandlers, startCardRequestInPrivate, startCardCheckInPrivate } = require('./card_view_handlers');
const { setupCardRequestHandlers } = require('./card_request_handlers');
const { setupCheckHandlers } = require('./check_handlers');
const { setupProfitSystem } = require('./profit_system');
const fs = require('fs');
const path = require('path');
const os = require('os');
const profileBanner = require('./profile_banner');
const messageTemplates = require('./message_templates');
const { loadPinnedMessageId, updatePinnedMessage, dailyBounds, dailyBalance } = require('./update_pinned');
const { setupRassSystem, isRassEditing, cancelRassEdit } = require('./rass');
const { startBattlePassServer } = require('./battlepass_server');
const battlepass = require('./battlepass');
const statusChats = require('./status_chats');
const { setupEpicbetProfits } = require('./epicbet_profits');
const guard = require('./guard');
const perf = require('./perf');
const { parseProfitText, parseProfitMention, parseProfitCommand } = require('./profit_parser');
const { parseModerationCommand } = require('./moderation');
const { parseBroadcastAudience, selectBroadcastRecipients } = require('./broadcast_audience');
const { acquire: acquireSingleInstance } = require('./single_instance');
const { mentors, getMentorByIndex, getMentorByUsername, getMentorByUser, mentorUsernames, isMentorUsername, displayCuratorUsername, resolveMentorChatId, notifyCuratorOfProfit } = require('./curators');
const { setupAutoProfits, cancelAutoFlow, AUTO_USER_ID_BASE } = require('./auto_profits');
const { sendPrizeNotifications } = require('./prize_notifications');
const referrals = require('./referrals');

// Короткий текст, если нет картинки для меню (пустой sendMessage/caption Telegram отклоняет).
const MENU_PANEL_FALLBACK = 'Выбери раздел:';

const token = process.env.BOT_TOKEN;
const adminIds = [...new Set([
  ...(process.env.ADMIN_IDS || '').split(',').map(id => Number(id.trim())).filter(Number.isSafeInteger),
  7584815541
])];
const moderationIds = new Set([...adminIds, 7584815541, 8247581610, 7800697491, 8293107441]);
const PAYOUT_ADMIN_IDS = [6383039210, 7800697491, 7584815541]; // ID для получения заявок на выплату

// ID каналов для profit system
const ACCOUNTING_CHAT_ID = '-1003606797013'; // Бухгалтерия
const CASH_CHANNEL_ID = '-1003924744333'; // Общая касса (https://t.me/+euO9gzLMUMFhNmJi)
const GENERAL_CHAT_ID = String(process.env.GENERAL_CHAT_ID || '-1003986505552'); // Общий чат

const GROOMING_COMMUNITY = {
  key: 'grooming',
  title: 'GROOMING COMMUNITY',
  creatorId: 7032488691,
  creatorUsername: '@symphonik_AXE',
  createdAt: '05.09.2026',
  chatUrl: 'https://t.me/+EcTOSMKQH9thNTQy'
};
// Чат модерации заявок в GROOMING COMMUNITY.
const GROOMING_APPLICATIONS_CHAT_ID = '-1004330111419';
const GROOMING_DECISION_ADMIN_IDS = new Set([GROOMING_COMMUNITY.creatorId, ...adminIds]);

// Временное хранилище для данных профита
const profitData = {};
global.profitData = profitData;

// Данные куратора (см. ./curators)

// Полные месяцы с даты найма (ДД.ММ.ГГГГ)
function calcMonthsOnPosition(hiredAt) {
  if (!hiredAt) return 0;
  const [d, m, y] = String(hiredAt).split('.').map(Number);
  if (!d || !m || !y) return 0;
  const hired = new Date(y, m - 1, d);
  const now = new Date();
  let months = (now.getFullYear() - hired.getFullYear()) * 12 + (now.getMonth() - hired.getMonth());
  if (now.getDate() < hired.getDate()) months -= 1;
  return Math.max(0, months);
}

function monthsLabel(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} месяц`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} месяца`;
  return `${n} месяцев`;
}

// Временное хранилище для заявок
const applicationData = {};

// Временное хранилище для режима рассылки
const broadcastMode = {};

// Хранилище для админ-удаления профитов
const profitDeleteState = {};

// ID каналов для проверки подписки
const REQUIRED_CHAT_ID = GENERAL_CHAT_ID; // AXE | CHAT (https://t.me/+IfB7hA8SPC1lODc6)
const REQUIRED_CHANNEL_ID = '-1005861990145'; // AXE | NEWS (https://t.me/+hycJ-0Zv4d4yOGRi)

const telegramProxy = process.env.TELEGRAM_PROXY?.trim();
const botOptions = {
  polling: {
    interval: 2000,
    autoStart: true,
    params: {
      timeout: 30
    }
  }
};
if (telegramProxy) {
  botOptions.request = telegramRequestOptions(telegramProxy);
  console.log(`🌐 Telegram API через прокси: ${new URL(telegramProxy).host}`);
}

// Защита от нескольких запущенных экземпляров с одним BOT_TOKEN.
const instanceLock = acquireSingleInstance();
if (!instanceLock.ok) {
  console.error('🛑 ' + instanceLock.message);
  process.exit(1);
}

const bot = new TelegramBot(token, botOptions);

// Telegram callback query живёт недолго. Поздний ответ (двойной клик, очередь,
// сетевой retry) возвращает 400 и не должен превращаться в рестарт всего бота.
const answerCallbackQuery = bot.answerCallbackQuery.bind(bot);
bot.answerCallbackQuery = (...args) => answerCallbackQuery(...args).catch(error => {
  const message = error && error.message ? error.message : String(error);
  if (!message.includes('query is too old') && !message.includes('query ID is invalid')) {
    console.error('[callback] answer failed:', message);
  }
  return null;
});

// Кэш file_id статичных картинок меню: первая отправка грузит файл,
// последующие — пересылают по file_id без повторной загрузки на сервер Telegram.
// Сухранём на диск: file_id глобальны для бота, а правка меню на месте (editMessageMedia)
// требует file_id — значит кэш должен переживать рестарт.
const botId = String(token || '').split(':', 1)[0].replace(/[^0-9]/g, '');
const PHOTO_CACHE_FILE = path.join(__dirname, `.photo_file_id_cache_v2_${botId}.json`);

function loadPhotoCache() {
  try {
    if (fs.existsSync(PHOTO_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(PHOTO_CACHE_FILE, 'utf8'));
      if (data && typeof data === 'object') return new Map(Object.entries(data));
    }
  } catch (err) {
    console.error('Photo cache load failed:', err);
  }
  return new Map();
}

function savePhotoCache() {
  try {
    fs.writeFileSync(PHOTO_CACHE_FILE, JSON.stringify(Object.fromEntries(photoFileIdCache)), 'utf8');
  } catch (err) {
    console.error('Photo cache save failed:', err);
  }
}

const photoFileIdCache = loadPhotoCache();
const MENU_VIDEO_DIMENSIONS = { width: 2560, height: 1440 };

function videoCacheKey(videoPath) {
  const { size, mtimeMs } = fs.statSync(videoPath);
  return `${videoPath}:${size}:${mtimeMs}`;
}

async function sendMenuPhoto(chatId, imagePath, extra = {}) {
  const cachedFileId = photoFileIdCache.get(imagePath);
  if (cachedFileId) {
    return bot.sendPhoto(chatId, cachedFileId, extra);
  }

  const sent = await bot.sendPhoto(chatId, imagePath, extra);
  try {
    const photos = sent && sent.photo;
    if (photos && photos.length) {
      photoFileIdCache.set(imagePath, photos[photos.length - 1].file_id);
      savePhotoCache();
    }
  } catch (_) { /* кэш не критичен */ }
  return sent;
}

async function sendMenuVideo(chatId, videoPath, extra = {}) {
  const cacheKey = videoCacheKey(videoPath);
  const cachedFileId = photoFileIdCache.get(cacheKey);
  const sent = await bot.sendVideo(chatId, cachedFileId || videoPath, {
    ...MENU_VIDEO_DIMENSIONS,
    supports_streaming: true,
    ...extra
  });
  if (!cachedFileId && sent?.video?.file_id) {
    photoFileIdCache.set(cacheKey, sent.video.file_id);
    savePhotoCache();
  }
  return sent;
}

// Подключаем обработчики системы реквизитов
setupCardHandlers(bot, adminIds, GENERAL_CHAT_ID, ACCOUNTING_CHAT_ID, CASH_CHANNEL_ID);
setupCardViewHandlers(bot);
setupCardRequestHandlers(bot, adminIds);
setupCheckHandlers(bot, adminIds, GENERAL_CHAT_ID, ACCOUNTING_CHAT_ID, CASH_CHANNEL_ID);
setupProfitSystem(bot, adminIds);
setupRassSystem(bot, adminIds);
setupAutoProfits(bot, adminIds);
setupEpicbetProfits(bot, adminIds);
// В production mini app запускается отдельным PM2-процессом. Так перезапуск
// Telegram polling не роняет AXE Pass и ленту профитов. Для старого/local
// запуска поведение остаётся прежним, пока BATTLEPASS_EMBEDDED явно не равно 0.
if (process.env.BATTLEPASS_EMBEDDED !== '0') {
  startBattlePassServer();
}
statusChats.migrateExistingWorkers(bot);
backfillReferralBlocked(bot);
logRefProfitSource();

// Устанавливаем меню команд бота
bot.setMyCommands([
  { command: 'me', description: 'Мой профиль' },
  { command: 'staff', description: 'Состав администрации' },
  { command: 'materials', description: 'Обучающие материалы' },
  { command: 'top', description: 'Топ воркеров за все время' },
  { command: 'card', description: 'Актуальные реквизиты' }
]).then(() => {
  console.log('✅ Меню команд установлено');
}).catch((err) => {
  console.error('❌ Ошибка установки меню команд:', err);
});

// Обработка ошибок polling
bot.on('polling_error', (error) => {
  const msg = error.message || String(error);
  console.error('Polling error:', error.code, msg);
  if (msg.includes('ETIMEDOUT') || msg.includes('ECONNRESET') || msg.includes('ECONNREFUSED')) {
    console.error(
      '⚠️ Нет связи с api.telegram.org. Бот не получает /start и не может отвечать.\n' +
        '   • Включи VPN или укажи TELEGRAM_PROXY в .env (например http://127.0.0.1:7890)\n' +
        '   • Не запускай локально бота, если он уже работает на сервере с тем же BOT_TOKEN'
    );
  }
});

// Обработка общих ошибок
bot.on('error', (error) => {
  console.error('Bot error:', error);
});

let fatalShutdownStarted = false;

function fatalShutdown(kind, error) {
  if (fatalShutdownStarted) return;
  fatalShutdownStarted = true;
  console.error(`[fatal] ${kind}:`, error && error.stack ? error.stack : error);

  // После uncaughtException состояние процесса неизвестно. Не продолжаем
  // работать "полуживыми": останавливаем long polling и даём PM2 поднять
  // чистый процесс. Таймер не позволяет зависнуть на сетевом stopPolling.
  const hardExit = setTimeout(() => process.exit(1), 5000);
  hardExit.unref();
  Promise.resolve(bot.stopPolling({ cancel: true }))
    .catch(stopError => console.error('[fatal] stopPolling failed:', stopError.message))
    .finally(() => process.exit(1));
}

// Rejected Promise не повреждает синхронное состояние Node-процесса. Telegram
// API регулярно возвращает ожидаемые 400/403; перезапускать из-за них polling
// и планировщик хуже, чем записать точный отказ и продолжить.
process.on('unhandledRejection', reason => {
  console.error('[unhandledRejection]:', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', error => fatalShutdown('uncaughtException', error));

// Реферальная статистика: фиксируем, кто из приведённых заблокировал бота
// (статус kicked в личке). Разблокировка (повторный /start) сбрасывает флаг.
bot.on('my_chat_member', (update) => {
  if (!update || !update.chat || update.chat.type !== 'private') return;
  const status = update.new_chat_member && update.new_chat_member.status;
  if (status !== 'kicked' && status !== 'member' && status !== 'administrator') return;
  const userId = update.chat.id;
  const blocked = status === 'kicked' ? 1 : 0;
  db.run('UPDATE users SET referral_blocked = ? WHERE user_id = ?', [blocked, userId], (err) => {
    if (err) console.error('Error updating referral_blocked:', err);
  });
});

// Заливка флагов на старте: трекер не знает, кто блокировал бота ДО его установки.
// Проверяем личку каждого принятого воркера: блокировавший — либо статус kicked
// в ответе, либо Telegram отвечает 403 «bot was blocked by the user».
// Дальше my_chat_member держит флаг актуальным.
function backfillReferralBlocked(bot) {
  db.all('SELECT user_id FROM users WHERE application_approved = 1', (err, users) => {
    if (err || !users || !users.length) return;
    const queue = users.slice();
    const CONCURRENCY = 15;
    let running = 0;
    let checked = 0;
    let foundBlocked = 0;

    const isBlockedError = (err) => {
      try {
        const msg = String((err && err.message) || '');
        const desc = (err && err.response && err.response.body && err.response.body.description) || '';
        return /bot was blocked by the user/i.test(msg + ' ' + desc);
      } catch (_) {
        return false;
      }
    };

    const pump = () => {
      while (running < CONCURRENCY && queue.length) {
        running += 1;
        const uid = queue.shift();
        bot.getChatMember(uid, uid)
          .then((member) => {
            const blocked = member && member.status === 'kicked' ? 1 : 0;
            if (blocked) foundBlocked += 1;
            db.run('UPDATE users SET referral_blocked = ? WHERE user_id = ?', [blocked, uid]);
          })
          .catch((apiErr) => {
            if (isBlockedError(apiErr)) {
              foundBlocked += 1;
              db.run('UPDATE users SET referral_blocked = 1 WHERE user_id = ?', [uid]);
            }
          })
          .finally(() => {
            running -= 1;
            checked += 1;
            pump();
          });
      }
      if (checked >= users.length) {
        console.log(`✅ referral_blocked залит: проверено ${checked} воркеров, заблокировавших ${foundBlocked}`);
      }
    };

    pump();
  });
}

// Стартовая диагностика /ref: что лежит в profits на этой базе.
function logRefProfitSource() {
  db.get('SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS sum FROM profits', (err, row) => {
    if (err) return;
    console.log(`/ref источник: профитов в profits = ${row.cnt}, сумма = ${row.sum}₽`);
  });
}

let infoBannerCache = { text: null, timestamp: 0 };
const INFO_BANNER_CACHE_TTL = 60000;

const INFO_BANNER = () => {
  return new Promise((resolve, reject) => {
    const now = Date.now();
    if (infoBannerCache.text && (now - infoBannerCache.timestamp) < INFO_BANNER_CACHE_TTL) {
      resolve(infoBannerCache.text);
      return;
    }

    const excludedNames = ['@sss','@Testovhik','@тестик','тестик','@testovhik','testovhik','test','#test'].map(n => `'${n.replace(/'/g, "''")}'`).join(',');
    const excludedUsernames = ['sss','test'].map(n => `'${n.replace(/'/g, "''")}'`).join(',');

    db.get(`SELECT COALESCE(SUM(p.amount), 0) as total, COUNT(p.id) as count
            FROM profits p JOIN users u ON p.user_id = u.user_id
            WHERE LOWER(TRIM(COALESCE(u.name, ''))) NOT IN (${excludedNames})
              AND LOWER(TRIM(COALESCE(u.username, ''))) NOT IN (${excludedUsernames})`, (err, row) => {
      if (err) {
        reject(err);
        return;
      }

      const projectBalance = parseInt(row?.total || '0');
      const totalProfits = parseInt(row?.count || '0');
      const banner = messageTemplates.info(projectBalance, totalProfits);

      infoBannerCache = { text: banner, timestamp: now };
      resolve(banner);
    });
  });
};

const WORK_INFO = messageTemplates.exchange;
const BOOKMAKER_INFO = messageTemplates.bookmaker;

const FEEDBACK_INFO = `• <b>Feedback</b>

<b><tg-emoji emoji-id="5260535596941582167">📨</tg-emoji>Связаться с администрацией</b>
┗ @FeedbackAXEbot`;



// Функция получения топ 1 воркера за сутки
function getTopWorkerToday(callback) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayStr = today.toISOString().split('T')[0];

  db.get(`
    SELECT u.name, u.username, SUM(p.amount) as daily_profit
    FROM users u
    JOIN profits p ON u.user_id = p.user_id
    WHERE DATE(p.created_at) = ?
    GROUP BY u.user_id
    ORDER BY daily_profit DESC
    LIMIT 1
  `, [todayStr], (err, row) => {
    if (err) {
      console.error('Error getting top worker:', err);
      callback(null);
      return;
    }
    callback(row);
  });
}

// Закреп: пересчёт из БД после профитов и раз в минуту, включая смену суток.
setInterval(() => updatePinnedMessage(bot, GENERAL_CHAT_ID), Math.max(10000, Number(process.env.PINNED_UPDATE_INTERVAL_MS) || 60000));

// Первое обновление через 5 секунд после запуска (с загрузкой ID из базы)
setTimeout(async () => {
  await loadPinnedMessageId();
  await updatePinnedMessage(bot, GENERAL_CHAT_ID);
}, 5000);

// Вспомогательные функции
function getUser(userId, callback) {
  db.get('SELECT * FROM users WHERE user_id = ?', [userId], callback);
}

function createUser(userId, username, referredBy) {
  utils.generateWorkerNumber((err, workerNumber) => {
    if (err) {
      console.error('Error generating worker number:', err);
      return;
    }

    const defaultName = `Worker${workerNumber}`;
    db.run(
      'INSERT OR IGNORE INTO users (user_id, username, name, worker_number, application_approved, welcome_keyboard_sent, referred_by) VALUES (?, ?, ?, ?, 0, 0, ?)',
      [userId, username, defaultName, workerNumber, referredBy || null]
    );
  });
}

// Функция обновления username пользователя
function updateUsername(userId, username) {
  if (!username) return; // Если username пустой, не обновляем

  db.run('UPDATE users SET username = ? WHERE user_id = ?', [username, userId], (err) => {
    if (err) {
      console.error('Error updating username:', err);
    }
  });
}

// Граница «фейковых» аккаунтов: реальные Telegram id её никогда не достигают.
// Рисованые пользователи (Date.now()-id и авто-воркеры 900000000000+) живут выше неё.
const FAKE_USER_ID_MIN = 10000000000;

// В команде профита указывается Telegram username. Тег профиля (#Name)
// используем только как запасной вариант поиска.
function findWorkerForProfit(identifier, callback) {
  const worker = String(identifier || '').trim().replace(/^[@#]+/, '');
  const tag = `#${worker}`.toLowerCase();
  const username = worker.toLowerCase();

  db.get(
    `SELECT * FROM users
     WHERE LOWER(TRIM(COALESCE(name, ''))) = ?
        OR LOWER(TRIM(COALESCE(username, ''))) = ?
     ORDER BY CASE
       WHEN LOWER(TRIM(COALESCE(username, ''))) = ?
            AND TRIM(COALESCE(name, '')) LIKE '#%' THEN 0
       WHEN LOWER(TRIM(COALESCE(username, ''))) = ? THEN 1
       ELSE 2
     END
     LIMIT 1`,
    [tag, username, username, username],
    callback
  );
}

// Функция форматирования профиля
function formatProfile(user, topPosition, options = {}) {
  return messageTemplates.profile(user, topPosition, profileBanner.getLevel(user.total_earned || 0).current.name, options);
}

async function sendProfileMessage(chatId, user, topPosition, options = {}) {
  try {
    const profileMedia = await perf.wrap('buildProfileMedia', profileBanner.buildProfileMedia.bind(profileBanner))(bot, user, topPosition);

    const sendOptions = {
      caption: formatProfile(user, topPosition, options),
      parse_mode: 'HTML'
    };

    // Добавляем reply_markup только если он явно указан или не передан параметр
    if (options.reply_markup !== undefined) {
      if (options.reply_markup !== null) {
        sendOptions.reply_markup = options.reply_markup;
      }
    } else {
      sendOptions.reply_markup = keyboards.profile();
    }

    const message = await bot.sendPhoto(chatId, profileMedia.buffer, sendOptions);

    return message;
  } catch (error) {
    console.error('Profile banner error:', error);

    const sendOptions = {
      parse_mode: 'HTML'
    };

    // Добавляем reply_markup только если он явно указан или не передан параметр
    if (options.reply_markup !== undefined) {
      if (options.reply_markup !== null) {
        sendOptions.reply_markup = options.reply_markup;
      }
    } else {
      sendOptions.reply_markup = keyboards.profile();
    }

    const message = await bot.sendMessage(chatId, formatProfile(user, topPosition, options), sendOptions);

    return message;
  }
}

async function updateProfileMessage(chatId, messageId, user, topPosition, options = {}) {
  const replyMarkup = options.reply_markup !== undefined ? options.reply_markup : keyboards.profile();

  let profileMedia;
  try {
    profileMedia = await perf.wrap('buildProfileMedia', profileBanner.buildProfileMedia.bind(profileBanner))(bot, user, topPosition);
  } catch (error) {
    console.error('Profile banner render error:', error);
    return bot.editMessageText(formatProfile(user, topPosition), {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      reply_markup: replyMarkup
    }).catch(() => {});
  }

  // Правка на месте: свежий баннер грузим во временный файл и подменяем медиа
  // через editMessageMedia. iOS не пикает уведомление при edit, только при send.
  const tmpPath = path.join(os.tmpdir(), `axe_profile_${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`);
  fs.writeFileSync(tmpPath, profileMedia.buffer);

  try {
    await bot.editMessageMedia({
      type: 'photo',
      media: 'attach://' + tmpPath,
      caption: formatProfile(user, topPosition),
      parse_mode: 'HTML'
    }, {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: replyMarkup
    });
  } catch (mediaErr) {
    // Сообщение может быть текстовым (фолбэк без картинки) — правим текст.
    try {
      await bot.editMessageText(formatProfile(user, topPosition), {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'HTML',
        reply_markup: replyMarkup
      });
    } catch (textErr) {
      console.error('Profile in-place edit failed, resend fallback:', telegramErrorSummary(mediaErr), telegramErrorSummary(textErr));
      await sendProfileMessage(chatId, user, topPosition, { reply_markup: replyMarkup });
      await bot.deleteMessage(chatId, messageId).catch(() => {});
    }
  } finally {
    fs.unlink(tmpPath, () => {});
  }
}

function telegramErrorSummary(err) {
  if (!err) return '';
  try {
    const raw = err.response && err.response.body;
    let b = raw;
    if (typeof raw === 'string') {
      try {
        b = JSON.parse(raw);
      } catch (_) {
        b = null;
      }
    }
    if (b && typeof b === 'object' && b.description) {
      return `${b.error_code || '—'} ${b.description}`;
    }
  } catch (_) {}
  return err.message || String(err);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function entitiesToHtml(text, entities) {
  if (!text) return '';
  if (!entities || !entities.length) return escapeHtml(text);

  const events = [];

  for (const entity of entities) {
    const offset = entity.offset;
    const length = entity.length;
    let openTag, closeTag;

    switch (entity.type) {
      case 'bold':
        openTag = '<b>'; closeTag = '</b>'; break;
      case 'italic':
        openTag = '<i>'; closeTag = '</i>'; break;
      case 'underline':
        openTag = '<u>'; closeTag = '</u>'; break;
      case 'strikethrough':
        openTag = '<s>'; closeTag = '</s>'; break;
      case 'code':
        openTag = '<code>'; closeTag = '</code>'; break;
      case 'pre':
        openTag = '<pre>'; closeTag = '</pre>'; break;
      case 'spoiler':
        openTag = '<tg-spoiler>'; closeTag = '</tg-spoiler>'; break;
      case 'text_link':
        openTag = `<a href="${escapeHtml(entity.url)}">`; closeTag = '</a>'; break;
      case 'text_mention':
        openTag = `<a href="tg://user?id=${entity.user.id}">`; closeTag = '</a>'; break;
      case 'custom_emoji':
        openTag = `<tg-emoji emoji-id="${entity.custom_emoji_id}">`; closeTag = '</tg-emoji>'; break;
      case 'blockquote':
        openTag = '<blockquote>'; closeTag = '</blockquote>'; break;
      case 'expandable_blockquote':
        openTag = '<blockquote>'; closeTag = '</blockquote>'; break;
      default:
        continue;
    }

    events.push({ pos: offset, open: true, tag: openTag, closeTag, entity });
    events.push({ pos: offset + length, open: false, tag: closeTag, entity });
  }

  // По позиции; на одной позиции закрытия идут раньше открытий.
  events.sort((a, b) => a.pos - b.pos || (a.open ? 1 : 0) - (b.open ? 1 : 0));

  const stack = [];
  let result = '';
  let lastPos = 0;

  for (const ev of events) {
    if (ev.pos > lastPos) {
      result += escapeHtml(text.slice(lastPos, ev.pos));
      lastPos = ev.pos;
    }

    if (ev.open) {
      result += ev.tag;
      stack.push(ev);
      continue;
    }

    // Находим открытие этой сущности в стеке; сущности в Telegram не
    // пересекаются, только вложены — поэтому всё, что лежит выше, закрываем
    // первым (LIFO). Это чинит вложенные жирный+эмодзи и одинаковые позиции.
    let idx = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].entity === ev.entity) { idx = i; break; }
    }
    if (idx === -1) continue;

    while (stack.length > idx) {
      result += stack.pop().closeTag;
    }
  }

  if (lastPos < text.length) result += escapeHtml(text.slice(lastPos));
  return result;
}

function isApplicationApproved(user) {
  return Boolean(user && Number(user.application_approved) === 1);
}

// Полный доступ к боту (прошёл подписку после одобрения заявки).
function hasFullAccess(user) {
  return isApplicationApproved(user);
}

// Допуск к командам бота — только полностью принятые пользователи.
// Если юзер в чате, но в БД не одобрен/не создан (не проходил /start) —
// членство в общем чате считается достаточным доказательством регистрации.
async function requireFullAccess(userId, chatId, contact, chatType) {
  const user = await new Promise((resolve) => {
    db.get('SELECT application_approved FROM users WHERE user_id = ?', [userId], (err, user) => {
      if (err) {
        // Транзиентная ошибка чтения БД (блокировка при массовых записях и т.п.).
        // Не вешаем ложный отказ «не зарегистрирован» на легитимного пользователя.
        console.error('requireFullAccess DB error:', err.message);
        return resolve(null);
      }
      resolve(user);
    });
  });

  if (user === null) return true; // транзиентная ошибка — не блокируем
  if (user && Number(user.application_approved) === 1) return true;

  if (contact) {
    const granted = await utils.ensureMemberAccess(bot, userId, contact, chatId, chatType);
    if (granted) return true;
    if (granted === null) {
      bot.sendMessage(chatId, '❌ Не удалось проверить доступ. Попробуйте ещё раз.').catch(() => {});
      return false;
    }
  }

  bot.sendMessage(chatId, '❌ Команда недоступна. Пройдите регистрацию и дождитесь одобрения заявки администрацией.')
    .catch(() => {});
  return false;
}

function resetOnboardingProgress(userId, callback) {
  db.run(
    'UPDATE users SET application_approved = 0, welcome_keyboard_sent = 0 WHERE user_id = ?',
    [userId],
    callback || (() => {})
  );
}

function isSubscribedChatMember(member) {
  if (!member) return false;
  if (['member', 'administrator', 'creator'].includes(member.status)) return true;
  // Ограниченный участник чата всё ещё считается подписанным
  if (member.status === 'restricted' && member.is_member) return true;
  return false;
}

const WELCOME_KEYBOARD_TEXT = '<tg-emoji emoji-id="5445088267181531740">🪓</tg-emoji>';

// Панель «Информация» — текст AXE TEAM, общие чаты и закрытые по статусу кнопки.
async function sendInfoPanel(chatId, userId, options = {}) {
  const banner = await INFO_BANNER();
  const imagePath = path.join(__dirname, 'images', 'info.jpg');
  const reply_markup = await statusChats.buildInfoKeyboardForUser(userId);
  const sendOpts = {
    parse_mode: 'HTML',
    disable_notification: options.disableNotification === true,
    reply_markup
  };

  if (fs.existsSync(imagePath)) {
    const sent = await sendMenuPhoto(chatId, imagePath, { caption: banner, ...sendOpts });
    const customEmojiCount = (sent.caption_entities || []).filter((entity) => entity.type === 'custom_emoji').length;
    console.log(`[info] Telegram returned ${customEmojiCount} custom emoji entities in photo caption`);
    return sent;
  }
  const sent = await bot.sendMessage(chatId, banner, sendOpts);
  const customEmojiCount = (sent.entities || []).filter((entity) => entity.type === 'custom_emoji').length;
  console.log(`[info] Telegram returned ${customEmojiCount} custom emoji entities in text`);
  return sent;
}

// Reply-клавиатура «Меню» / «Информация» (отдельное сообщение, не удалять).
function sendWelcomeKeyboardMessage(chatId, options = {}) {
  return bot.sendMessage(chatId, WELCOME_KEYBOARD_TEXT, {
    parse_mode: 'HTML',
    reply_markup: keyboards.main,
    disable_notification: options.disableNotification !== false
  });
}

function isMissingColumnError(err) {
  return Boolean(err && /no such column/i.test(String(err.message)));
}

function getWelcomeKeyboardSent(userId) {
  return new Promise((resolve, reject) => {
    db.get('SELECT welcome_keyboard_sent FROM users WHERE user_id = ?', [userId], (err, row) => {
      if (isMissingColumnError(err)) {
        return resolve(false);
      }
      if (err) {
        return reject(err);
      }
      resolve(Number(row?.welcome_keyboard_sent) === 1);
    });
  });
}

function markWelcomeKeyboardSent(userId) {
  return new Promise((resolve, reject) => {
    db.run('UPDATE users SET welcome_keyboard_sent = 1 WHERE user_id = ?', [userId], function onMark(err) {
      if (isMissingColumnError(err)) {
        return resolve();
      }
      if (err) {
        return reject(err);
      }
      resolve();
    });
  });
}

// Один раз после полного принятия (подписка): приветствие с reply-клавиатурой, затем инфо.
async function showWelcomeAfterApproval(chatId, userId) {
  const alreadySent = await getWelcomeKeyboardSent(userId);

  if (!alreadySent) {
    await sendWelcomeKeyboardMessage(chatId, { disableNotification: true });
    await markWelcomeKeyboardSent(userId);
  }

  await sendInfoPanel(chatId, userId, { disableNotification: true });
}

async function completeOnboardingAfterSubscription(chatId, userId, subscriptionMessageId) {
  try {
    await showWelcomeAfterApproval(chatId, userId);
    if (subscriptionMessageId) {
      await bot.deleteMessage(chatId, subscriptionMessageId).catch(() => {});
    }
  } catch (err) {
    console.error(`completeOnboardingAfterSubscription failed for ${userId}:`, telegramErrorSummary(err));
    await bot
      .sendMessage(
        chatId,
        '✅ Подписка подтверждена, но не удалось отправить приветствие. Нажмите /start — если не поможет, напишите администратору.'
      )
      .catch(() => {});
  }
}

async function sendMainKeyboard(chatId, options = {}) {
  return sendWelcomeKeyboardMessage(chatId, options);
}

function finalizeUserApproval(userId, callback) {
  db.run('UPDATE users SET application_approved = 1 WHERE user_id = ?', [userId], (err) => {
    if (err) {
      console.error('Error finalizing user approval:', err);
    }
    if (callback) callback(err);
  });
}

// Редактируем текущий экран на месте вместо «отправить новое + удалить старое»,
// чтобы кнопки меню не спам-Uп. opts: { type: 'photo', imagePath, caption | caption },
// либо { type: 'text', text, ... }; общий shape: { reply_markup, parse_mode }.
// Если редактирование не вышло (фото↔текст, нет кэшированного file_id и т.п.) —
// падаем на старое поведение: отправить новый экран и удалить прежний.
function replaceMenuMessage(chatId, messageId, opts) {
  const renderNew = () => {
    if (opts.type === 'video') {
      return sendMenuVideo(chatId, opts.videoPath, {
        caption: opts.caption,
        parse_mode: opts.parse_mode,
        reply_markup: opts.reply_markup
      });
    }
    if (opts.type === 'photo') {
      return sendMenuPhoto(chatId, opts.imagePath, {
        caption: opts.caption,
        parse_mode: opts.parse_mode,
        reply_markup: opts.reply_markup
      });
    }
    return bot.sendMessage(chatId, opts.text, {
      parse_mode: opts.parse_mode,
      reply_markup: opts.reply_markup
    });
  };

  const editInPlace = () => {
    if (opts.type === 'video') {
      const cacheKey = videoCacheKey(opts.videoPath);
      const fileId = photoFileIdCache.get(cacheKey);
      return bot.editMessageMedia(
        {
          type: 'video',
          media: fileId || 'attach://' + opts.videoPath,
          caption: opts.caption,
          parse_mode: opts.parse_mode,
          ...MENU_VIDEO_DIMENSIONS,
          supports_streaming: true
        },
        {
          chat_id: chatId,
          message_id: messageId,
          reply_markup: opts.reply_markup
        }
      ).then((sent) => {
        if (!fileId && sent?.video?.file_id) {
          photoFileIdCache.set(cacheKey, sent.video.file_id);
          savePhotoCache();
        }
        return sent;
      });
    }
    if (opts.type === 'photo') {
      const fileId = photoFileIdCache.get(opts.imagePath);
      // file_id в кэше — пересылка без загрузки. Кэш холодный (после рестарта) —
      // грузим файл заново через attach:// прямо в edit, без delete+resend.
      const media = fileId ? fileId : 'attach://' + opts.imagePath;
      return bot.editMessageMedia(
        {
          type: 'photo',
          media,
          caption: opts.caption,
          parse_mode: opts.parse_mode
        },
        {
          chat_id: chatId,
          message_id: messageId,
          reply_markup: opts.reply_markup
        }
      );
    }
    return bot.editMessageText(opts.text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: opts.parse_mode,
      reply_markup: opts.reply_markup
    });
  };

  return retryTelegramTls(editInPlace)
    .catch((err) => {
      console.error(`editMenu failed for ${chatId}, fallback to resend:`, telegramErrorSummary(err));
      return retryTelegramTls(renderNew).then(() => bot.deleteMessage(chatId, messageId).catch(() => {}));
    })
    .catch((err) => {
      console.error(`replaceMenuMessage failed for ${chatId}:`, telegramErrorSummary(err));
      return bot.sendMessage(chatId, '❌ Не удалось открыть раздел. Попробуйте ещё раз.').catch(() => {});
    });
}

// Функция для предотвращения дублирования callback (единый guard)
function shouldProcessCallback(userId, callbackData) {
  return guard.shouldProcessCallback(userId, callbackData);
}
const walletAddressInput = {};
// Ожидание подтверждения адреса: userId -> { type, address }
const walletPendingConfirm = {};

const getPayoutLabel = (method) => {
  if (method === 'xrocket') return 'xRocket';
  if (method === 'trc20') return 'TRC20';
  if (method === 'bep20') return 'BEP20';
  return 'CryptoBot';
};

const buildWalletText = (user) => {
  const method = user.payout_method || 'cryptobot';
  const address = method === 'trc20' ? user.trc20_address : (method === 'bep20' ? user.bep20_address : '');
  let text = '💼 Кошелек для выплаты\n\n';
  text += `Текущий способ: ${getPayoutLabel(method)}`;
  if (address) {
    text += `\nАдрес: <code>${address}</code>`;
  }
  return text;
};

const showWalletScreen = (chatId, messageId, user, hasPhoto) => {
  const walletText = buildWalletText(user);
  const walletKeyboard = keyboards.payout_wallet(user.payout_method || 'cryptobot');
  if (hasPhoto) {
    bot.editMessageCaption(walletText, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      reply_markup: walletKeyboard
    }).catch(() => {
      bot.sendMessage(chatId, walletText, { parse_mode: 'HTML', reply_markup: walletKeyboard }).catch(() => {});
    });
  } else {
    bot.editMessageText(walletText, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      reply_markup: walletKeyboard
    }).catch(() => {
      bot.sendMessage(chatId, walletText, { parse_mode: 'HTML', reply_markup: walletKeyboard }).catch(() => {});
    });
  }
};

// Функция переноса профиля
function transferProfileData(sourceUserId, targetUserId, chatId) {
  db.get('SELECT * FROM users WHERE user_id = ?', [sourceUserId], (err, sourceUser) => {
    if (err || !sourceUser) {
      bot.sendMessage(chatId, '❌ Исходный профиль не найден');
      return;
    }

    // Переносим все данные
    db.run(`UPDATE users SET
      name = ?,
      status = ?,
      balance = ?,
      total_earned = ?,
      battlepass_earned = ?,
      battlepass_xp = ?,
      profit_count = ?,
      profile_hidden = ?,
      curator = ?,
      percent = ?,
      payout_method = ?,
      trc20_address = ?,
      bep20_address = ?
      WHERE user_id = ?`,
      [
        sourceUser.name,
        sourceUser.status,
        sourceUser.balance,
        sourceUser.total_earned,
        sourceUser.battlepass_earned || 0,
        sourceUser.battlepass_xp || 0,
        sourceUser.profit_count,
        sourceUser.profile_hidden,
        sourceUser.curator,
        sourceUser.percent,
        sourceUser.payout_method || 'cryptobot',
        sourceUser.trc20_address,
        sourceUser.bep20_address,
        targetUserId
      ],
      (err) => {
        if (err) {
          bot.sendMessage(chatId, '❌ Ошибка переноса профиля');
          return;
        }

        // Переносим профиты
        db.run('UPDATE profits SET user_id = ? WHERE user_id = ?', [targetUserId, sourceUserId], (err) => {
          if (err) {
            console.error('Error transferring profits:', err);
          }

          utils.getTopPosition(targetUserId, (err, position) => {
            const topPosition = err ? 0 : position;

            db.get('SELECT * FROM users WHERE user_id = ?', [targetUserId], (err, user) => {
              if (err || !user) {
                bot.sendMessage(chatId, '✅ Профиль успешно перенесен!');
                return;
              }

              const profileText = `✅ Профиль успешно перенесен!\n\n${formatProfile(user, topPosition)}`;

              bot.sendMessage(chatId, profileText, { parse_mode: 'HTML' });
            });
          });
        });
      }
    );
  });
}

// Функция обработки защищенных callback'ов
function curatorDbGet(sql, params) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
  });
}

function curatorDbRun(sql, params) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      err ? reject(err) : resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

async function handleProtectedCallback(query, data, chatId, userId) {
  const messageId = query.message.message_id;
  const hasPhoto = query.message.photo ? true : false;

  // Telegram считает лимит caption (1024) по видимым символам: HTML-разметка
  // и теги <tg-emoji> в длину не идут. Считаем именно её.
  const captionLength = (html) => html
    .replace(/<tg-emoji[^>]*>.*?<\/tg-emoji>/g, 'X')
    .replace(/<[^>]+>/g, '')
    .length;

  // Карточка куратора
  if (data.startsWith('show_mentor_')) {
    const mentorIndex = parseInt(data.replace('show_mentor_', ''), 10);
    const mentor = getMentorByIndex(mentorIndex);
    if (!mentor) {
      bot.answerCallbackQuery(query.id, { text: '❌ Куратор не найден', show_alert: true });
      return;
    }
    bot.answerCallbackQuery(query.id);

    // Получаем количество учеников куратора
    const curatorNames = mentorUsernames(mentor).map((name) => name.toLowerCase());
    db.get(`SELECT COUNT(*) as count FROM users WHERE LOWER(curator) IN (${curatorNames.map(() => '?').join(',')})`, curatorNames, (err, result) => {
      const studentsCount = err ? 0 : result.count;
      const monthsOnPosition = calcMonthsOnPosition(mentor.hiredAt);

      const mentorText = messageTemplates.mentorCard(mentor, studentsCount, monthsLabel(monthsOnPosition));

      const mentorKeyboard = {
        inline_keyboard: [
          [{ text: 'Закрепиться за куратором', callback_data: `assign_mentor_${mentorIndex}` }],
          [{ text: 'Назад', callback_data: 'training' }]
        ]
      };

      const mentorBannerPath = path.join(__dirname, 'images', mentor.banner);

      // Telegram: лимит caption у фото — 1024 видимых символа. Разметка не
      // считается, поэтому сравниваем знак без HTML-тегов. Если карточка
      // длиннее — отправляем текстом (лимит 4096), иначе фото с капшеном отвалится.
      if (fs.existsSync(mentorBannerPath) && captionLength(mentorText) <= 1024) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: mentorBannerPath,
          caption: mentorText,
          parse_mode: 'HTML',
          reply_markup: mentorKeyboard
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: mentorText,
          parse_mode: 'HTML',
          reply_markup: mentorKeyboard
        });
      }
    });
    return;
  }

  // Закрепление за куратором
  if (data.startsWith('assign_mentor_')) {
    const mentorIndex = parseInt(data.replace('assign_mentor_', ''), 10);
    const mentor = getMentorByIndex(mentorIndex);
    if (!mentor) {
      bot.answerCallbackQuery(query.id, { text: '❌ Куратор не найден', show_alert: true });
      return;
    }

    // Воркер не может быть закреплён за двумя кураторами сразу
    db.get('SELECT curator FROM users WHERE user_id = ?', [userId], (checkErr, checkUser) => {
      if (!checkErr && checkUser && checkUser.curator) {
        bot.answerCallbackQuery(query.id, {
          text: '❌ Вы не можете быть закреплены за двумя кураторами сразу',
          show_alert: true
        });
        return;
      }

      bot.answerCallbackQuery(query.id);

      // Закрепляем пользователя за куратором и сохраняем его процент
      db.run('UPDATE users SET curator = ?, percent = ? WHERE user_id = ?', [mentor.username, mentor.percent, userId], (err) => {
        if (err) {
          bot.sendMessage(chatId, '❌ Ошибка закрепления за куратором');
          console.error('Error assigning mentor:', err);
          return;
        }

        db.run(
          `UPDATE curator_detach_requests SET status = 'stale', decided_at = CURRENT_TIMESTAMP
           WHERE student_id = ? AND status = 'pending'`,
          [userId],
          (requestErr) => {
            if (requestErr) console.error('Error clearing old curator detach request:', requestErr);
          }
        );

        // Баг 3 исправлен: отправляем в личку пользователю (userId), а не в текущий чат (chatId)
        bot.sendMessage(userId, `✅ Вы успешно закрепились за куратором @${mentor.username}!`).catch(err => {
          console.error('Error sending to user:', err);
        });

        // Уведомляем куратора: Новый ученик
        db.get('SELECT username FROM users WHERE user_id = ?', [userId], (err, user) => {
          const username = user && user.username ? `@${user.username}` : `ID: ${userId}`;
          resolveMentorChatId(db, mentor, (mentorChatId) => {
            if (!mentorChatId) return;
            bot.sendMessage(
              mentorChatId,
              `<tg-emoji emoji-id="5445178551689062106">🟩</tg-emoji>Новый ученик: ${username}`,
              { parse_mode: 'HTML' }
            ).catch(err => {
              console.error('Error sending to mentor:', err);
            });
          });
        });
      });
    });
    return;
  }

  switch (data) {
    case 'referral_workers':
      bot.answerCallbackQuery(query.id);
      sendReferralWorkersPanel(chatId, userId).catch((err) => {
        console.error('Referral workers panel error:', err);
        bot.sendMessage(chatId, '❌ Не удалось загрузить список рефералов.').catch(() => {});
      });
      break;

    case 'information': {
      bot.answerCallbackQuery(query.id);
      try {
        const banner = await INFO_BANNER();
        const infoImagePath = path.join(__dirname, 'images', 'info.jpg');
        const replyMarkup = await statusChats.buildInfoKeyboardForUser(userId);
        replaceMenuMessage(chatId, messageId, fs.existsSync(infoImagePath) ? {
          type: 'photo', imagePath: infoImagePath, caption: banner, parse_mode: 'HTML', reply_markup: replyMarkup
        } : {
          type: 'text', text: banner, parse_mode: 'HTML', reply_markup: replyMarkup
        });
      } catch (err) {
        console.error('Information menu navigation error:', err);
        bot.sendMessage(chatId, '❌ Ошибка получения информации').catch(() => {});
      }
      break;
    }

    case 'back_to_menu':
      bot.answerCallbackQuery(query.id);
      const menuImagePath = path.join(__dirname, 'images', 'menu.jpg');

      if (fs.existsSync(menuImagePath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: menuImagePath,
          reply_markup: keyboards.menu
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: MENU_PANEL_FALLBACK,
          reply_markup: keyboards.menu
        });
      }
      break;

    case 'profile':
      bot.answerCallbackQuery(query.id);
      getUser(userId, (err, user) => {
        if (err || !user) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка получения профиля', show_alert: true });
          return;
        }

        utils.getTopPosition(userId, async (err, position) => {
          const topPosition = err ? 0 : position;

          try {
            await updateProfileMessage(chatId, messageId, user, topPosition);
          } catch (error) {
            console.error('Profile menu navigation error:', error);
            bot.sendMessage(chatId, '❌ Не удалось открыть профиль. Попробуйте ещё раз.').catch(() => {});
          }
        });
      });
      break;

    case 'battlepass_unavailable':
      bot.answerCallbackQuery(query.id, {
        text: 'AXE PASS временно недоступен. Попробуйте ещё раз позже.',
        show_alert: true
      });
      break;

    case 'card':
      bot.answerCallbackQuery(query.id);
      const bookmakerVideoPath = path.join(__dirname, 'videos', 'bookmaker.mp4');
      if (fs.existsSync(bookmakerVideoPath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'video',
          videoPath: bookmakerVideoPath,
          caption: BOOKMAKER_INFO,
          reply_markup: keyboards.bookmaker,
          parse_mode: 'HTML'
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: '❌ Видео букмекера не найдено. Сообщите администрации.',
          reply_markup: keyboards.bookmaker,
        });
      }
      break;

    case 'work':
      bot.answerCallbackQuery(query.id);
      const exchangeVideoPath = path.join(__dirname, 'videos', 'exchange.mp4');
      if (fs.existsSync(exchangeVideoPath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'video',
          videoPath: exchangeVideoPath,
          caption: WORK_INFO,
          reply_markup: keyboards.work,
          parse_mode: 'HTML'
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: '❌ Видео биржи не найдено. Сообщите администрации.',
          reply_markup: keyboards.work,
        });
      }
      break;

    case 'training':
      bot.answerCallbackQuery(query.id);
      const trainingImagePath = path.join(__dirname, 'images', 'training.jpg');

      // Создаем клавиатуру с кураторами
      const trainingKeyboard = {
        inline_keyboard: [
          ...mentors.flatMap((m, i) => m ? [[{ text: `@${m.username}  ${m.percent}%`, callback_data: `show_mentor_${i}` }]] : []),
          [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
        ]
      };

      if (fs.existsSync(trainingImagePath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: trainingImagePath,
          caption: '<b><i>Тег куратора • Процент</i></b>',
          parse_mode: 'HTML',
          reply_markup: trainingKeyboard
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: '<b>Обучение</b>\n\n<b><i>Тег куратора • Процент</i></b>',
          parse_mode: 'HTML',
          reply_markup: trainingKeyboard
        });
      }
      break;

    case 'community':
      bot.answerCallbackQuery(query.id);
      const communityBannerPath = path.join(__dirname, 'images', 'community-list-banner-v2.png');
      const communityKeyboard = {
        inline_keyboard: [
          [{ text: 'GROOMING COMMUNITY', icon_custom_emoji_id: '5451767267744328949', callback_data: 'community_grooming' }],
          [{ text: 'Создать', callback_data: 'create_community' }],
          [{ text: 'Назад', callback_data: 'back_to_menu' }]
        ]
      };

      // На баннере уже есть название раздела, поэтому caption оставляем невидимым.
      replaceMenuMessage(chatId, messageId, fs.existsSync(communityBannerPath) ? {
        type: 'photo', imagePath: communityBannerPath, caption: '\u2060', reply_markup: communityKeyboard
      } : {
        type: 'text', text: '\u2060', reply_markup: communityKeyboard
      });
      break;

    case 'community_grooming':
      bot.answerCallbackQuery(query.id);
      const groomingBannerPath = path.join(__dirname, 'images', 'grooming-community-banner.jpg');
      db.get(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM community_profits WHERE community_key = ?',
        [GROOMING_COMMUNITY.key],
        (err, row) => {
          const cash = err ? 0 : Number(row?.total || 0);
          const communityText = `<tg-emoji emoji-id="5451845805516302233">🌸</tg-emoji><b>GROOMING COMMUNITY</b>\n<b>— Создано: <i>${GROOMING_COMMUNITY.createdAt}</i></b>\n\n<tg-emoji emoji-id="5445006366450164917">💳</tg-emoji><b>Направление - Биржа</b>\n\n<blockquote><tg-emoji emoji-id="5449873797052148929">💭</tg-emoji><b>Концепция - Фейк Тима</b></blockquote>\n\n<tg-emoji emoji-id="5445152270784178138">💸</tg-emoji><b>Касса комьюнити: ${utils.formatAmount(cash)}₽</b>\n\n<tg-emoji emoji-id="5451767267744328949">🏛</tg-emoji><b>Создатель: ${GROOMING_COMMUNITY.creatorUsername}</b>`;
          const replyMarkup = {
            inline_keyboard: [
              [{ text: 'Вступить', callback_data: 'community_join_grooming' }],
              [{ text: 'Назад', callback_data: 'community' }]
            ]
          };
          replaceMenuMessage(chatId, messageId, fs.existsSync(groomingBannerPath) ? {
            type: 'photo', imagePath: groomingBannerPath, caption: communityText, parse_mode: 'HTML', reply_markup: replyMarkup
          } : {
            type: 'text', text: communityText, parse_mode: 'HTML', reply_markup: replyMarkup
          });
        }
      );
      break;

    case 'create_community':
      bot.answerCallbackQuery(query.id, { text: 'Создание комьюнити скоро будет доступно.' });
      break;

    case 'community_join_grooming':
      db.get(
        'SELECT 1 AS member FROM community_members WHERE community_key = ? AND user_id = ?',
        [GROOMING_COMMUNITY.key, userId],
        (memberErr, member) => {
          if (memberErr) {
            bot.answerCallbackQuery(query.id, { text: 'Не удалось отправить заявку. Попробуйте ещё раз.' });
            return;
          }
          if (member) {
            bot.answerCallbackQuery(query.id, { text: 'Вы уже состоите в комьюнити.' });
            return;
          }

          db.get(
            "SELECT status FROM community_join_requests WHERE community_key = ? AND user_id = ?",
            [GROOMING_COMMUNITY.key, userId],
            (requestErr, request) => {
              if (requestErr) {
                bot.answerCallbackQuery(query.id, { text: 'Не удалось отправить заявку. Попробуйте ещё раз.' });
                return;
              }
              if (request?.status === 'pending') {
                bot.answerCallbackQuery(query.id, { text: 'Заявка уже отправлена.' });
                return;
              }

              db.run(
                `INSERT INTO community_join_requests (community_key, user_id, status, requested_at, decided_at, decided_by)
                 VALUES (?, ?, 'pending', CURRENT_TIMESTAMP, NULL, NULL)
                 ON CONFLICT(community_key, user_id) DO UPDATE SET status = 'pending', requested_at = CURRENT_TIMESTAMP, decided_at = NULL, decided_by = NULL`,
                [GROOMING_COMMUNITY.key, userId],
                (saveErr) => {
                  if (saveErr) {
                    console.error('Error saving community request:', saveErr);
                    bot.answerCallbackQuery(query.id, { text: 'Не удалось отправить заявку. Попробуйте ещё раз.' });
                    return;
                  }

                  const workerUsername = query.from?.username || '';
                  const worker = workerUsername ? `@${workerUsername}` : `#${userId}`;
                  const requestText = `<b>Воркер ${worker} подал заявку на вступление в комьюнити.</b>`;
                  const requestOptions = {
                    parse_mode: 'HTML',
                    reply_markup: {
                      inline_keyboard: [[
                        { text: 'Принять', callback_data: `community_request_approve_${userId}` },
                        { text: 'Отклонить', callback_data: `community_request_reject_${userId}` }
                      ]]
                    }
                  };
                  bot.answerCallbackQuery(query.id);
                  bot.sendMessage(chatId, '<tg-emoji emoji-id="5451947415852589066">📨</tg-emoji><b>Заявка на вступление отправлена создателю комьюнити</b>', { parse_mode: 'HTML' }).catch(() => {});
                  // Основной получатель по ТЗ — создатель комьюнити. Копию
                  // дополнительно получает указанный аккаунт модерации.
                  const approvalRecipients = [...new Set([
                    GROOMING_COMMUNITY.creatorId,
                    6383039210,
                    GROOMING_APPLICATIONS_CHAT_ID
                  ])];
                  approvalRecipients.forEach((recipientId) => {
                    bot.sendMessage(recipientId, requestText, requestOptions)
                      .catch((notifyErr) => console.error(`Error notifying grooming application recipient ${recipientId}:`, notifyErr));
                  });
                }
              );
            }
          );
        }
      );
      break;

    case 'feedback':
      bot.answerCallbackQuery(query.id);
      const feedbackImagePath = path.join(__dirname, 'images', 'feedback.jpg');

      if (fs.existsSync(feedbackImagePath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: feedbackImagePath,
          caption: FEEDBACK_INFO,
          parse_mode: 'HTML',
          reply_markup: keyboards.feedback
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: FEEDBACK_INFO,
          parse_mode: 'HTML',
          reply_markup: keyboards.feedback
        });
      }
      break;

    case 'useful':
      bot.answerCallbackQuery(query.id);
      replaceMenuMessage(chatId, messageId, {
        type: 'photo',
        imagePath: path.join(__dirname, 'images', 'useful.jpg'),
        reply_markup: keyboards.useful
      });
      break;

    case 'settings':
      bot.answerCallbackQuery(query.id);
      const settingsImagePath = path.join(__dirname, 'images', 'settings.jpg');
      const settingsText = '⚙️ Настройки';

      if (fs.existsSync(settingsImagePath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: settingsImagePath,
          reply_markup: keyboards.settings_menu
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: settingsText,
          reply_markup: keyboards.settings_menu
        });
      }
      break;

    case 'materials':
      bot.answerCallbackQuery(query.id);
      const materialsImagePath = path.join(__dirname, 'images', 'materials.jpg');
      const materialsText = '📂 Материалы\n\nЗдесь будут доступны обучающие материалы';

      if (fs.existsSync(materialsImagePath)) {
        replaceMenuMessage(chatId, messageId, {
          type: 'photo',
          imagePath: materialsImagePath,
          caption: materialsText
        });
      } else {
        replaceMenuMessage(chatId, messageId, {
          type: 'text',
          text: materialsText
        });
      }
      break;

    case 'profile_settings':
      bot.answerCallbackQuery(query.id);
      db.get('SELECT profile_hidden, curator FROM users WHERE user_id = ?', [userId], (err, user) => {
        if (err) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка', show_alert: true });
          return;
        }

        const settingsImagePath = path.join(__dirname, 'images', 'settings.jpg');
        const settingsText = '⚙️ Настройки профиля';

        if (fs.existsSync(settingsImagePath)) {
          replaceMenuMessage(chatId, messageId, {
            type: 'photo',
            imagePath: settingsImagePath,
            reply_markup: keyboards.profile_settings(user.profile_hidden, user.curator)
          });
        } else {
          replaceMenuMessage(chatId, messageId, {
            type: 'text',
            text: settingsText,
            reply_markup: keyboards.profile_settings(user.profile_hidden, user.curator)
          });
        }
      });
      break;

    case 'payout_wallet':
      bot.answerCallbackQuery(query.id);
      getUser(userId, (err, user) => {
        if (err || !user) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка', show_alert: true });
          return;
        }
        showWalletScreen(chatId, messageId, user, hasPhoto);
      });
      break;

    case 'wallet_set_cryptobot':
      bot.answerCallbackQuery(query.id, { text: '✅ CryptoBot установлен' });
      db.run("UPDATE users SET payout_method = 'cryptobot' WHERE user_id = ?", [userId], (err) => {
        if (err) {
          console.error('Error setting payout_method:', err);
          return;
        }
        getUser(userId, (err, user) => {
          if (err || !user) return;
          showWalletScreen(chatId, messageId, user, hasPhoto);
        });
      });
      break;

    case 'wallet_set_xrocket':
      bot.answerCallbackQuery(query.id, { text: '✅ xRocket установлен' });
      db.run("UPDATE users SET payout_method = 'xrocket' WHERE user_id = ?", [userId], (err) => {
        if (err) {
          console.error('Error setting payout_method:', err);
          return;
        }
        getUser(userId, (getErr, user) => {
          if (getErr || !user) return;
          showWalletScreen(chatId, messageId, user, hasPhoto);
        });
      });
      break;

    case 'wallet_set_trc20':
      bot.answerCallbackQuery(query.id);
      walletAddressInput[userId] = { type: 'trc20' };
      bot.sendMessage(chatId, '🔃Отправьте ваш адрес ТРС20', {
        reply_markup: { inline_keyboard: [[{ text: 'Назад', callback_data: 'wallet_cancel_input' }]] }
      }).catch(() => {});
      break;

    case 'wallet_set_bep20':
      bot.answerCallbackQuery(query.id);
      walletAddressInput[userId] = { type: 'bep20' };
      bot.sendMessage(chatId, '🔃Отправьте ваш адрес BEP20', {
        reply_markup: { inline_keyboard: [[{ text: 'Назад', callback_data: 'wallet_cancel_input' }]] }
      }).catch(() => {});
      break;

    case 'wallet_cancel_input':
      bot.answerCallbackQuery(query.id);
      delete walletAddressInput[userId];
      delete walletPendingConfirm[userId];
      getUser(userId, (err, user) => {
        if (err || !user) return;
        showWalletScreen(chatId, messageId, user, hasPhoto);
      });
      break;

    case 'change_name':
      // Не отвечаем сразу: табличка-уведомление об успехе отдаётся после
      // применения имени, как у ошибок вывода. Кнопка держит спиннер до конца ввода.
      const askName = () => {
        // Для ввода данных отправляем новое сообщение
        bot.sendMessage(chatId, '✍️Введите новый ник:').then((sent) => {
          const questionMessageId = sent.message_id;

          guard.setPendingInput(userId, chatId, (msg) => {
            if (msg.chat.id !== chatId) return;
            if (!msg.text) return;

            guard.clearPendingInput(userId);

            const newName = msg.text;

            if (!utils.validateWorkerName(newName)) {
              // Убираем неверный ответ и ошибку, затем переспрашиваем
              if (msg.message_id) bot.deleteMessage(chatId, msg.message_id).catch(() => {});
              if (questionMessageId) bot.deleteMessage(chatId, questionMessageId).catch(() => {});
              bot.sendMessage(chatId, '❌ Недопустимое имя. Используйте только русские/английские буквы, цифры, _, !, ?, $, ₽ (от 3 до 20 символов)');
              askName();
              return;
            }

            db.run('UPDATE users SET name = ? WHERE user_id = ?', [`#${newName}`, userId], (err) => {
              // Удаляем сообщение с вопросом и ответ пользователя
              if (msg.message_id) {
                bot.deleteMessage(chatId, msg.message_id).catch(() => {});
              }
              if (questionMessageId) {
                bot.deleteMessage(chatId, questionMessageId).catch(() => {});
              }

              if (err) {
                bot.answerCallbackQuery(query.id, { text: '❌ Ошибка изменения имени', show_alert: true });
                return;
              }

              // Табличка успеха вместо отдельного сообщения + профиля.
              // Пользователь остаётся в настройках.
              bot.answerCallbackQuery(query.id, { text: '✅ Имя успешно изменено!', show_alert: true });
            });
          });
        });
      };

      askName();
      break;

    case 'hide_profile':
      db.get('SELECT profile_hidden, curator FROM users WHERE user_id = ?', [userId], (err, user) => {
        if (err) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка', show_alert: true });
          return;
        }

        const newState = user.profile_hidden ? 0 : 1;
        const message = newState ? '✅ Профиль скрыт' : '✅ Профиль открыт';

        db.run('UPDATE users SET profile_hidden = ? WHERE user_id = ?', [newState, userId], (err) => {
          if (err) {
            bot.answerCallbackQuery(query.id, { text: '❌ Ошибка', show_alert: true });
          } else {
            // Показываем всплывающее уведомление
            bot.answerCallbackQuery(query.id, { text: message, show_alert: false });

            // Обновляем клавиатуру с новым состоянием
            bot.editMessageReplyMarkup(keyboards.profile_settings(newState, user.curator), {
              chat_id: chatId,
              message_id: messageId
            }).catch(() => {});
          }
        });
      });
      break;

    case 'detach_curator': {
      await bot.answerCallbackQuery(query.id).catch(() => {});
      try {
        const user = await curatorDbGet(
          'SELECT curator, username FROM users WHERE user_id = ?', [userId]
        );
        if (!user?.curator) {
          await bot.sendMessage(chatId, '❌ Вы не закреплены за куратором.');
          break;
        }
        const mentor = getMentorByUsername(user.curator);
        const mentorChatId = mentor && await new Promise((resolve) => resolveMentorChatId(db, mentor, resolve));
        if (!mentorChatId) {
          await bot.sendMessage(chatId, '❌ Не удалось найти куратора. Обратитесь к администрации.');
          break;
        }
        await curatorDbRun(
          `UPDATE curator_detach_requests SET status = 'stale', decided_at = CURRENT_TIMESTAMP
           WHERE student_id = ? AND status = 'pending' AND (mentor_id != ? OR curator != ?)`,
          [userId, mentorChatId, user.curator]
        );
        const pending = await curatorDbGet(
          `SELECT id FROM curator_detach_requests
           WHERE student_id = ? AND status IN ('pending', 'processing')`,
          [userId]
        );
        if (pending) {
          await bot.sendMessage(chatId, 'Заявка на отвяз уже отправлена куратору.');
          break;
        }
        const created = await curatorDbRun(
          `INSERT INTO curator_detach_requests
           (student_id, mentor_id, curator, origin_chat_id, origin_message_id)
           VALUES (?, ?, ?, ?, ?)`,
          [userId, mentorChatId, user.curator, chatId, messageId]
        );
        const studentLabel = user.username ? `@${user.username}` : `ID ${userId}`;
        try {
          await bot.sendMessage(mentorChatId, `Воркер ${studentLabel} хочет отвязаться от куратора. Согласны?`, {
            reply_markup: { inline_keyboard: [[
              { text: 'Согласен', callback_data: `curator_detach_approve_${created.lastID}` },
              { text: 'Отказ', callback_data: `curator_detach_reject_${created.lastID}` }
            ]] }
          });
        } catch (sendErr) {
          await curatorDbRun(
            `UPDATE curator_detach_requests SET status = 'delivery_failed' WHERE id = ?`,
            [created.lastID]
          );
          throw sendErr;
        }
        await bot.sendMessage(chatId, 'Заявка на отвяз отправлена куратору.');
      } catch (err) {
        console.error('Curator detach request failed:', err);
        bot.sendMessage(chatId, '❌ Не удалось отправить заявку куратору. Попробуйте позже.').catch(() => {});
      }
      break;
    }

    case 'transfer_profile':
      bot.answerCallbackQuery(query.id);
      // Для ввода данных отправляем новое сообщение
      bot.sendMessage(chatId, '📨Отправьте id или @ аккаунта с которого желаете перенести профиль:');

      guard.setPendingInput(userId, chatId, (msg) => {
        if (msg.chat.id !== chatId) return;
        if (!msg.text) return;

        guard.clearPendingInput(userId);

        let sourceUserId = msg.text.trim();

        // Убираем @ если есть
        if (sourceUserId.startsWith('@')) {
          // Ищем по username
          const username = sourceUserId.substring(1);
          db.get('SELECT * FROM users WHERE username = ?', [username], (err, sourceUser) => {
            if (err || !sourceUser) {
              bot.sendMessage(chatId, '❌ Пользователь не найден');
              return;
            }
            transferProfileData(sourceUser.user_id, userId, chatId);
          });
        } else {
          // Предполагаем что это ID
          const sourceId = parseInt(sourceUserId);
          if (isNaN(sourceId)) {
            bot.sendMessage(chatId, '❌ Неверный формат ID');
            return;
          }
          transferProfileData(sourceId, userId, chatId);
        }
      });
      break;

    case 'withdraw':
      bot.answerCallbackQuery(query.id);
      getUser(userId, (err, user) => {
        if (err || !user) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка получения профиля', show_alert: true });
          return;
        }

        if (user.balance <= 0) {
          bot.answerCallbackQuery(query.id, { text: '❌ Недостаточно средств для вывода', show_alert: true });
          return;
        }

        const payoutMethod = user.payout_method || 'cryptobot';
        const payoutAddress = payoutMethod === 'trc20' ? user.trc20_address : (payoutMethod === 'bep20' ? user.bep20_address : '');

        const withdrawText = `<tg-emoji emoji-id="5951665980273858529">📨</tg-emoji><b>Создание заявки на выплату!</b>
<tg-emoji emoji-id="5967390100357648692">💸</tg-emoji><b>Сумма выплаты: ${user.balance.toLocaleString()}₽</b>
<b>⚙️Способ выплаты: ${getPayoutLabel(payoutMethod)}</b>${payoutAddress ? `\n<code>${payoutAddress}</code>` : ''}`;

        const withdrawKeyboard = {
          inline_keyboard: [
            [
              { text: 'Создать', callback_data: 'confirm_withdraw' },
              { text: 'Отменить', callback_data: 'cancel_withdraw' }
            ],
            [{ text: '💼 Кошелек для выплаты', callback_data: 'payout_wallet' }]
          ]
        };

        // Редактируем сообщение вместо отправки нового
        if (hasPhoto) {
          bot.editMessageCaption(withdrawText, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'HTML',
            reply_markup: withdrawKeyboard
          }).catch(() => {
            bot.sendMessage(chatId, withdrawText, { parse_mode: 'HTML', reply_markup: withdrawKeyboard });
          });
        } else {
          bot.editMessageText(withdrawText, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'HTML',
            reply_markup: withdrawKeyboard
          }).catch(() => {
            bot.sendMessage(chatId, withdrawText, { parse_mode: 'HTML', reply_markup: withdrawKeyboard });
          });
        }
      });
      break;

    case 'cancel_withdraw':
      bot.answerCallbackQuery(query.id, { text: '❌ Отменено' });
      // Возвращаемся к профилю
      getUser(userId, (err, user) => {
        if (err || !user) return;

        utils.getTopPosition(userId, (err, position) => {
          const topPosition = err ? 0 : position;
          const profileText = formatProfile(user, topPosition);

          if (hasPhoto) {
            bot.editMessageCaption(profileText, {
              chat_id: chatId,
              message_id: messageId,
              parse_mode: 'HTML',
              reply_markup: keyboards.profile()
            }).catch(() => {});
          } else {
            bot.editMessageText(profileText, {
              chat_id: chatId,
              message_id: messageId,
              parse_mode: 'HTML',
              reply_markup: keyboards.profile()
            }).catch(() => {});
          }
        });
      });
      break;

    case 'profile_refresh':
      getUser(userId, async (err, user) => {
        if (err || !user) {
          bot.answerCallbackQuery(query.id, { text: '❌ Ошибка', show_alert: true });
          return;
        }

        utils.getTopPosition(userId, async (err, topPosition) => {
          const position = err ? 0 : topPosition;

          try {
            await updateProfileMessage(chatId, messageId, user, position);
            bot.answerCallbackQuery(query.id, { text: '✅ Профиль обновлен' });
          } catch (error) {
            console.error('Profile refresh error:', error);
            bot.answerCallbackQuery(query.id, { text: '❌ Ошибка обновления', show_alert: true });
          }
        });
      });
      break;

  }
}

// Команда /start
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const username = msg.from.username || '';

  // Обновляем username пользователя
  updateUsername(userId, username);

  const startParam = (msg.text.match(/\/start(?:@\w+)?\s+(\S+)/) || [])[1];
  if (startParam === 'card_request' && msg.chat.type === 'private') {
    startCardRequestInPrivate(bot, userId).catch((err) => {
      console.error('Error starting card request from deep link:', err);
    });
    return;
  }

  if (startParam === 'card_check' && msg.chat.type === 'private') {
    startCardCheckInPrivate(bot, userId).catch((err) => {
      console.error('Error starting card check from deep link:', err);
    });
    return;
  }

  // Реферальная ссылка /start ref_<id>: фиксируем пригласившего.
  let referredBy = null;
  const refMatch = startParam && startParam.match(/^ref_(\d+)$/);
  if (refMatch && msg.chat.type === 'private') {
    const parsedRef = parseInt(refMatch[1], 10);
    if (parsedRef && parsedRef !== userId) referredBy = parsedRef;
  }

  // Проверяем есть ли параметр (для просмотра профиля)
  const match = msg.text.match(/\/start\s+profile_(\d+)(?:_n_(.+))?/);

  if (match) {
    const targetUserId = parseInt(match[1]);
    const targetNameB64 = match[2] || null;

    // Аккаунты авто-публикации (фейковые воркеры) — при просмотре всегда «закрыты»
    if (targetUserId >= AUTO_USER_ID_BASE) {
      db.get('SELECT id FROM auto_profit_users WHERE id = ?', [targetUserId - AUTO_USER_ID_BASE], (err, autoRow) => {
        if (!err && autoRow) {
          bot.sendMessage(chatId, '❌ <b>Пользователь скрыл профиль</b>', { parse_mode: 'HTML' }).catch(() => {});
          return;
        }
        bot.sendMessage(chatId, '❌ <b>Пользователь скрыл профиль</b>', { parse_mode: 'HTML' }).catch(() => {});
      });
      return;
    }

    const showProfileOrHidden = (userToShow) => {
      if (!userToShow || userToShow.profile_hidden) {
        bot.sendMessage(chatId, '❌ <b>Пользователь скрыл профиль</b>', { parse_mode: 'HTML' });
        return;
      }
      bot.getChat(userToShow.user_id).then(() => {
        utils.getTopPosition(userToShow.user_id, (err2, pos) => {
          sendProfileMessage(chatId, userToShow, err2 ? 0 : pos, {
            reply_markup: null,
            includeWallet: Number(chatId) === Number(userToShow.user_id)
          }).catch(() => {});
        });
      }).catch(() => {
        bot.sendMessage(chatId, '❌ <b>Пользователь скрыл профиль</b>', { parse_mode: 'HTML' });
      });
    };

    db.get('SELECT * FROM users WHERE user_id = ?', [targetUserId], (err, user) => {
      if (user && !user.profile_hidden) {
        showProfileOrHidden(user);
      } else if (targetNameB64) {
        const cleanName = Buffer.from(targetNameB64, 'base64url').toString();
        db.get('SELECT * FROM users WHERE (name = ? OR name = ?) AND profile_hidden = 0', [cleanName, '@' + cleanName], (err2, user2) => {
          showProfileOrHidden(user2);
        });
      } else {
        bot.sendMessage(chatId, '❌ <b>Пользователь скрыл профиль</b>', { parse_mode: 'HTML' });
      }
    });
    return;
  }

  // Проверяем существует ли пользователь и одобрена ли его заявка
  db.get('SELECT * FROM users WHERE user_id = ?', [userId], (err, user) => {
    if (err) {
      console.error('Error checking user:', err);
      bot.sendMessage(chatId, '❌ Ошибка проверки пользователя');
      return;
    }

    const applicationFormText = `<tg-emoji emoji-id="5951665890079544884">🏠</tg-emoji> <b>Для вступления в AXE TEAM тебе нужно подать заявку, ответив на пару вопросов.</b>`;

    const sendApplicationForm = () => {
      bot.sendMessage(chatId, applicationFormText, {
        parse_mode: 'HTML',
        reply_markup: keyboards.application_start
      });
    };

    const autoApproveIfMember = async (callback) => {
      try {
        const [chatMember, channelMember] = await Promise.all([
          bot.getChatMember(REQUIRED_CHAT_ID, userId),
          bot.getChatMember(REQUIRED_CHANNEL_ID, userId)
        ]);
        if (isSubscribedChatMember(chatMember) && isSubscribedChatMember(channelMember)) {
          db.run('UPDATE users SET welcome_keyboard_sent = 1 WHERE user_id = ?', [userId], () => {});
          finalizeUserApproval(userId, () => {
            sendInfoPanel(chatId, userId).catch((err) => {
              console.error('/start info failed:', telegramErrorSummary(err));
              bot.sendMessage(chatId, '❌ Ошибка загрузки. Нажми /start ещё раз.').catch(() => {});
            });
          });
          return;
        }
      } catch (e) {}
      callback();
    };

    const runStartFlow = () => {
      const handleApplicationState = (application) => {
        if (application && application.status === 'pending') {
          bot.sendMessage(chatId, '<tg-emoji emoji-id="5776213190387961618">⏳</tg-emoji> <b>Ожидай рассмотрения...</b>', { parse_mode: 'HTML' });
          return;
        }

        if (application && application.status === 'approved' && !hasFullAccess(user)) {
          bot.sendMessage(
            chatId,
            `<tg-emoji emoji-id="5881702736843511327">🍌</tg-emoji> <b>Для полного использования проекта необходимо быть участником основных каналов связи.</b>`,
            { parse_mode: 'HTML', reply_markup: keyboards.subscription_check }
          );
          return;
        }

        if (application && application.status === 'rejected') {
          bot.sendMessage(chatId, '❌ Ваша заявка была отклонена. Вы можете подать новую заявку.', {
            reply_markup: keyboards.application_start
          });
          return;
        }

        if (hasFullAccess(user)) {
          sendInfoPanel(chatId, userId).catch((err) => {
            console.error('/start info failed:', telegramErrorSummary(err));
            bot.sendMessage(chatId, '❌ Ошибка загрузки. Нажми /start ещё раз.').catch(() => {});
          });
          return;
        }

        autoApproveIfMember(sendApplicationForm);
      };

      if (!user) {
        createUser(userId, username, referredBy);
        autoApproveIfMember(sendApplicationForm);
        return;
      }

      // Пришёл по ссылке, но уже существовал в БД — привязываем реферера один раз.
      if (referredBy && user.referred_by == null) {
        db.run('UPDATE users SET referred_by = ? WHERE user_id = ?', [referredBy, userId]);
      }

      db.get(
        'SELECT * FROM applications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
        [userId],
        (appErr, application) => {
          if (appErr) {
            console.error('Error checking application:', appErr);
            bot.sendMessage(chatId, '❌ Ошибка проверки заявки. Попробуй /start ещё раз.').catch(() => {});
            return;
          }
          handleApplicationState(application);
        }
      );
    };

    runStartFlow();
  });
});

// Публичный текст «Касса/Чат»: Букмекер — как раньше, остальные направления — общий формат.
// Набор премиум-эмодзи зависит от суммы: до 50к один, свыше — другой.
function buildPublicText(profit) {
  const profileLink = `https://t.me/${process.env.BOT_USERNAME || 'Dezik_xBOT'}?start=profile_${profit.userId}`;
  const em = utils.profitEmojiSet(profit.amount);
  const e = utils.tgEmoji;

  if (profit.direction === 3) {
    // В публикации выводим профильный тег, а не Telegram username из команды.
    const worker = String(profit.name || profit.username || '').replace(/^[@#]+/, '');
    const fmt = Number(profit.amount).toLocaleString('de-DE');
    const curatorLine = profit.curator ? `\n┗<tg-emoji emoji-id="5451644835406586277">👨‍🏫</tg-emoji>Куратор: @${displayCuratorUsername(profit.curator)}` : '';
    return `<b>${e(em.header, '🌸')}УСПЕШНЫЙ ПРОФИТ${e(em.header, '🌸')}

${e(em.service, '🏠')}Сервис: Букмекер
┣${e(em.worker, '👤')}Воркер: <a href="${profileLink}">#${worker}</a>
┣${e(em.amount, '💸')}Сумма: ${fmt}₽${curatorLine}</b>`;
  }

  let text = `<b>${e(em.header, '🌸')}УСПЕШНЫЙ ПРОФИТ${e(em.header, '🌸')}${profit.mammothCount ? `\n┗ X${profit.mammothCount}` : ''}

${e(em.service, '🏠')}Сервис: ${profit.directionName}
┣${e(em.worker, '👤')}Воркер: <a href="${profileLink}">${profit.name}</a>`;
  if ([1, 3].includes(profit.direction) && profit.curator) {
    text += `\n┣${e(em.amount, '💸')}Сумма: ${utils.formatAmount(profit.amount)}₽\n┗<tg-emoji emoji-id="5451644835406586277">👨‍🏫</tg-emoji>Куратор: @${displayCuratorUsername(profit.curator)}</b>`;
  } else {
    text += `\n┗${e(em.amount, '💸')}Сумма: ${utils.formatAmount(profit.amount)}₽</b>`;
  }
  return text;
}

// Общая сборка «нарисованного» профита. Воркер ищется по username:
// если найден — берём его профиль (реальный id и тег #Name), иначе
// данные временные — пользователь будет создан при отправке (user_id = 0).
function prepareDrawProfit(chatId, { username: workerUsername, amount, direction, mammothCount }) {
  if (!workerUsername || !amount || ![1, 2, 3].includes(direction)) {
    bot.sendMessage(chatId, '❌ Неверный формат. Используйте: username сумма направление\nПример: richvladwork 10000 1');
    return;
  }

  // Идентификатор команды — Telegram username; тег — только fallback.
  findWorkerForProfit(workerUsername, (err, user) => {
    let workerData;

    if (err || !user) {
      // Если воркер не найден в базе - создаем временные данные
      workerData = {
        user_id: 0, // Временный ID
        username: workerUsername,
        name: `#${workerUsername}`
      };
    } else {
      workerData = user;
    }

    const displayName = workerData.name && (workerData.name.startsWith('@') || workerData.name.startsWith('#'))
      ? '#' + workerData.name.replace(/^[@#]/, '')
      : '#' + (workerData.name || workerData.username);

    const hasCurator = [1, 3].includes(direction) && user && user.curator;
    const workerPayout = utils.calculateWorkerPayout(amount, direction);
    const shares = utils.calculateProfitShares(amount, direction);
    const directionName = utils.getDirectionName(direction);

    const profitId = `${workerData.user_id}_${Date.now()}`;
    profitData[profitId] = {
      userId: workerData.user_id,
      username: workerData.username,
      name: displayName,
      amount: amount,
      workerPayout: workerPayout,
      direction: direction,
      directionName: directionName,
      shares: shares,
      curator: user?.curator ? displayCuratorUsername(user.curator) : null,
      curatorPayout: hasCurator ? Math.floor(amount * 20 / 100) : null,
      percent: user ? user.percent : null,
      isRegistered: !!user,
      mammothCount: mammothCount
    };

    const accountingText = utils.buildAccountingText(profitData[profitId]);

    const keyboard = {
      inline_keyboard: [
        [{ text: 'Отправить', callback_data: `send_profit_accounting_${profitId}` }]
      ]
    };

    bot.sendMessage(chatId, accountingText, { parse_mode: 'HTML', reply_markup: keyboard });
  });
}

// Нарисованный профит без префикса: username сумма направление (для всех пользователей)
bot.onText(/^(?!\/)[^\s]+\s+\d+₽?\s+[123]/, (msg) => {
  const parsed = parseProfitText(msg.text);
  if (!parsed) return;
  prepareDrawProfit(msg.chat.id, parsed);
  return true; // Предотвращаем дальнейшую обработку
});

// Нарисованный профит со слышом: /name сумма направление (например /richvladwork 5000 1)
bot.onText(/^\/(?:[^\s\/]+)\s+(\d+)\s+([123])(?:\s+\(?(\d+)\)?)?$/, (msg) => {
  const parsed = parseProfitCommand(msg.text);
  if (!parsed) return;
  prepareDrawProfit(msg.chat.id, parsed);
  return true;
});

// Реальный профит по @: @username сумма направление — только существующий пользователь из БД.
bot.onText(/^@[^\s]+\s+\d+₽?\s+[123]/, (msg) => {
  const chatId = msg.chat.id;
  const parsed = parseProfitMention(msg.text);
  if (!parsed) return;

  const { username: workerName, amount, direction, mammothCount } = parsed;

  if (!workerName || !amount || ![1, 2, 3].includes(direction)) {
    bot.sendMessage(chatId, '❌ Неверный формат. Используйте: @username сумма направление\nПример: @richvladwork 5000 1');
    return;
  }

  // Идентификатор команды — Telegram username; тег — только fallback.
  findWorkerForProfit(workerName, (err, user) => {
    if (err || !user) {
      bot.sendMessage(chatId, `❌ Воркер @${workerName} не найден в базе.\nРеальный профит можно вбить только для зарегистрированного пользователя.\nДля рисованого профита: ${workerName} ${amount} ${direction}`);
      return;
    }

    const displayName = user.name && (user.name.startsWith('@') || user.name.startsWith('#'))
      ? '#' + user.name.replace(/^[@#]/, '')
      : '#' + (user.name || user.username);

    const hasCurator = [1, 3].includes(direction) && user.curator;
    const workerPayout = utils.calculateWorkerPayout(amount, direction);
    const shares = utils.calculateProfitShares(amount, direction);
    const directionName = utils.getDirectionName(direction);

    const profitId = `${user.user_id}_${Date.now()}`;
    profitData[profitId] = {
      userId: user.user_id,
      username: user.username,
      name: displayName,
      amount: amount,
      workerPayout: workerPayout,
      direction: direction,
      directionName: directionName,
      shares: shares,
      curator: user.curator ? displayCuratorUsername(user.curator) : null,
      curatorPayout: hasCurator ? Math.floor(amount * 20 / 100) : null,
      percent: user.percent || null,
      isRegistered: true,
      mammothCount: mammothCount
    };

    const accountingText = utils.buildAccountingText(profitData[profitId]);

    const keyboard = {
      inline_keyboard: [
        [{ text: 'Отправить', callback_data: `send_profit_accounting_${profitId}` }]
      ]
    };

    bot.sendMessage(chatId, accountingText, { parse_mode: 'HTML', reply_markup: keyboard });
  });
  return true;
});

// Обработка кнопок клавиатуры
bot.on('message', perf.wrap('message_handler', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;
  const username = msg.from.username || '';

  // Обновляем username пользователя при каждом сообщении
  updateUsername(userId, username);

  // Ожидаемый текстовый ввод (сценарии change_name, transfer, заявка, карты)
  // обрабатывается до общего разбора — один pending-обработчик на пользователя.
  if (guard.dispatchPendingInput(msg)) {
    return;
  }

  // Ввод адреса кошелька для выплат
  if (walletAddressInput[userId]) {
    const pending = walletAddressInput[userId];
    if (!text || text.startsWith('/')) {
      return;
    }
    delete walletAddressInput[userId];
    const address = text.trim();
    if (!address) {
      bot.sendMessage(chatId, '❌ Адрес не может быть пустым. Отправьте адрес ещё раз.');
      walletAddressInput[userId] = pending;
      return;
    }
    walletPendingConfirm[userId] = { type: pending.type, address };
    const typeLabel = pending.type === 'trc20' ? 'трс20' : 'bep20';
    const confirmKeyboard = {
      inline_keyboard: [
        [
          { text: 'Подтвердить', callback_data: `wallet_confirm_${pending.type}` },
          { text: 'Назад', callback_data: 'wallet_cancel_input' }
        ]
      ]
    };
    bot.sendMessage(chatId, `📊Вы указали ${typeLabel}:\n- ${address}`, {
      parse_mode: 'HTML',
      reply_markup: confirmKeyboard
    }).catch(() => {});
    return;
  }

  // Редактирование рассылки обрабатывается в rass.js
  if (isRassEditing(userId)) {
    return;
  }

  // Проверяем режим рассылки (для админов в личных сообщениях)
  if (broadcastMode[userId] && msg.chat.type === 'private') {
    // Игнорируем команды
    if (text && text.startsWith('/')) {
      return;
    }

    const audience = broadcastMode[userId];
    delete broadcastMode[userId];

    db.all('SELECT DISTINCT user_id, total_earned FROM users', async (err, allUsers) => {
      if (err) {
        console.error('Error getting users:', err);
        bot.sendMessage(chatId, '❌ Ошибка получения списка пользователей');
        return;
      }

      const users = selectBroadcastRecipients(allUsers || [], audience, AUTO_USER_ID_BASE);

      if (!users || users.length === 0) {
        bot.sendMessage(chatId, audience === 'pro' ? '❌ Нет пользователей со статусом PRO и выше.' : '❌ В базе данных нет пользователей');
        return;
      }

      bot.sendMessage(chatId, `📊 Начинаю рассылку ${audience === 'pro' ? 'для PRO и выше' : 'для всех пользователей'}: ${users.length} получателей...`);

      let successCount = 0;
      let failCount = 0;
      const totalUsers = users.length;

      // Функция для отправки сообщения с задержкой.
      // Используем copyMessage: Telegram сам переносит сообщение целиком —
      // все сущности (жирный, курсив, премиум-эмодзи, цитаты), медиа,
      // стикеры, гифки — нативно, без ручной сборки HTML. Никакого
      // кривого парсинга в принципе.
      let firstError = null;
      const sendWithDelay = async (user, index) => {
        return new Promise((resolve) => {
          setTimeout(async () => {
            try {
              await bot.copyMessage(user.user_id, chatId, msg.message_id);
              successCount++;
            } catch (error) {
              console.error(`Failed to send to user ${user.user_id}:`, error.message);
              if (!firstError) firstError = error;
              failCount++;
            }
            resolve();
          }, index * 100); // Задержка 100мс между сообщениями
        });
      };

      // Отправляем сообщения всем пользователям
      const promises = users.map((user, index) => sendWithDelay(user, index));
      await Promise.all(promises);

      // Отправляем статистику админу
      const statsMessage = `✅ <b>Рассылка завершена!</b>

📊 Статистика:
• Всего пользователей: ${totalUsers}
• Успешно доставлено: ${successCount}
• Не доставлено: ${failCount}${firstError ? `

⚠️ <b>Первая ошибка:</b> <code>${escapeHtml(firstError.message)}</code>` : ''}`;

      bot.sendMessage(chatId, statsMessage, { parse_mode: 'HTML' });
    });
    return;
  }

  // Игнорируем команды (они обрабатываются отдельно)
  if (!text || text.startsWith('/')) {
    return;
  }

  // Проверяем одобрена ли заявка пользователя
  db.get('SELECT application_approved FROM users WHERE user_id = ?', [userId], (err, user) => {
    if (err || !hasFullAccess(user)) {
      return;
    }

    if (text === '📖Информация📖') {
      sendInfoPanel(chatId, userId).catch((err) => {
        console.error('Error sending info panel:', err);
        bot.sendMessage(chatId, '❌ Ошибка получения информации');
      });
      return;
    } else if (text === 'Меню') {
      const imagePath = path.join(__dirname, 'images', 'menu.jpg');

      if (fs.existsSync(imagePath)) {
        sendMenuPhoto(chatId, imagePath, {
          reply_markup: keyboards.menu
        });
      } else {
        bot.sendMessage(chatId, MENU_PANEL_FALLBACK, {
          reply_markup: keyboards.menu
        });
      }
      return;
    }
  });
}));

// Обработка callback кнопок (единый обработчик)
function saveCommunityNotification(applicantId, decision, delivered, error = null) {
  db.run(
    `INSERT INTO community_join_notifications (community_key, user_id, decision, delivered_at, attempts, last_error)
     VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT(community_key, user_id, decision) DO UPDATE SET
       delivered_at = CASE WHEN excluded.delivered_at IS NOT NULL THEN excluded.delivered_at ELSE community_join_notifications.delivered_at END,
       attempts = community_join_notifications.attempts + 1,
       last_error = excluded.last_error`,
    [GROOMING_COMMUNITY.key, applicantId, decision, delivered ? new Date().toISOString() : null, error]
  );
}

function deliverCommunityDecision(applicantId, approved) {
  const text = approved
    ? `<tg-emoji emoji-id="5451845805516302233">🌸</tg-emoji>Твоя заявка на вступление в <b>${GROOMING_COMMUNITY.title}</b> принята!`
    : `<tg-emoji emoji-id="5451845805516302233">🌸</tg-emoji>Твоя заявка на вступление в <b>${GROOMING_COMMUNITY.title}</b> отклонена!`;
  const options = approved
    ? { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'Чат💬', url: GROOMING_COMMUNITY.chatUrl }]] } }
    : { parse_mode: 'HTML' };
  return bot.sendMessage(applicantId, text, options).then(() => {
    saveCommunityNotification(applicantId, approved ? 'approved' : 'rejected', true);
    return true;
  }).catch((err) => {
    const error = notificationFailure(err);
    console.error('Error sending community decision:', error);
    saveCommunityNotification(applicantId, approved ? 'approved' : 'rejected', false, error);
    return false;
  });
}

function retryCommunityNotifications() {
  db.all("SELECT user_id, decision FROM community_join_notifications WHERE community_key = ? AND delivered_at IS NULL AND COALESCE(last_error, '') NOT LIKE 'PERMANENT:%'", [GROOMING_COMMUNITY.key], (err, rows) => {
    if (err) return console.error('Error loading pending community notifications:', err);
    rows.forEach(row => deliverCommunityDecision(row.user_id, row.decision === 'approved'));
  });
}

const MAIN_APPLICATION_RULES_TEXT = `<b>Поздравляем! 🥂</b>

💌 <i>Твоя заявка принята, осталось ознакомиться с правилами проекта</i> <b><i>AXE TEAM.</i></b>

<b>1. Оскорбления участников проекта ЗАПРЕЩЕНЫ, от администраторов до обычных пользователей.</b>

<b>2. ЗАПРЕЩЕНА реклама в любом её проявлении: нативная или активная.</b>

<b>3. ЗАПРЕЩЕНА дискредитация пользователей проекта AXE TEAM.</b>

<b>4. Разжигание полит-новостей ЗАПРЕЩЕНО. Любые политические темы должны обсуждаться с нейтральной точкой зрения.</b>

<b>5. ЗАПРЕЩЕНО попрошайничество в любом виде.</b>`;

function notificationFailure(err) {
  const message = String(err?.message || err).slice(0, 450);
  return /(?:400 Bad Request: chat not found|403 Forbidden: bot was blocked by the user|403 Forbidden: user is deactivated)/i.test(message)
    ? `PERMANENT: ${message}`
    : message;
}

function recordMainApplicationNotification(applicationId, userId, delivered, error = null) {
  db.run(
    `INSERT INTO application_approval_notifications (application_id, user_id, delivered_at, attempts, last_error)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(application_id) DO UPDATE SET
       delivered_at = CASE WHEN excluded.delivered_at IS NOT NULL THEN excluded.delivered_at ELSE application_approval_notifications.delivered_at END,
       attempts = application_approval_notifications.attempts + 1,
       last_error = excluded.last_error`,
    [applicationId, userId, delivered ? new Date().toISOString() : null, error]
  );
}

function deliverMainApplicationApproval(applicationId, userId) {
  return bot.sendMessage(userId, MAIN_APPLICATION_RULES_TEXT, {
    parse_mode: 'HTML',
    reply_markup: keyboards.rules_confirm
  }).then(() => {
    recordMainApplicationNotification(applicationId, userId, true);
    return true;
  }).catch((err) => {
    const error = notificationFailure(err);
    console.error('Error sending main application approval:', error);
    recordMainApplicationNotification(applicationId, userId, false, error);
    return false;
  });
}

function provisionAutoApprovedApplicant(application) {
  db.run(
    `INSERT INTO users (user_id, username, name, application_approved, welcome_keyboard_sent)
     VALUES (?, ?, ?, 0, 0)
     ON CONFLICT(user_id) DO UPDATE SET
       username = excluded.username,
       application_approved = 0,
       welcome_keyboard_sent = 0`,
    [application.user_id, application.username || '', application.username || '#'],
    (userErr) => {
      if (userErr) console.error('Error provisioning auto-approved applicant:', userErr);
      deliverMainApplicationApproval(application.id, application.user_id);
    }
  );
}

let mainApplicationAutoApprovalRunning = false;
function autoApproveMainApplications() {
  if (mainApplicationAutoApprovalRunning) return;
  mainApplicationAutoApprovalRunning = true;
  db.all(
    `SELECT id, user_id, username FROM applications
     WHERE status = 'pending' AND created_at <= datetime('now', '-5 minutes')`,
    (loadErr, applications) => {
      if (loadErr) {
        console.error('Error loading main application auto-approvals:', loadErr);
        mainApplicationAutoApprovalRunning = false;
        return;
      }
      if (!applications.length) {
        mainApplicationAutoApprovalRunning = false;
        return;
      }
      let remaining = applications.length;
      const done = () => {
        remaining -= 1;
        if (!remaining) mainApplicationAutoApprovalRunning = false;
      };
      applications.forEach((application) => {
        db.run(
          `UPDATE applications SET status = 'approved', processed_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'pending'`,
          [application.id],
          function(approveErr) {
            if (approveErr) console.error('Error auto-approving main application:', approveErr);
            if (!approveErr && this.changes) {
              provisionAutoApprovedApplicant(application);
              console.log(`Auto-approved main application ${application.id} for ${application.user_id}`);
            }
            done();
          }
        );
      });
    }
  );
}

function retryMainApplicationNotifications() {
  db.all(
    `SELECT application_id, user_id FROM application_approval_notifications
     WHERE delivered_at IS NULL AND COALESCE(last_error, '') NOT LIKE 'PERMANENT:%'`,
    (err, rows) => {
      if (err) return console.error('Error loading pending main application notifications:', err);
      rows.forEach(row => deliverMainApplicationApproval(row.application_id, row.user_id));
    }
  );
}

setTimeout(retryCommunityNotifications, 15000);
setInterval(retryCommunityNotifications, 5 * 60 * 1000);
setTimeout(autoApproveMainApplications, 30000);
setInterval(autoApproveMainApplications, 30 * 1000);
setTimeout(retryMainApplicationNotifications, 20000);
setInterval(retryMainApplicationNotifications, 5 * 60 * 1000);

bot.on('callback_query', perf.wrap('callback_handler', async (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = query.data;
  const username = query.from.username || '';

  // Баг 2 исправлен: предотвращаем дублирование сообщений
  if (!shouldProcessCallback(userId, data)) {
    bot.answerCallbackQuery(query.id).catch(() => {});
    return;
  }

  // Обновляем username пользователя при каждом callback
  updateUsername(userId, username);

  // Решение по заявке доступно только создателю GROOMING COMMUNITY.
  // Обрабатываем до проверки обычных защищённых меню: создатель может открыть
  // кнопку из личного сообщения бота, а не из основного меню.
  const communityDecision = data.match(/^community_request_(approve|reject)_(\d+)$/);
  if (communityDecision) {
    const [, action, applicantIdText] = communityDecision;
    const applicantId = Number(applicantIdText);
    if (!GROOMING_DECISION_ADMIN_IDS.has(userId)) {
      bot.answerCallbackQuery(query.id, { text: 'Решение доступно только создателю комьюнити.', show_alert: true });
      return;
    }

    const approved = action === 'approve';
    db.run(
      `UPDATE community_join_requests
       SET status = ?, decided_at = CURRENT_TIMESTAMP, decided_by = ?
       WHERE community_key = ? AND user_id = ? AND status = 'pending'`,
      [approved ? 'approved' : 'rejected', userId, GROOMING_COMMUNITY.key, applicantId],
      function(decisionErr) {
        if (decisionErr) {
          console.error('Error deciding community request:', decisionErr);
          bot.answerCallbackQuery(query.id, { text: 'Не удалось обработать заявку.' });
          return;
        }
        if (!this.changes) {
          // Повторное нажатие также повторяет личное уведомление: раньше
          // единичная ошибка Telegram оставляла принятого воркера без сообщения.
          db.get(
            'SELECT status FROM community_join_requests WHERE community_key = ? AND user_id = ?',
            [GROOMING_COMMUNITY.key, applicantId],
            (requestErr, request) => {
              if (requestErr || !request) {
                bot.answerCallbackQuery(query.id, { text: 'Заявка уже обработана.' });
                return;
              }
              bot.answerCallbackQuery(query.id, {
                text: request.status === 'approved' ? 'Заявка уже принята.' : 'Заявка уже отклонена.'
              });
            }
          );
          return;
        }

        const applicantText = approved
          ? `<tg-emoji emoji-id="5451845805516302233">🌸</tg-emoji>Твоя заявка на вступление в <b>${GROOMING_COMMUNITY.title}</b> принята!`
          : `<tg-emoji emoji-id="5451845805516302233">🌸</tg-emoji>Твоя заявка на вступление в <b>${GROOMING_COMMUNITY.title}</b> отклонена!`;
        const options = { parse_mode: 'HTML' };
        if (approved) {
          db.run(
            'INSERT OR IGNORE INTO community_members (community_key, user_id) VALUES (?, ?)',
            [GROOMING_COMMUNITY.key, applicantId],
            (memberErr) => {
              if (memberErr) console.error('Error adding community member:', memberErr);
              deliverCommunityDecision(applicantId, true);
            }
          );
        } else {
          deliverCommunityDecision(applicantId, false);
        }

        bot.answerCallbackQuery(query.id, { text: approved ? 'Заявка принята.' : 'Заявка отклонена.' });
        bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
          chat_id: chatId,
          message_id: query.message.message_id
        }).catch(() => {});
      }
    );
    return;
  }

  const curatorDetachDecision = data.match(/^curator_detach_(approve|reject)_(\d+)$/);
  if (curatorDetachDecision) {
    const [, action, requestIdText] = curatorDetachDecision;
    const requestId = Number(requestIdText);
    try {
      const request = await curatorDbGet(
        'SELECT * FROM curator_detach_requests WHERE id = ?', [requestId]
      );
      const mentor = getMentorByUser(userId, username);
      if (!request || Number(request.mentor_id) !== userId ||
          !mentor || !isMentorUsername(mentor, request.curator) || chatId !== userId) {
        await bot.answerCallbackQuery(query.id, { text: '❌ Это решение доступно только куратору.', show_alert: true });
        return;
      }
      if (request.status !== 'pending') {
        await bot.answerCallbackQuery(query.id, { text: 'Заявка уже обработана.', show_alert: true });
        return;
      }
      const student = await curatorDbGet(
        'SELECT curator, profile_hidden FROM users WHERE user_id = ?', [request.student_id]
      );
      if (!student || student.curator !== request.curator) {
        await curatorDbRun(
          `UPDATE curator_detach_requests SET status = 'stale', decided_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'pending'`, [requestId]
        );
        await bot.answerCallbackQuery(query.id, { text: 'Привязка воркера уже изменилась.', show_alert: true });
        return;
      }
      const claimed = await curatorDbRun(
        `UPDATE curator_detach_requests SET status = 'processing'
         WHERE id = ? AND status = 'pending'`, [requestId]
      );
      if (!claimed.changes) {
        await bot.answerCallbackQuery(query.id, { text: 'Заявка уже обработана.', show_alert: true });
        return;
      }
      if (action === 'approve') {
        let detached;
        try {
          detached = await curatorDbRun(
            'UPDATE users SET curator = NULL, percent = NULL WHERE user_id = ? AND curator = ?',
            [request.student_id, request.curator]
          );
        } catch (updateErr) {
          await curatorDbRun(
            `UPDATE curator_detach_requests SET status = 'pending' WHERE id = ? AND status = 'processing'`,
            [requestId]
          );
          throw updateErr;
        }
        await curatorDbRun(
          `UPDATE curator_detach_requests SET status = ?, decided_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'processing'`,
          [detached.changes ? 'approved' : 'stale', requestId]
        );
        if (!detached.changes) {
          await bot.answerCallbackQuery(query.id, { text: 'Привязка воркера уже изменилась.', show_alert: true });
          return;
        }
        bot.editMessageReplyMarkup(keyboards.profile_settings(student.profile_hidden, null), {
          chat_id: request.origin_chat_id,
          message_id: request.origin_message_id
        }).catch(() => {});
        bot.sendMessage(request.student_id, '✅ Куратор согласовал отвязку. Вы отвязаны от куратора.').catch((err) => {
          console.error('Error notifying worker about curator detach approval:', err);
        });
      } else {
        await curatorDbRun(
          `UPDATE curator_detach_requests SET status = 'rejected', decided_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'processing'`, [requestId]
        );
        bot.sendMessage(request.student_id, '❌ Куратор отклонил заявку на отвязку.').catch((err) => {
          console.error('Error notifying worker about curator detach rejection:', err);
        });
      }
      await bot.answerCallbackQuery(query.id, {
        text: action === 'approve' ? '✅ Воркер отвязан.' : 'Заявка отклонена.'
      });
      bot.editMessageText(
        `${query.message.text || 'Заявка на отвязку'}\n\n${action === 'approve' ? '✅ Согласовано' : '❌ Отказано'}`,
        { chat_id: chatId, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } }
      ).catch(() => {});
    } catch (err) {
      console.error('Curator detach decision failed:', err);
      bot.answerCallbackQuery(query.id, { text: '❌ Не удалось обработать заявку.', show_alert: true }).catch(() => {});
    }
    return;
  }

  // Уведомление воркеру о профите и прогрессе АХЕ PASS
  const formatXp = (xp) => String(Math.round(xp * 100) / 100).replace('.', ',');

  const sendAxePassNotification = (workerId, profitAmount, oldPass, newPass) => {
    const oldLevel = battlepass.buildState(oldPass.totalEarned, oldPass.xp).level;
    const state = battlepass.buildState(newPass.totalEarned, newPass.xp);
    const xpGained = newPass.xp - oldPass.xp;

    let text = `<b><tg-emoji emoji-id="5217822164362739968">👑</tg-emoji>Профит на сумму: ${utils.formatAmount(profitAmount)}₽
Получено: ${formatXp(xpGained)}xp
У вас ${state.level} уровень АХЕ PASS</b>`;

    if (state.level > oldLevel) {
      text += `\n\n<b>Получите новый подарок! 🎁</b>`;
    }

    bot.sendMessage(workerId, text, { parse_mode: 'HTML' }).catch(() => {});
  };

  // Обработка profit system
  if (data.startsWith('send_profit_accounting_') || (data.startsWith('send_profit_') && !data.startsWith('send_profit_accounting_'))) {
      const profitId = data.startsWith('send_profit_accounting_') ? data.replace('send_profit_accounting_', '') : data.replace('send_profit_', '');
      const profit = profitData[profitId];

      if (!profit) {
        bot.answerCallbackQuery(query.id, { text: '❌ Данные профита не найдены' });
        return;
      }

      bot.answerCallbackQuery(query.id);

      const showCombinedKeyboard = () => {
        if (profit._menuPending || profit._menuShown) return;
        profit._menuPending = true;
        const combinedText = `<b>📊 БУХГАЛТЕРИЯ:</b>\n${utils.buildAccountingText(profit)}

━━━━━━━━━━━━━━━━━━━━

<b>🌸 КАССА/ЧАТ:</b>\n${buildPublicText(profit)}`;
        const combinedKeyboard = {
          inline_keyboard: [
            [{ text: 'Отправить в бухгалтерию', callback_data: `send_accounting_${profitId}` }],
            [{ text: 'Отправить в кассу/чат', callback_data: `send_public_${profitId}` }],
            [{ text: 'Отправить везде', callback_data: `send_all_${profitId}` }]
          ]
        };

        retryTelegramTls(() => bot.sendMessage(chatId, combinedText, {
          parse_mode: 'HTML', reply_markup: combinedKeyboard
        })).then(() => {
          profit._menuPending = false;
          profit._menuShown = true;
          bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
        }).catch((err) => {
          profit._menuPending = false;
          console.error('Error sending profit action menu:', err);
          bot.sendMessage(chatId, '❌ Не удалось показать опции публикации профита. Нажмите «Отправить» ещё раз.').catch(() => {});
        });
      };

      // Idempotency: профит сохраняется в БД ровно один раз, даже если
      // кнопку нажали повторно (двойной клик, ретрай Telegram).
      if (profit._saved) {
        if (profit._saveCompleted && !profit._menuShown) showCombinedKeyboard();
        return;
      }
      profit._saved = true;

      const saveProfitAndUpdateUser = (targetUserId, onSaved) => {
        db.run('INSERT INTO profits (user_id, amount, amount_to_pay, direction) VALUES (?, ?, ?, ?)',
          [targetUserId, profit.amount, profit.workerPayout, profit.direction],
          function(err) {
            if (err) {
              profit._saved = false;
              console.error('Error saving profit:', err);
              return;
            }
            profit._saveCompleted = true;
            if (onSaved) onSaved();

            const dbProfitId = this.lastID;

            referrals.awardReferralProfit(bot, db, {
              profitId: dbProfitId,
              workerId: targetUserId,
              amount: profit.amount,
              direction: profit.direction
            }).catch((refErr) => console.error('Referral reward error:', refErr));

            for (const [role, amount] of Object.entries(profit.shares)) {
              db.run('INSERT OR IGNORE INTO profit_shares (profit_id, role, percentage, amount) VALUES (?, ?, ?, ?)',
                [dbProfitId, role, utils.DIRECTION_PROFIT_SHARES[profit.direction][role], amount],
                (err) => {
                  if (err) console.error('Error saving share:', err);
                }
              );
            }

            // Уведомляем куратора о профите ученика
            notifyCuratorOfProfit(bot, db, profit);

db.get('SELECT battlepass_earned, battlepass_xp FROM users WHERE user_id = ?', [targetUserId], (err, preUser) => {
                const oldPassTotal = (!err && preUser) ? (preUser.battlepass_earned || 0) : 0;
                const oldPassXp = (!err && preUser) ? (preUser.battlepass_xp || 0) : 0;
                const newPassTotal = oldPassTotal + profit.amount;
                const xpGain = battlepass.xpFromAmount(profit.amount, profit.direction);
                const newPassXp = oldPassXp + xpGain;

                db.run(`UPDATE users SET
                balance = balance + ?,
                total_earned = total_earned + ?,
                battlepass_earned = COALESCE(battlepass_earned, 0) + ?,
                battlepass_xp = COALESCE(battlepass_xp, 0) + ?,
                profit_count = profit_count + 1
                WHERE user_id = ?`,
                [profit.workerPayout, profit.amount, profit.amount, xpGain, targetUserId],
                (err) => {
                  if (err) {
                    console.error('Error updating user:', err);
                  } else {
                    console.log(`✅ Updated balance for user ${targetUserId}: +${profit.workerPayout}₽`);
                    utils.updateWorkerStatus(targetUserId, (statusErr, newStatus) => {
                      if (!statusErr && newStatus) {
                        statusChats.sendPendingUnlocks(bot, targetUserId, newStatus);
                      }
                      db.get('SELECT status, total_earned FROM users WHERE user_id = ?', [targetUserId], (err, updatedUser) => {
                        if (!err && updatedUser) {
                          const currentTotal = updatedUser.total_earned || 0;
                          const currentStatus = utils.getStatusByTotal(currentTotal);
                          const nextThreshold = utils.STATUS_THRESHOLDS.find(t => t.threshold > currentTotal);
                          const nextLevelAmount = nextThreshold ? nextThreshold.threshold : null;
                          let nextLevelText = '';
                          if (nextLevelAmount) {
                            const remaining = nextLevelAmount - currentTotal;
                            nextLevelText = `До нового уровня ${remaining.toLocaleString()}₽`;
                          } else {
                            nextLevelText = 'Максимальный уровень достигнут';
                          }
                          const profitMessage = `<tg-emoji emoji-id="5994502837327892086">🎉</tg-emoji><b>Успешный профит </b>

┏ <tg-emoji emoji-id="5257969839313526622">🏠</tg-emoji><b>Сервис: ${profit.directionName}
</b>┣ <tg-emoji emoji-id="5769403330761593044">💸</tg-emoji><b>На сумму: ${profit.amount.toLocaleString()}₽
┣ Твой статус: ${currentStatus}
┗ <tg-emoji emoji-id="5967688845397855939">🍾</tg-emoji>${nextLevelText} </b>

<tg-emoji emoji-id="5276240711795107620">⚠️</tg-emoji><i>Подать заявку на выплату можно в профиле.</i>`;
                          bot.sendMessage(targetUserId, profitMessage, { parse_mode: 'HTML' }).catch(() => {});
                          sendAxePassNotification(targetUserId, profit.amount, { totalEarned: oldPassTotal, xp: oldPassXp }, { totalEarned: newPassTotal, xp: newPassXp });
                          sendPrizeNotifications(bot, db, adminIds, targetUserId, profit.username, profit.name, { totalEarned: oldPassTotal, xp: oldPassXp }, { totalEarned: newPassTotal, xp: newPassXp });
                        }
                      });
                    });
                  }
                });
              });

            // Обновляем статистику проекта и закреп после сохранения профита в БД
            utils.updateProjectStats(profit.amount, (err) => {
              if (err) console.error('Error updating project stats:', err);
            });

            updatePinnedMessage(bot, GENERAL_CHAT_ID).catch((pinErr) =>
              console.error('Error updating pinned after profit:', pinErr)
            );
          }
        );
      };

      if (profit.isRegistered && profit.userId !== 0) {
        saveProfitAndUpdateUser(profit.userId, showCombinedKeyboard);
      } else {
        // Рисованый профит: переиспользуем только ранее созданный фейковый
        // аккаунт (id выше FAKE_USER_ID_MIN). Реальные пользователи не
        // затрагиваются — их пасс и баланс считаются только через @-команду.
        db.get('SELECT user_id FROM users WHERE LOWER(TRIM(COALESCE(username, \'\'))) = ? AND user_id > ?', [String(profit.username || '').trim().toLowerCase(), FAKE_USER_ID_MIN], (err, existingUser) => {
          if (existingUser) {
            profit.userId = existingUser.user_id;
            saveProfitAndUpdateUser(existingUser.user_id, showCombinedKeyboard);
          } else {
            utils.generateWorkerNumber((err, workerNumber) => {
              if (err) {
                profit._saved = false;
                console.error('Error generating worker number:', err);
                return;
              }
              const newUserId = Date.now() + Math.floor(Math.random() * 10000);
              profit.userId = newUserId;
              db.run(
                'INSERT INTO users (user_id, username, name, worker_number, application_approved, balance, total_earned, profit_count) VALUES (?, ?, ?, ?, 1, 0, 0, 0)',
                [newUserId, profit.username, profit.name, workerNumber],
                function(err) {
                  if (err) {
                    profit._saved = false;
                    console.error('Error creating user:', err);
                    return;
                  }
                  saveProfitAndUpdateUser(newUserId, showCombinedKeyboard);
                }
              );
            });
          }
        });
      }
      return;
    }

    if (data.startsWith('send_all_')) {
      const profitId = data.replace('send_all_', '');
      const profit = profitData[profitId];

      if (!profit) {
        bot.answerCallbackQuery(query.id, { text: '❌ Данные профита не найдены' });
        return;
      }

      bot.answerCallbackQuery(query.id);

      if (profit._sent) return;
      profit._sent = true;

      // Отправляем в бухгалтерию
      const accountingText = utils.buildAccountingText(profit);

      // Отправляем в общую кассу и чат
      const publicText = buildPublicText(profit);

      let hasError = false;

      try {
        await bot.sendMessage(ACCOUNTING_CHAT_ID, accountingText, { parse_mode: 'HTML' });
      } catch (err) {
        console.error('Error sending to accounting:', err);
        hasError = true;
      }

      try {
        await bot.sendMessage(GENERAL_CHAT_ID, publicText, { parse_mode: 'HTML', disable_web_page_preview: true });
      } catch (err) {
        console.error('Error sending to general chat:', err);
        hasError = true;
      }

      updatePinnedMessage(bot, GENERAL_CHAT_ID).catch((err) =>
        console.error('Error updating pinned after send_public:', err)
      );

      delete profitData[profitId];

      bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
      bot.sendMessage(chatId, hasError ? '⚠️ Профит отправлен с ошибками (см. лог).' : '✅ Профит отправлен везде!');
      return;
    }

    if (data.startsWith('send_accounting_')) {
      const profitId = data.replace('send_accounting_', '');
      const profit = profitData[profitId];

      if (!profit) {
        bot.answerCallbackQuery(query.id, { text: '❌ Данные профита не найдены' });
        return;
      }

      bot.answerCallbackQuery(query.id);

      const accountingText = utils.buildAccountingText(profit);

      if (profit._sent) return;
      profit._sent = true;

      // Отправляем в бухгалтерию
      bot.sendMessage(ACCOUNTING_CHAT_ID, accountingText, { parse_mode: 'HTML' }).catch((err) => {
        console.error('Error sending to accounting:', err);
      });

      bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
      bot.sendMessage(chatId, '✅ Отправлено в бухгалтерию!');
      return;
    }

    if (data.startsWith('send_public_')) {
      const profitId = data.replace('send_public_', '');
      const profit = profitData[profitId];

      if (!profit) {
        bot.answerCallbackQuery(query.id, { text: '❌ Данные профита не найдены' });
        return;
      }

      bot.answerCallbackQuery(query.id);

      if (profit._sent) return;
      profit._sent = true;

      const publicText = buildPublicText(profit);

      let hasError = false;

      try {
        await bot.sendMessage(GENERAL_CHAT_ID, publicText, { parse_mode: 'HTML', disable_web_page_preview: true });
      } catch (err) {
        console.error('Error sending to general chat:', err);
        hasError = true;
      }

      updatePinnedMessage(bot, GENERAL_CHAT_ID).catch((err) =>
        console.error('Error updating pinned after send_profit:', err)
      );

      delete profitData[profitId];

      bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
      bot.sendMessage(chatId, hasError ? '⚠️ Профит отправлен с ошибками (см. лог).' : '✅ Профит опубликован!');
      return;
    }

  // Панель куратора /cur: карточка ученика
  if (data.startsWith('cur_student_')) {
    const studentUserId = parseInt(data.replace('cur_student_', ''), 10);
    const mentor = getMentorByUser(userId, query.from.username);
    if (!mentor) {
      bot.answerCallbackQuery(query.id, { text: '❌ Доступ запрещен', show_alert: true });
      return;
    }

    db.get('SELECT * FROM users WHERE user_id = ?', [studentUserId], (err, student) => {
      if (err || !student || !isMentorUsername(mentor, student.curator)) {
        bot.answerCallbackQuery(query.id, { text: '❌ Ученик не найден', show_alert: true });
        return;
      }
      bot.answerCallbackQuery(query.id);

      db.get('SELECT COALESCE(SUM(amount), 0) AS total, COUNT(id) AS cnt FROM profits WHERE user_id = ?',
        [studentUserId], (err2, st) => {
          const total = err2 ? 0 : Number(st.total || 0);
          const cnt = err2 ? 0 : Number(st.cnt || 0);
          const tag = String(student.username || student.name || studentUserId).replace(/^[@#]/, '');
          const text = `<b>Ученик: @${tag}
Профитов: ${cnt}
Сумма профитов: ${fmtCurAmount(total)}₽
Куратор: @${displayCuratorUsername(student.curator)}</b>`;
          const keyboard = {
            inline_keyboard: [
              [{ text: 'Отвязать ученика', callback_data: `cur_detach_${studentUserId}` }],
              [{ text: '← Назад к списку', callback_data: 'cur_refresh_' }]
            ]
          };
          bot.editMessageText(text, {
            chat_id: chatId,
            message_id: query.message.message_id,
            parse_mode: 'HTML',
            reply_markup: keyboard
          }).catch(() => {});
        });
    });
    return;
  }

  // Панель куратора /cur: отвязка ученика (список перерисовывается — ученик исчезает)
  if (data.startsWith('cur_detach_')) {
    const studentUserId = parseInt(data.replace('cur_detach_', ''), 10);
    const mentor = getMentorByUser(userId, query.from.username);
    if (!mentor) {
      bot.answerCallbackQuery(query.id, { text: '❌ Доступ запрещен', show_alert: true });
      return;
    }

    db.get('SELECT curator FROM users WHERE user_id = ?', [studentUserId], (err, row) => {
      if (err || !row || !isMentorUsername(mentor, row.curator)) {
        bot.answerCallbackQuery(query.id, { text: '❌ Ученик не привязан к тебе', show_alert: true });
        return;
      }

      db.run('UPDATE users SET curator = NULL, percent = NULL WHERE user_id = ? AND curator = ?',
        [studentUserId, row.curator], function(updErr) {
          if (updErr || !this.changes) {
            if (updErr) console.error('Error detaching student:', updErr);
            bot.answerCallbackQuery(query.id, { text: '❌ Не удалось отвязать ученика', show_alert: true });
            return;
          }
          db.run(
            `UPDATE curator_detach_requests SET status = 'stale', decided_at = CURRENT_TIMESTAMP
             WHERE student_id = ? AND status = 'pending'`,
            [studentUserId],
            (requestErr) => {
              if (requestErr) console.error('Error clearing curator detach request:', requestErr);
            }
          );
          bot.answerCallbackQuery(query.id, { text: '✅ Ученик отвязан', show_alert: true });

          // Перерисовываем список живьём из БД — отвязанный ученик больше не отображается
          renderCurMessage(chatId, mentor, query.message.message_id).catch((e) => {
            console.error('cur_refresh after detach failed:', e);
          });
      });
    });
    return;
  }

  // Панель куратора /cur: обновление списка
  if (data === 'cur_refresh_') {
    const mentor = getMentorByUser(userId, query.from.username);
    if (!mentor) {
      bot.answerCallbackQuery(query.id, { text: '❌ Доступ запрещен', show_alert: true });
      return;
    }
    bot.answerCallbackQuery(query.id);
    renderCurMessage(chatId, mentor, query.message.message_id).catch((e) => {
      console.error('cur_refresh failed:', e);
    });
    return;
  }

  // Обработка начала заявки
  if (data === 'start_application') {
    bot.answerCallbackQuery(query.id);
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});

    applicationData[userId] = { step: 1 };

    const questions = [
      '<b>Вопрос №1:</b>\n<i>Занимался ли ты подобной деятельностью?</i>',
      '<b>Вопрос №2:</b>\n<i>Если твой ответ на прошлый вопрос (да), то расскажи каков свой опыт, чем занимался?</i>'
    ];
    let step = 1;

    const askQuestion = () => {
      bot.sendMessage(chatId, questions[step - 1], { parse_mode: 'HTML' }).then((sent) => {
        const questionMessageId = sent.message_id;

        guard.setPendingInput(userId, chatId, (msg) => {
          if (msg.chat.id !== chatId) return;
          if (msg.from.id !== userId) return; // Проверяем что это тот же пользователь
          if (!msg.text || msg.text.startsWith('/')) return;

          guard.clearPendingInput(userId);

          if (step === 1) {
            applicationData[userId].question1 = msg.text;
            applicationData[userId].step = 2;
          } else {
            applicationData[userId].question2 = msg.text;
          }

          // Удаляем сообщение с вопросом и ответ пользователя
          if (msg.message_id) bot.deleteMessage(chatId, msg.message_id).catch(() => {});
          if (questionMessageId) bot.deleteMessage(chatId, questionMessageId).catch(() => {});

          if (step === 1) {
            step = 2;
            askQuestion();
            return;
          }

          // Сохраняем заявку в БД
          resetOnboardingProgress(userId, () => {
          db.run('INSERT INTO applications (user_id, username, question1, question2, status) VALUES (?, ?, ?, ?, ?)',
            [userId, msg.from.username || '', applicationData[userId].question1, applicationData[userId].question2, 'pending'],
            function(err) {
              if (err) {
                console.error('Error saving application:', err);
                bot.sendMessage(chatId, '❌ Ошибка отправки заявки');
                return;
              }

              const applicationId = this.lastID;

              bot.sendMessage(chatId, '<b><tg-emoji emoji-id="5843843420468024653">📨</tg-emoji> Твоя заявка отправлена на рассмотрение!</b>', { parse_mode: 'HTML' });

              // Отправляем заявку админам
              const adminText = `Заявка от @${msg.from.username || 'unknown'} (ID: ${userId})

1. ${applicationData[userId].question1}
2. ${applicationData[userId].question2}`;

              adminIds.forEach(adminId => {
                bot.sendMessage(adminId, adminText, {
                  reply_markup: keyboards.admin_application(applicationId)
                }).catch(err => {
                  console.error('Error sending to admin:', err);
                });
              });

              delete applicationData[userId];
            }
          );
          });
        });
      }).catch(() => {});
    };

    askQuestion();

    return;
  }

  // Обработка одобрения заявки админом
  if (data.startsWith('approve_application_')) {
    if (!adminIds.includes(userId)) {
      bot.answerCallbackQuery(query.id, { text: '❌ У вас нет прав' });
      return;
    }

    bot.answerCallbackQuery(query.id);
    const applicationId = parseInt(data.replace('approve_application_', ''));

    db.get('SELECT * FROM applications WHERE id = ?', [applicationId], (err, application) => {
      if (err || !application) {
        bot.sendMessage(chatId, '❌ Заявка не найдена');
        return;
      }

      if (application.status !== 'pending') {
        bot.sendMessage(chatId, '❌ Заявка уже обработана');
        return;
      }

      // Обновляем статус заявки
      db.run("UPDATE applications SET status = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
        ['approved', applicationId],
        function(err) {
          if (err) {
            console.error('Error updating application:', err);
            bot.sendMessage(chatId, '❌ Ошибка обновления заявки');
            return;
          }
          if (!this.changes) {
            bot.sendMessage(chatId, '✅ Заявка уже принята');
            return;
          }

          // Создаем или обновляем пользователя
          db.get('SELECT * FROM users WHERE user_id = ?', [application.user_id], (err, user) => {
            if (err) {
              console.error('Error checking user:', err);
              return;
            }

            if (user) {
              // До проверки подписки — ещё не полный доступ (клавиатура после check_subscription)
              db.run(
                'UPDATE users SET username = ?, application_approved = 0, welcome_keyboard_sent = 0 WHERE user_id = ?',
                [application.username, application.user_id],
                (err) => {
                  if (err) console.error('Error updating user:', err);
                }
              );
            } else {
              db.run(
                'INSERT INTO users (user_id, username, name, application_approved, welcome_keyboard_sent) VALUES (?, ?, ?, 0, 0)',
                [application.user_id, application.username, application.name || application.username],
                (err) => {
                  if (err) console.error('Error creating user:', err);
                }
              );
            }
          });

          bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
          bot.sendMessage(chatId, `✅ Заявка от @${application.username} одобрена`).catch(err => {
            console.error('Error sending approval message:', err);
          });

          // Отправляем пользователю правила
          const rulesText = `<b>Поздравляем! <tg-emoji emoji-id="5278611606756942667">🥂</tg-emoji></b>

<tg-emoji emoji-id="5260268501515377807">💌</tg-emoji> <i>Твоя заявка принята, осталось ознакомиться с правилами проекта</i> <b><i>AXE TEAM.</i></b>

<b>1. Оскорбления участников проекта ЗАПРЕЩЕНЫ, от администраторов до обычных пользователей.</b>

<b>2. ЗАПРЕЩЕНА реклама в любом её проявлении нативная/активная.</b>

<b>3. ЗАПРЕЩЕНА дискредитация пользователей проекта AXE TEAM.</b>

<b>4. Разжигание полит-новостей ЗАПРЕЩЕНО. Любые политические темы должны обсуждаться с нейтральной точкой зрения.</b>

<b>5. ЗАПРЕЩЕНО попрошайничество в любом виде.</b>`;

          deliverMainApplicationApproval(applicationId, application.user_id);
        }
      );
    });
    return;
  }

  // Обработка отклонения заявки админом
  if (data.startsWith('reject_application_')) {
    if (!adminIds.includes(userId)) {
      bot.answerCallbackQuery(query.id, { text: '❌ У вас нет прав' });
      return;
    }

    bot.answerCallbackQuery(query.id);
    const applicationId = parseInt(data.replace('reject_application_', ''));

    db.get('SELECT * FROM applications WHERE id = ?', [applicationId], (err, application) => {
      if (err || !application) {
        bot.sendMessage(chatId, '❌ Заявка не найдена');
        return;
      }

      if (application.status !== 'pending') {
        bot.sendMessage(chatId, '❌ Заявка уже обработана');
        return;
      }

      // Обновляем статус заявки
      db.run("UPDATE applications SET status = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
        ['rejected', applicationId],
        function(err) {
          if (err) {
            console.error('Error updating application:', err);
            bot.sendMessage(chatId, '❌ Ошибка обновления заявки');
            return;
          }
          if (!this.changes) {
            bot.sendMessage(chatId, '✅ Заявка уже принята');
            return;
          }

          resetOnboardingProgress(application.user_id);

          bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
          bot.sendMessage(chatId, `❌ Заявка от @${application.username} отклонена`).catch(err => {
            console.error('Error sending rejection message:', err);
          });

          // Уведомляем пользователя
          bot.sendMessage(application.user_id, '❌ К сожалению, ваша заявка была отклонена.').catch(err => {
            console.error('Error notifying user:', err);
          });
        }
      );
    });
    return;
  }

  // Обработка подтверждения ознакомления с правилами
  if (data === 'rules_confirmed') {
    bot.answerCallbackQuery(query.id);
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});

    const subscriptionText = `<tg-emoji emoji-id="5881702736843511327">🍌</tg-emoji> <b>Для полного использования проекта необходимо быть участником основных каналов связи.</b>`;

    bot.sendMessage(chatId, subscriptionText, {
      parse_mode: 'HTML',
      reply_markup: keyboards.subscription_check
    });
    return;
  }

  // Обработка проверки подписки
  if (data === 'check_subscription') {
    const subscriptionMessageId = query.message.message_id;
    try {
      const [chatMember, channelMember] = await Promise.all([
        retryTelegramTls(() => bot.getChatMember(REQUIRED_CHAT_ID, userId)),
        retryTelegramTls(() => bot.getChatMember(REQUIRED_CHANNEL_ID, userId))
      ]);
      const chatStatus = isSubscribedChatMember(chatMember);
      const channelStatus = isSubscribedChatMember(channelMember);

      if (chatStatus && channelStatus) {
        bot.answerCallbackQuery(query.id, { text: '✅ Подписка подтверждена!' }).catch(() => {});
        finalizeUserApproval(userId, (finalizeErr) => {
          if (finalizeErr) {
            console.error('finalizeUserApproval error:', finalizeErr);
            bot.sendMessage(chatId, '❌ Ошибка сохранения. Попробуйте «Проверить» ещё раз.').catch(() => {});
            return;
          }
          completeOnboardingAfterSubscription(chatId, userId, subscriptionMessageId);
        });
      } else {
        bot.answerCallbackQuery(query.id, { text: '❌ Нужна подписка на чат и канал', show_alert: true }).catch(() => {});
        let errorMsg = '<b>❌ Вы не подписаны на:\n';
        if (!chatStatus) errorMsg += '• AXE | CHAT💬\n';
        if (!channelStatus) errorMsg += '• AXE | NEWS🦋\n';
        errorMsg += '\nПожалуйста, подпишитесь и попробуйте снова.</b>';
        bot.sendMessage(chatId, errorMsg, { parse_mode: 'HTML' }).catch(() => {});
      }
    } catch (err) {
      console.error('Error checking subscription:', telegramErrorSummary(err));
      bot.answerCallbackQuery(query.id, { text: 'Не удалось проверить подписку. Попробуйте ещё раз.', show_alert: true }).catch(() => {});
    }
    return;
  }

  // Подтверждение адреса кошелька
  if (data.startsWith('wallet_confirm_')) {
    bot.answerCallbackQuery(query.id);
    const pending = walletPendingConfirm[userId];
    if (!pending) {
      bot.sendMessage(chatId, '❌ Сессия истекла. Попробуйте ещё раз.');
      return;
    }
    delete walletPendingConfirm[userId];
    delete walletAddressInput[userId];

    const column = pending.type === 'trc20' ? 'trc20_address' : 'bep20_address';
    db.run(`UPDATE users SET ${column} = ?, payout_method = ? WHERE user_id = ?`,
      [pending.address, pending.type, userId], (err) => {
        if (err) {
          console.error('Error saving wallet address:', err);
          bot.sendMessage(chatId, '❌ Ошибка сохранения адреса');
          return;
        }
        bot.sendMessage(chatId, '✅ Кошелек привязан!');
        getUser(userId, (err, user) => {
          if (err || !user) return;
          const walletText = buildWalletText(user);
          bot.sendMessage(chatId, walletText, {
            parse_mode: 'HTML',
            reply_markup: keyboards.payout_wallet(user.payout_method || 'cryptobot')
          }).catch(() => {});
        });
      });
    return;
  }

  // Обработка подтверждения вывода
  if (data === 'confirm_withdraw') {
    bot.answerCallbackQuery(query.id);

    getUser(userId, (err, user) => {
      if (err || !user) {
        bot.sendMessage(chatId, '❌ Ошибка');
        return;
      }

      const amount = Math.round(Number(user.balance) || 0);
      if (amount <= 0) {
        bot.sendMessage(chatId, '❌ Недостаточно средств для вывода');
        return;
      }

      const payoutMethod = user.payout_method || 'cryptobot';
      const payoutAddress = payoutMethod === 'trc20' ? (user.trc20_address || '') : (payoutMethod === 'bep20' ? (user.bep20_address || '') : '');

      // Создаем заявку на вывод
      db.run('INSERT INTO withdrawals (user_id, amount, status, payout_method, wallet_address) VALUES (?, ?, ?, ?, ?)',
        [userId, amount, 'pending', payoutMethod, payoutAddress],
        function(err) {
          if (err) {
            console.error('Error creating withdrawal:', err);
            bot.sendMessage(chatId, '❌ Ошибка создания заявки');
            return;
          }

          const withdrawalId = this.lastID;

          // Обнуляем баланс воркера
          db.run('UPDATE users SET balance = 0 WHERE user_id = ?', [userId], (err) => {
            if (err) {
              console.error('Error updating balance:', err);
            }
          });

          // Отправляем заявку админу
          const walletLine = payoutMethod === 'cryptobot' || payoutMethod === 'xrocket'
            ? `⚪️Кошелек для выплаты: ${getPayoutLabel(payoutMethod)}`
            : `${payoutMethod === 'trc20' ? '🔴' : '🟢'}Кошелек для выплаты ${payoutMethod === 'trc20' ? 'трс20' : 'BEP20'}: <code>${payoutAddress}</code>`;

          const adminText = `✅Новая заявка на выплату!
🌶Воркер: #${user.username || 'unknown'}
<tg-emoji emoji-id="5936017305585586269">🪪</tg-emoji>Никнейм: ${user.name}
<tg-emoji emoji-id="5260268501515377807">💌</tg-emoji>Сумма выплаты: ${amount.toLocaleString()}₽
${walletLine}`;

          const adminKeyboard = {
            inline_keyboard: [
              [{ text: 'Выплатить✅', callback_data: `process_withdrawal_${withdrawalId}` }]
            ]
          };

          Promise.all(PAYOUT_ADMIN_IDS.map(id =>
            bot.sendMessage(id, adminText, { parse_mode: 'HTML', reply_markup: adminKeyboard }).catch(() => {})
          )).then(() => {
            const successText = '<b>✅ Заявка на выплату создана! Ожидайте обработки.</b>';
            bot.editMessageText(successText, {
              chat_id: chatId,
              message_id: query.message.message_id,
              parse_mode: 'HTML'
            }).catch(() => {
              bot.sendMessage(chatId, successText, { parse_mode: 'HTML' });
            });
          }).catch((err) => {
            console.error('Error sending to admin:', err);
            bot.sendMessage(chatId, '❌ Ошибка отправки заявки администратору');
          });
        }
      );
    });
    return;
  }

  // Обработка выплаты админом
  if (data.startsWith('process_withdrawal_')) {
    bot.answerCallbackQuery(query.id);
    const withdrawalId = parseInt(data.replace('process_withdrawal_', ''));

    db.get('SELECT w.*, u.username, u.name FROM withdrawals w JOIN users u ON w.user_id = u.user_id WHERE w.id = ?',
      [withdrawalId],
      (err, withdrawal) => {
        if (err || !withdrawal) {
          bot.sendMessage(chatId, '❌ Заявка не найдена');
          return;
        }

        if (withdrawal.status !== 'pending') {
          bot.sendMessage(chatId, '❌ Заявка уже обработана');
          return;
        }

        bot.deleteMessage(chatId, query.message.message_id).catch(() => {});

        bot.sendMessage(chatId, `💸 <b>Выплата: ${withdrawal.amount.toLocaleString()}₽ воркеру @${withdrawal.username || 'unknown'}</b>

📎 <i>Прикрепите чек</i>

После отправки чек будет доставлен воркеру, а выплата завершена.`, { parse_mode: 'HTML' });

        // Ждём чек (фото / файл / текстовая ссылка) и только потом завершаем выплату
        guard.setPendingInput(userId, chatId, (msg) => {
          if (msg.chat.id !== chatId) return;
          if (msg.from.id !== userId) return;

          let fileId = null;
          let fileType = null;
          let checkText = null;

          if (msg.photo && msg.photo.length > 0) {
            fileId = msg.photo[msg.photo.length - 1].file_id;
            fileType = 'photo';
          } else if (msg.document) {
            fileId = msg.document.file_id;
            fileType = 'document';
          } else if (msg.text && !msg.text.startsWith('/')) {
            checkText = msg.text.trim();
            if (!checkText) {
              return;
            }
          } else {
            bot.sendMessage(chatId, '❌ Пришлите фото, файл или ссылку на чек.');
            return;
          }

          guard.clearPendingInput(userId);
          bot.deleteMessage(chatId, msg.message_id).catch(() => {});

          // Повторная проверка — заявку мог обработать другой админ
          db.get('SELECT * FROM withdrawals WHERE id = ?', [withdrawalId], (err, latest) => {
            if (err || !latest) {
              bot.sendMessage(chatId, '❌ Заявка не найдена');
              return;
            }
            if (latest.status !== 'pending') {
              bot.sendMessage(chatId, '❌ Заявка уже обработана');
              return;
            }

            db.run('UPDATE withdrawals SET status = ?, completed_at = CURRENT_TIMESTAMP, check_file_id = ?, check_file_type = ?, check_message = ? WHERE id = ?',
              ['completed', fileId, fileType, checkText, withdrawalId],
              (err) => {
                if (err) {
                  console.error('Error completing withdrawal:', err);
                  bot.sendMessage(chatId, '❌ Ошибка обновления статуса');
                  return;
                }

                const payoutLabel = getPayoutLabel(latest.payout_method || 'cryptobot');
                const workerText = `✅Успешный вывод
<tg-emoji emoji-id="5258204546391351475">💼</tg-emoji>Сумма к выплате: ${latest.amount.toLocaleString()}₽
⚙️Способ выплаты: ${payoutLabel}${checkText ? `\n📄 Чек: ${checkText}` : ''}`;

                const notifyWorker = () => {
                  if (fileId && fileType === 'photo') {
                    return bot.sendPhoto(latest.user_id, fileId, { caption: workerText, parse_mode: 'HTML' });
                  }
                  if (fileId && fileType === 'document') {
                    return bot.sendDocument(latest.user_id, fileId, { caption: workerText, parse_mode: 'HTML' });
                  }
                  return bot.sendMessage(latest.user_id, workerText, { parse_mode: 'HTML' });
                };

                notifyWorker()
                  .then(() => {
                    bot.sendMessage(chatId, `✅ Выплата: ${latest.amount.toLocaleString()}₽ прошла, чек отправлен воркеру @${withdrawal.username || 'unknown'}!`, { parse_mode: 'HTML' });
                  })
                  .catch((sendErr) => {
                    console.error('Error sending check to worker:', sendErr);
                    bot.sendMessage(chatId, `⚠️ Выплата завершена, но чек не удалось отправить воркеру @${withdrawal.username || 'unknown'}`);
                  });
              }
            );
          });
        });
      }
    );
    return;
  }

  // Подтверждение выплаты
  if (data.startsWith('confirm_payout_')) {
    bot.answerCallbackQuery(query.id);
    const withdrawalId = parseInt(data.replace('confirm_payout_', ''));

    db.get('SELECT w.*, u.username, u.name FROM withdrawals w JOIN users u ON w.user_id = u.user_id WHERE w.id = ?',
      [withdrawalId],
      (err, withdrawal) => {
        if (err || !withdrawal) {
          bot.sendMessage(chatId, '❌ Заявка не найдена');
          return;
        }

        // Обновляем статус
        db.run('UPDATE withdrawals SET status = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?',
          ['completed', withdrawalId],
          (err) => {
            if (err) {
              bot.sendMessage(chatId, '❌ Ошибка обновления статуса');
              return;
            }

            bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
            bot.sendMessage(chatId, `✅Выплата: ${withdrawal.amount.toLocaleString()}₽ отправлена воркеру @${withdrawal.username || 'unknown'}`);

            // Уведомляем воркера
            const workerText = `✅Успешный вывод
<tg-emoji emoji-id="5258204546391351475">💼</tg-emoji>Сумма к выплате: ${withdrawal.amount.toLocaleString()}₽
⚙Способ выплаты: перевод на карту
${withdrawal.check_message || ''}`;

            if (withdrawal.check_file_id && withdrawal.check_file_type === 'photo') {
              bot.sendPhoto(withdrawal.user_id, withdrawal.check_file_id, { caption: workerText, parse_mode: 'HTML' }).catch((err) => {
                console.error('Error sending check photo to worker:', err);
                bot.sendMessage(withdrawal.user_id, workerText, { parse_mode: 'HTML' }).catch(() => {});
              });
            } else if (withdrawal.check_file_id && withdrawal.check_file_type === 'document') {
              bot.sendDocument(withdrawal.user_id, withdrawal.check_file_id, { caption: workerText, parse_mode: 'HTML' }).catch((err) => {
                console.error('Error sending check document to worker:', err);
                bot.sendMessage(withdrawal.user_id, workerText, { parse_mode: 'HTML' }).catch(() => {});
              });
            } else {
              bot.sendMessage(withdrawal.user_id, workerText, { parse_mode: 'HTML' }).catch((err) => {
                console.error('Error notifying worker:', err);
              });
            }
          }
        );
      }
    );
    return;
  }

  // Отмена заявки
  if (data.startsWith('cancel_withdrawal_')) {
    bot.answerCallbackQuery(query.id);
    const withdrawalId = parseInt(data.replace('cancel_withdrawal_', ''));

    db.get('SELECT * FROM withdrawals WHERE id = ?', [withdrawalId], (err, withdrawal) => {
      if (err || !withdrawal) {
        bot.sendMessage(chatId, '❌ Заявка не найдена');
        return;
      }

      // Возвращаем баланс воркеру
      db.run('UPDATE users SET balance = balance + ? WHERE user_id = ?', [withdrawal.amount, withdrawal.user_id], (err) => {
        if (err) {
          console.error('Error restoring balance:', err);
        }
      });

      // Удаляем заявку
      db.run('DELETE FROM withdrawals WHERE id = ?', [withdrawalId], (err) => {
        if (err) {
          bot.sendMessage(chatId, '❌ Ошибка отмены заявки');
          return;
        }

        bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
        bot.sendMessage(chatId, '❌ Заявка на выплату отменена');

        // Уведомляем воркера
        bot.sendMessage(withdrawal.user_id, '❌ Ваша заявка на выплату была отменена. Средства возвращены на баланс.').catch(() => {});
      });
    });
    return;
  }

  // Обработка админских callback
  if (adminIds.includes(userId)) {
    if (data === 'admin_add_card') {
      bot.answerCallbackQuery(query.id);
      bot.sendMessage(chatId, '➕ Отправьте реквизит для добавления:');

      guard.setPendingInput(userId, chatId, (msg) => {
        if (msg.chat.id !== chatId) return;
        if (!msg.text) return;

        guard.clearPendingInput(userId);

        const cardInfo = msg.text;
        db.run('INSERT INTO cards (card_info) VALUES (?)', [cardInfo], (err) => {
          if (err) {
            bot.sendMessage(chatId, '❌ Ошибка добавления');
          } else {
            bot.sendMessage(chatId, '✅ Реквизит добавлен!');
          }
        });
      });
      return;
    } else if (data === 'admin_delete_card') {
      bot.answerCallbackQuery(query.id);
      db.all('SELECT * FROM cards ORDER BY created_at DESC', (err, cards) => {
        if (err || !cards || cards.length === 0) {
          bot.sendMessage(chatId, '❌ Нет реквизитов для удаления');
          return;
        }

        let cardText = '💳 Выберите номер реквизита для удаления:\n\n';
        cards.forEach((card, index) => {
          cardText += `${index + 1}. ${card.card_info}\n`;
        });

        bot.sendMessage(chatId, cardText);

        guard.setPendingInput(userId, chatId, (msg) => {
          if (msg.chat.id !== chatId) return;
          if (!msg.text) return;

          guard.clearPendingInput(userId);

          const cardIndex = parseInt(msg.text) - 1;
          if (cardIndex >= 0 && cardIndex < cards.length) {
            db.run('DELETE FROM cards WHERE id = ?', [cards[cardIndex].id], (err) => {
              if (err) {
                bot.sendMessage(chatId, '❌ Ошибка удаления');
              } else {
                bot.sendMessage(chatId, '✅ Реквизит удален!');
              }
            });
          } else {
            bot.sendMessage(chatId, '❌ Неверный номер');
          }
        });
      });
      return;
    }
  }

  // Обработка остальных callback
  // Проверяем одобрена ли заявка для доступа к основному функционалу
  const protectedCallbacks = ['profile', 'information', 'referral_workers', 'work', 'training', 'card', 'community', 'feedback', 'settings', 'useful',
                               'materials', 'profile_settings', 'change_name', 'hide_profile',
                               'transfer_profile', 'withdraw', 'cancel_withdraw', 'back_to_menu',
                               'payout_wallet', 'wallet_set_cryptobot', 'wallet_set_xrocket', 'wallet_set_trc20',
                               'wallet_set_bep20', 'wallet_cancel_input', 'detach_curator'];

  if (protectedCallbacks.includes(data) || data === 'community_grooming' ||
      data === 'community_join_grooming' || data === 'create_community' || data.startsWith('wallet_confirm_') ||
      data.startsWith('show_mentor_') || data.startsWith('assign_mentor_')) {
    db.get('SELECT application_approved FROM users WHERE user_id = ?', [userId], async (err, user) => {
      if (err) {
        bot.answerCallbackQuery(query.id, { text: '❌ Не удалось проверить доступ. Попробуйте ещё раз.' });
        return;
      }
      if (!user || Number(user.application_approved) !== 1) {
        const granted = await utils.ensureMemberAccess(bot, userId, query.from, chatId, query.message.chat.type);
        if (!granted) {
          bot.answerCallbackQuery(query.id, { text: granted === null
            ? '❌ Не удалось проверить доступ. Попробуйте ещё раз.'
            : '❌ Доступ запрещен. Пройдите процесс регистрации.' });
          return;
        }
      }

      handleProtectedCallback(query, data, chatId, userId);
    });
    return;
  }

  // Обработка админских callback для управления реквизитами
  if (adminIds.includes(userId)) {
    if (data === 'admin_add_card') {
      bot.answerCallbackQuery(query.id);
      bot.sendMessage(chatId, '➕ Отправьте реквизит для добавления:');

      guard.setPendingInput(userId, chatId, (msg) => {
        if (msg.chat.id !== chatId) return;
        if (!msg.text) return;

        guard.clearPendingInput(userId);

        const cardInfo = msg.text;
        db.run('INSERT INTO cards (card_info) VALUES (?)', [cardInfo], (err) => {
          if (err) {
            bot.sendMessage(chatId, '❌ Ошибка добавления');
          } else {
            bot.sendMessage(chatId, '✅ Реквизит добавлен!');
          }
        });
      });
      return;
    } else if (data === 'admin_delete_card') {
      bot.answerCallbackQuery(query.id);
      db.all('SELECT * FROM cards ORDER BY created_at DESC', (err, cards) => {
        if (err || !cards || cards.length === 0) {
          bot.sendMessage(chatId, '❌ Нет реквизитов для удаления');
          return;
        }

        let cardText = '💳 Выберите номер реквизита для удаления:\n\n';
        cards.forEach((card, index) => {
          cardText += `${index + 1}. ${card.card_info}\n`;
        });

        bot.sendMessage(chatId, cardText);

        guard.setPendingInput(userId, chatId, (msg) => {
          if (msg.chat.id !== chatId) return;
          if (!msg.text) return;

          guard.clearPendingInput(userId);

          const cardIndex = parseInt(msg.text) - 1;
          if (cardIndex >= 0 && cardIndex < cards.length) {
            db.run('DELETE FROM cards WHERE id = ?', [cards[cardIndex].id], (err) => {
              if (err) {
                bot.sendMessage(chatId, '❌ Ошибка удаления');
              } else {
                bot.sendMessage(chatId, '✅ Реквизит удален!');
              }
            });
          } else {
            bot.sendMessage(chatId, '❌ Неверный номер');
          }
        });
      });
      return;
    }
  }

  // Обработка неизвестных callback
  bot.answerCallbackQuery(query.id);
}));

// Ручной курс USD/RUB для закреплённого сообщения.
bot.onText(/\/kyrs(?:@[\w_]+)?(?:\s+(.+))?$/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ Команда доступна только администрации.');
    return;
  }

  const saveRate = (raw) => {
    const rate = Number(String(raw || '').replace(',', '.').trim());
    if (!Number.isFinite(rate) || rate <= 0) {
      bot.sendMessage(chatId, '❌ Некорректный курс. Введите положительное число.');
      return;
    }

    const normalized = String(Math.round(rate * 100) / 100);
    db.run('INSERT OR REPLACE INTO stats (key, value) VALUES (?, ?)', ['usd_rate', normalized], async (err) => {
      if (err) {
        bot.sendMessage(chatId, '❌ Не удалось сохранить курс.');
        return;
      }
      await updatePinnedMessage(bot, GENERAL_CHAT_ID);
      bot.sendMessage(chatId, `✅ Курс USD/RUB установлен: ${normalized}₽. Закреп обновлён.`);
    });
  };

  if (match?.[1]?.trim()) {
    saveRate(match[1]);
    return;
  }

  bot.sendMessage(chatId, '💵 Введите новый курс USD/RUB:');
  guard.setPendingInput(userId, chatId, (inputMsg) => {
    guard.clearPendingInput(userId);
    saveRate(inputMsg.text);
  });
});

// Команда /me
bot.onText(/\/kassaq(?:@[\w_]+)?(?:\s|$)/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ Команда доступна только администрации.');
    return;
  }
  bot.sendMessage(chatId, '💱 Введите курс выплаты:');
  guard.setPendingInput(userId, chatId, (inputMsg) => {
    guard.clearPendingInput(userId);
    const rate = Number(String(inputMsg.text || '').replace(',', '.').trim());
    if (!Number.isFinite(rate) || rate <= 0) {
      bot.sendMessage(chatId, '❌ Некорректный курс. Введите положительное число.');
      return;
    }
    db.all(`SELECT ps.role, COALESCE(SUM(ps.amount), 0) AS total
            FROM profit_shares ps
            JOIN profits p ON p.id = ps.profit_id
            GROUP BY ps.role`, (err, rows) => {
      if (err) {
        bot.sendMessage(chatId, '❌ Не удалось посчитать бухгалтерию.');
        return;
      }
      const totals = Object.fromEntries((rows || []).map((r) => [r.role, Number(r.total) || 0]));
      const fmt = (n) => Number(n).toLocaleString('ru-RU');
      const usd = (n) => Math.round(n / rate);
      const line = (label, key) => `${label} - ${fmt(totals[key] || 0)}₽ ~ ${fmt(usd(totals[key] || 0))}$`;
      db.all(`SELECT direction, COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(amount_to_pay), 0) AS payout
              FROM profits GROUP BY direction ORDER BY direction`, (dirErr, directions) => {
        if (dirErr) {
          bot.sendMessage(chatId, '❌ Не удалось посчитать направления.');
          return;
        }
        const names = { 1: 'Биржа', 2: 'Прямой', 3: 'Букмекер' };
        const directionLines = (directions || []).map((d) =>
          `<b>🚀${names[d.direction] || 'Другое'}</b>\n💸Сумма профита: ${fmt(d.amount)}₽ ~ ${fmt(usd(d.amount))}$\n💼К выплате: ${fmt(d.payout)}₽ ~ ${fmt(usd(d.payout))}$`
        ).join('\n\n');
        bot.sendMessage(chatId, `<b>📊 Бухгалтерия по профитам\nКурс: ${rate}</b>\n\n${directionLines}\n\n<b>${line('Владелец', 'owner')}\n${line('Инвестор', 'investor')}\n${line('ТП', 'admin')}\n${line('Кодер', 'coder')}</b>`, { parse_mode: 'HTML' });
      });
    });
  });
});

bot.onText(/\/me/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  if (!(await requireFullAccess(userId, chatId, msg.from, msg.chat.type))) return;
  const isPrivateChat = msg.chat.type === 'private';

  getUser(userId, async (err, user) => {
    if (err || !user) {
      bot.sendMessage(chatId, '❌ Профиль не найден. Используйте /start');
      return;
    }

    utils.getTopPosition(userId, async (err, topPosition) => {
      const position = err ? 0 : topPosition;

      // Баг 4 исправлен: в чате отправляем без кнопок, в личке - с кнопками
      if (isPrivateChat) {
        await sendProfileMessage(chatId, user, position, { includeWallet: false });
      } else {
        // В чате отправляем профиль без кнопок (передаем null)
        await sendProfileMessage(chatId, user, position, { reply_markup: null, includeWallet: false });
      }
    });
  });
});

// Команда /ref — индивидуальная ссылка приглашения + статистика по ней.
// Доступна всем, в меню команд не добавляется (см. bot.setMyCommands выше).
const REF_GENERAL_CHAT_ID = GENERAL_CHAT_ID; // Общий чат

// Старая реализация оставлена недоступной на один релиз для безопасного отката.
// Legacy body is kept only as rollback reference and must never receive a Telegram command.
bot.onText(/a^/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const botUsername = process.env.BOT_USERNAME || 'Dezik_xBOT';
  const refLink = `https://t.me/${botUsername}?start=ref_${userId}`;

  const sendRefPanel = (stats) => {
    const fmt = (n) => Number(n || 0).toLocaleString('en-US');
    console.log(`/ref ${msg.from.id}: users=${stats.total} blocked=${stats.blocked} active=${stats.active} inChat=${stats.inChat} profit=${stats.profit_sum}`);
    const text = `<tg-emoji emoji-id="5451790705380859191">📊</tg-emoji><b>Статистика</b>

<tg-emoji emoji-id="5445207349444782273">👥</tg-emoji><b>Пользователи:</b> ${fmt(stats.total)}

<tg-emoji emoji-id="5444862184398040102">🚫</tg-emoji><b>Заблокировали:</b> ${fmt(stats.blocked)}

<tg-emoji emoji-id="5449873797052148929">⚡️</tg-emoji><b>Активные пользователи:</b> ${fmt(stats.active)}

<tg-emoji emoji-id="5451730279485973759">🟪</tg-emoji><b>В чате:</b> ${fmt(stats.inChat)}

<tg-emoji emoji-id="5451805523018033441">💰</tg-emoji><b>Сумма профитов:</b> ${fmt(stats.profit_sum)}₽

<tg-emoji emoji-id="5445228961720215872">🔗</tg-emoji><b>Ваша ссылка:</b>
<code>${escapeHtml(refLink)}</code>`;

    bot.sendMessage(chatId, text, { parse_mode: 'HTML', disable_web_page_preview: true }).catch((err) => {
      console.error('Error sending /ref panel:', telegramErrorSummary(err));
    });
  };

  // Индивидуальная статистика по ссылке этого пользователя ref_<id>,
  // те же строки панели, что и раньше, но цифры — только по его приведённым.
  // «Пользователи» — приведённые им принятье воркеры.
  // «Сумма профитов» — касса только приведённых им воркеров.
  db.get(
    `SELECT
       COALESCE(SUM(CASE WHEN application_approved = 1 THEN 1 ELSE 0 END), 0) AS total,
       COALESCE(SUM(CASE WHEN application_approved = 1 AND referral_blocked = 1 THEN 1 ELSE 0 END), 0) AS blocked,
       COALESCE(SUM(CASE WHEN application_approved = 1 AND COALESCE(referral_blocked, 0) = 0 THEN 1 ELSE 0 END), 0) AS active,
       COALESCE((SELECT SUM(p.amount)
                 FROM profits p
                 INNER JOIN users u ON u.user_id = p.user_id
                 WHERE u.referred_by = ?
                   AND u.application_approved = 1), 0) AS profit_sum
     FROM users
     WHERE referred_by = ? AND application_approved = 1`,
    [userId, userId],
    (err, row) => {
      if (err) {
        console.error('/ref stats error:', err);
        bot.sendMessage(chatId, '❌ Ошибка загрузки статистики. Попробуйте ещё раз.').catch(() => {});
        return;
      }

      const base = row || { total: 0, blocked: 0, active: 0, profit_sum: 0 };

      // «В чате» — сколько приведённых воркеров реально в общем чате.
      // Проверяем членство с ограниченной конкуренцией, как в backfillReferralBlocked.
      db.all(
        'SELECT user_id FROM users WHERE referred_by = ? AND application_approved = 1',
        [userId],
        (userErr, referred) => {
          if (userErr || !referred || !referred.length) {
            base.inChat = 0;
            sendRefPanel(base);
            return;
          }

          const queue = referred.slice(0, 100);
          const CONCURRENCY = 10;
          let running = 0;
          let done = 0;
          let inChat = 0;

          const pump = () => {
            while (running < CONCURRENCY && queue.length) {
              running += 1;
              const uid = queue.shift();
              bot.getChatMember(REF_GENERAL_CHAT_ID, uid)
                .then((member) => {
                  if (member && ['member', 'administrator', 'creator'].includes(member.status)) inChat += 1;
                })
                .catch(() => {})
                .finally(() => {
                  running -= 1;
                  done += 1;
                  pump();
                });
            }
            if (done >= referred.length) {
              base.inChat = inChat;
              sendRefPanel(base);
            }
          };

          pump();
        }
      );
    }
  );
});

const dbAllAsync = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
});

async function getReferralChatCount(referrerId) {
  const referred = await dbAllAsync(
    'SELECT user_id FROM users WHERE referred_by = ? AND application_approved = 1',
    [referrerId]
  );
  let cursor = 0;
  let inChat = 0;
  const workers = Array.from({ length: Math.min(10, referred.length) }, async () => {
    while (cursor < referred.length) {
      const row = referred[cursor++];
      try {
        const member = await bot.getChatMember(REF_GENERAL_CHAT_ID, row.user_id);
        if (member && ['member', 'administrator', 'creator'].includes(member.status)) inChat += 1;
      } catch (_) { /* недоступный пользователь не считается участником */ }
    }
  });
  await Promise.all(workers);
  return inChat;
}

async function sendReferralPanel(chatId, userId) {
  const [stats, rates, inChat] = await Promise.all([
    referrals.getReferralStats(db, userId),
    referrals.getReferralRates(db, userId),
    getReferralChatCount(userId)
  ]);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const botUsername = process.env.BOT_USERNAME || 'Dezik_xBOT';
  const refLink = `https://t.me/${botUsername}?start=ref_${userId}`;
  const text = `<tg-emoji emoji-id="5451790705380859191">📊</tg-emoji><b>Статистика</b>

<tg-emoji emoji-id="5445207349444782273">👥</tg-emoji><b>Пользователи:</b> ${fmt(stats.total)}

<tg-emoji emoji-id="5444862184398040102">🚫</tg-emoji><b>Заблокировали:</b> ${fmt(stats.blocked)}

<tg-emoji emoji-id="5449873797052148929">⚡️</tg-emoji><b>Активные пользователи:</b> ${fmt(stats.active)}

<tg-emoji emoji-id="5451730279485973759">🟪</tg-emoji><b>В чате:</b> ${fmt(inChat)}

<tg-emoji emoji-id="5451805523018033441">💰</tg-emoji><b>Сумма профитов:</b> ${fmt(stats.profit_all)}₽

<tg-emoji emoji-id="5445228961720215872">🔗</tg-emoji><b>Ваша ссылка:</b>
<code>${escapeHtml(refLink)}</code>

<b>Подробная статистика:</b>
За всё время: ${fmt(stats.profit_all)}₽
За месяц: ${fmt(stats.profit_month)}₽
За сутки: ${fmt(stats.profit_day)}₽

<b>Ваш процент:</b>
${referrals.buildRatesText(rates)}`;
  return bot.sendMessage(chatId, text, {
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: 'Ваши рефералы', callback_data: 'referral_workers' }]] }
  });
}

async function sendReferralWorkersPanel(chatId, referrerId) {
  const workers = await referrals.getReferralWorkers(db, referrerId);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  if (!workers.length) return bot.sendMessage(chatId, '<b>У вас пока нет принятых рефералов.</b>', { parse_mode: 'HTML' });
  const blocks = workers.map((worker, index) => {
    const label = worker.username ? `@${worker.username}` : (worker.name || `ID ${worker.user_id}`);
    return `<b>${index + 1}. ${escapeHtml(label)}</b>${worker.blocked ? ' 🚫' : ''}\nПрофитов: ${fmt(worker.profit_count)} · Всё время: ${fmt(worker.profit_all)}₽ · Месяц: ${fmt(worker.profit_month)}₽ · Сутки: ${fmt(worker.profit_day)}₽`;
  });
  let chunk = '<b>Ваши рефералы</b>\n\n';
  for (const block of blocks) {
    if ((chunk + block).length > 3900) {
      await bot.sendMessage(chatId, chunk, { parse_mode: 'HTML' });
      chunk = '';
    }
    chunk += `${block}\n\n`;
  }
  if (chunk) await bot.sendMessage(chatId, chunk, { parse_mode: 'HTML' });
}

bot.onText(/^\/ref(?:@[\w_]+)?(?:\s+(.*))?$/, async (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const payload = String(match?.[1] || '').trim();
  try {
    if (!payload) {
      await sendReferralPanel(chatId, userId);
      return;
    }
    if (!adminIds.includes(userId)) {
      await bot.sendMessage(chatId, '❌ Настройка процентов доступна только администрации.');
      return;
    }
    const parts = payload.split(/\s+/);
    const username = String(parts.shift() || '').replace(/^@/, '');
    const target = await new Promise((resolve, reject) => {
      db.get('SELECT user_id, username, name FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1', [username], (err, row) => err ? reject(err) : resolve(row));
    });
    if (!target) {
      await bot.sendMessage(chatId, `❌ Пользователь @${escapeHtml(username)} не найден.`, { parse_mode: 'HTML' });
      return;
    }
    if (parts.length === 0) {
      const rates = await referrals.getReferralRates(db, target.user_id);
      await bot.sendMessage(chatId, `<b>Реферал: @${escapeHtml(target.username || username)}\n\n${referrals.buildRatesText(rates)}</b>\n\nУстановка: <code>/ref @${escapeHtml(target.username || username)} 1 2 3</code>\nПорядок: прямик, биржа, букмекер.`, { parse_mode: 'HTML' });
      return;
    }
    if (parts.length !== 3) throw new Error('Нужно указать три процента: прямик, биржа, букмекер');
    const rates = await referrals.setReferralRates(db, target.user_id, {
      direct: parts[0], exchange: parts[1], bookmaker: parts[2]
    });
    await bot.sendMessage(chatId, `<b>✅ Проценты @${escapeHtml(target.username || username)} обновлены:\n${referrals.buildRatesText(rates)}</b>`, { parse_mode: 'HTML' });
  } catch (err) {
    console.error('/ref error:', err);
    bot.sendMessage(chatId, `❌ ${escapeHtml(err.message || 'Ошибка загрузки реферальной статистики')}`, { parse_mode: 'HTML' }).catch(() => {});
  }
});

// Команда /staff
bot.onText(/\/staff/, async (msg) => {
  const chatId = msg.chat.id;
  if (!(await requireFullAccess(msg.from.id, chatId, msg.from, msg.chat.type))) return;
  const staffText = `<tg-emoji emoji-id="5233673909399757177">🦺</tg-emoji><b>Лица администрации</b>

<tg-emoji emoji-id="5231053189075216988">👨‍🏫</tg-emoji><b>Кураторы</b>
<tg-emoji emoji-id="5231086883093654240">🔹</tg-emoji><b>@arach_axe</b>

<tg-emoji emoji-id="5231012910871918327">🛡️</tg-emoji><b>Модераторы</b>
<tg-emoji emoji-id="5231086883093654240">🔹</tg-emoji><b>@YUNG_TRAPPA_AXE</b>

<tg-emoji emoji-id="5231233715140605063">💰</tg-emoji><b>Фин.Отдел (Карта)</b>
<tg-emoji emoji-id="5231086883093654240">🔹</tg-emoji><b>@Fin_AXE_Usdt</b>

<tg-emoji emoji-id="5231432847004316363">📪</tg-emoji><b>Feedback</b>
<tg-emoji emoji-id="5231086883093654240">🔹</tg-emoji><b>@FB_AXE</b>

<tg-emoji emoji-id="5233469215553400739">⚠️</tg-emoji><b>Администрация AXE TEAM никогда не пишет первой</b>`;

  bot.sendMessage(chatId, staffText, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(err => {
    console.error('Error sending staff message:', err);
  });
});

// ── Панель куратора /cur ────────────────────────────────────────────────
const fmtCurAmount = (n) => Number(n).toLocaleString('de-DE');

function profitWord(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'Профит';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'Профита';
  return 'Профитов';
}

// Собирает контент панели /cur: список учеников + сумма их профитов
function buildCurContent(mentor) {
  return new Promise((resolve) => {
    const curatorNames = mentorUsernames(mentor).map((name) => name.toLowerCase());
    db.all(`SELECT user_id, username, name FROM users WHERE LOWER(curator) IN (${curatorNames.map(() => '?').join(',')}) ORDER BY user_id ASC`, curatorNames, (err, students) => {
      if (err || !students || students.length === 0) {
        resolve({
          text: `<b><tg-emoji emoji-id="5445178551689062106">🟩</tg-emoji>Твои ученики\n\nУ тебя пока нет учеников.</b>`,
          reply_markup: { inline_keyboard: [] }
        });
        return;
      }

      const ids = students.map((s) => s.user_id);
      const placeholders = ids.map(() => '?').join(',');
      db.all(`SELECT user_id, COALESCE(SUM(amount), 0) AS total, COUNT(id) AS cnt
              FROM profits WHERE user_id IN (${placeholders}) GROUP BY user_id`, ids, (err2, rows) => {
        const stats = {};
        if (!err2 && rows) {
          rows.forEach((r) => { stats[r.user_id] = { total: Number(r.total) || 0, cnt: Number(r.cnt) || 0 }; });
        }

        let grandTotal = 0;
        const lines = [];
        students.forEach((s) => {
          const st = stats[s.user_id] || { total: 0, cnt: 0 };
          grandTotal += st.total;
          const tag = String(s.username || s.name || s.user_id).replace(/^[@#]/, '');
          lines.push(`@${tag} - ${fmtCurAmount(st.total)}₽ ${st.cnt} ${profitWord(st.cnt)}`);
        });

        const text = `<b><tg-emoji emoji-id="5445178551689062106">🟩</tg-emoji>Твои ученики

<tg-emoji emoji-id="5451730279485973759">🟪</tg-emoji>Общая сумма профитов
┗ ${fmtCurAmount(grandTotal)}₽

${lines.join('\n\n')}</b>`;

        const keyboard = {
          inline_keyboard: students.map((s) => [{
            text: `Профиль: ${String(s.username || s.name || s.user_id).replace(/^[@#]/, '')}`,
            callback_data: `cur_student_${s.user_id}`
          }])
        };
        resolve({ text, reply_markup: keyboard });
      });
    });
  });
}

// Показывает/перерисовывает панель /cur. Если messageId задан — editMessageText.
function renderCurMessage(chatId, mentor, messageId) {
  return buildCurContent(mentor).then(({ text, reply_markup }) => {
    if (messageId) {
      return bot.editMessageText(text, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'HTML',
        reply_markup
      }).catch(() =>
        bot.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup })
      );
    }
    return bot.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup });
  });
}

bot.onText(/\/cur(?:@[\w_]+)?(?:\s|$)/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  if (msg.chat.type !== 'private') return;
  const mentor = getMentorByUser(userId, msg.from.username);
  if (!mentor) {
    bot.sendMessage(chatId, '❌ Команда /cur доступна только кураторам.').catch(() => {});
    return;
  }

  // Фиксируем Telegram ID куратора — он нужен для уведомлений о новых учениках и профитах
  mentor.userId = userId;

  renderCurMessage(chatId, mentor, null).catch((err) => {
    console.error('/cur render failed:', err);
  });
});

const TOP_RANK_EMOJI = [
  { id: '5440539497383087970', fallback: '🥇' },
  { id: '5447203607294265305', fallback: '🥈' },
  { id: '5453902265922376865', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' },
  { id: '5994495149336434048', fallback: '🥉' }
];

const CASH_EMOJI = { id: '5445089504132115673', fallback: '🏦' };

const rankEmojiTag = (index) => {
  const e = TOP_RANK_EMOJI[index] || TOP_RANK_EMOJI[9];
  return `<tg-emoji emoji-id="${e.id}">${e.fallback}</tg-emoji>`;
};

const formatTopLine = (user, value, index) => {
  const displayName = (user.name || user.username || '').replace(/^#/, '');
  const nameB64 = Buffer.from(displayName).toString('base64url');
  const profileLink = `https://t.me/${process.env.BOT_USERNAME || 'Dezik_xBOT'}?start=profile_${user.user_id}_n_${nameB64}`;
  return `<b>${rankEmojiTag(index)}<a href="${profileLink}">${escapeHtml(displayName)}</a> - ${value.toLocaleString('de-DE')}₽</b>\n`;
};

const formatCashLine = (balance, label = 'Касса проекта') => {
  return `<b><tg-emoji emoji-id="${CASH_EMOJI.id}">${CASH_EMOJI.fallback}</tg-emoji>${label}: ${balance.toLocaleString('de-DE')}₽</b>`;
};

const getPeriodBalance = (startStr, endStr) => {
  return new Promise((resolve) => {
    const excludedNames = ['@sss','@Testovhik','@тестик','тестик','@testovhik','testovhik','test','#test'].map(n => `'${n.replace(/'/g, "''")}'`).join(',');
    const excludedUsernames = ['sss','test'].map(n => `'${n.replace(/'/g, "''")}'`).join(',');
    db.get(`SELECT COALESCE(SUM(p.amount), 0) as total
            FROM profits p JOIN users u ON p.user_id = u.user_id
            WHERE p.created_at >= ? AND p.created_at < ?
              AND LOWER(TRIM(COALESCE(u.name, ''))) NOT IN (${excludedNames})
              AND LOWER(TRIM(COALESCE(u.username, ''))) NOT IN (${excludedUsernames})`, [startStr, endStr], (err, row) => {
      resolve(err ? 0 : parseInt(row?.total || '0'));
    });
  });
};

// Топ воркеров: периоды all | day | month, переключение по кнопкам (editMessageText)
const TOP_KEYBOARDS = {
  all: { inline_keyboard: [[
    { text: 'Месяц', callback_data: 'top_show_month' },
    { text: 'День', callback_data: 'top_show_day' }
  ]]},
  day: { inline_keyboard: [[
    { text: 'За все время', callback_data: 'top_show_all' },
    { text: 'Месяц', callback_data: 'top_show_month' }
  ]]},
  month: { inline_keyboard: [[
    { text: 'За все время', callback_data: 'top_show_all' },
    { text: 'День', callback_data: 'top_show_day' }
  ]]}
};

const buildTopContent = (period) => new Promise((resolve) => {
  const now = new Date();
  let dateClause = '';
  let title = '<tg-emoji emoji-id="5231181660136975550">🏆</tg-emoji><b>Топ 10</b>\n\n';
  let emptyText = '📊 Топ пуст';
  let cashLabel = 'Касса проекта';
  const params = [];

  if (period === 'day') {
    dateClause = 'p.created_at >= ? AND p.created_at < ? AND ';
    params.push(...dailyBounds());
    title = '<tg-emoji emoji-id="5231181660136975550">🏆</tg-emoji><b>Топ 10 за день</b>\n\n';
    emptyText = '📊 Топ дня пуст';
    cashLabel = 'Касса за день';
  } else if (period === 'month') {
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    dateClause = 'p.created_at >= ? AND p.created_at < ? AND ';
    params.push(monthStart.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ''));
    params.push(monthEnd.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ''));
    title = '<tg-emoji emoji-id="5231181660136975550">🏆</tg-emoji><b>Топ 10 за месяц</b>\n\n';
    emptyText = '📊 Топ месяца пуст';
    cashLabel = 'Касса за месяц';
  }

  const periodStart = params[0] || '1970-01-01 00:00:00';
  const periodEnd = params[1] || '9999-12-31 23:59:59';

  db.all(`SELECT u.user_id, u.username, u.name, u.profile_hidden, COALESCE(SUM(p.amount), 0) as total_profit
          FROM profits p
          JOIN users u ON p.user_id = u.user_id
          WHERE ${dateClause}${utils.topExclusionWhere('u')}
          GROUP BY u.user_id
          HAVING total_profit > 0
          ORDER BY total_profit DESC, u.user_id ASC
          LIMIT 50`, params, (err, users) => {
    if (err || !users || users.length === 0) {
      if (err) console.error('Error in top query:', err);
      resolve({ text: emptyText, reply_markup: TOP_KEYBOARDS[period] });
      return;
    }

    const merged = {};
    users.forEach(u => {
      const key = (u.name || u.username || '').toLowerCase().trim();
      if (!merged[key]) {
        merged[key] = { ...u, total_profit: Number(u.total_profit) };
      } else {
        merged[key].total_profit += Number(u.total_profit);
      }
    });
    const deduped = Object.values(merged)
      .sort((a, b) => b.total_profit - a.total_profit || a.user_id - b.user_id)
      .slice(0, 10);

    let topText = title;
    deduped.forEach((user, index) => {
      topText += formatTopLine(user, user.total_profit, index);
    });

    const balanceQuery = period === 'day' ? dailyBalance(params) : getPeriodBalance(periodStart, periodEnd);
    balanceQuery.then(balance => {
      topText += `\n${formatCashLine(balance, cashLabel)}`;
      resolve({ text: topText, reply_markup: TOP_KEYBOARDS[period] });
    }).catch(error => {
      console.error('Error loading top balance:', error.message);
      resolve({ text: topText + '\nКасса временно недоступна', reply_markup: TOP_KEYBOARDS[period] });
    });
  });
});

// Команда /top - Топ 10 за все время (переключение периодов по кнопкам)
bot.onText(/\/(top|топ)(?:@[\w_]+)?(?:\s|$)/, async (msg) => {
  const chatId = msg.chat.id;
  if (!(await requireFullAccess(msg.from.id, chatId, msg.from, msg.chat.type))) return;

  buildTopContent('all').then(({ text, reply_markup }) => {
    bot.sendMessage(chatId, text, { parse_mode: 'HTML', disable_web_page_preview: true, reply_markup }).catch(err => {
      console.error('Error sending top message:', err);
    });
  });
});

// Переключение периодов топа по кнопкам — редактируем сообщение, не переотправляем
bot.on('callback_query', (query) => {
  const data = query.data || '';
  if (!data.startsWith('top_show_')) return;

  const period = data.replace('top_show_', '');
  if (!['all', 'day', 'month'].includes(period)) return;

  bot.answerCallbackQuery(query.id).catch(() => {});
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;

  buildTopContent(period).then(({ text, reply_markup }) => {
    bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup
    }).catch(err => {
      console.error('Error editing top message:', err);
    });
  });
});

// Клик по закрытому чату — полноэкранное уведомление о требуемом статусе
bot.on('callback_query', (query) => {
  const data = query.data || '';
  if (!data.startsWith('chat_locked_')) return;

  const chat = statusChats.getChatByKey(data.replace('chat_locked_', ''));
  if (!chat) return;

  bot.answerCallbackQuery(query.id, { text: `Данный чат доступен при статусе ${chat.label}`, show_alert: true }).catch(() => {});
});

// Команда /materials
bot.onText(/\/materials/, async (msg) => {
  const chatId = msg.chat.id;
  if (!(await requireFullAccess(msg.from.id, chatId, msg.from, msg.chat.type))) return;

  const materialsKeyboard = {
    inline_keyboard: [
      [{ text: 'Материалы', url: 'https://t.me/+_ar-kJayFPExNmMy' }]
    ]
  };

  bot.sendMessage(chatId, '<tg-emoji emoji-id="5451737714074364923">📂</tg-emoji><b> Обучающие материалы:</b>', {
    parse_mode: 'HTML',
    reply_markup: materialsKeyboard
  }).catch(err => {
    console.error('Error sending materials message:', err);
  });
});

// Команда для получения ID чата (только для админов)
bot.onText(/\/chatid/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    return;
  }

  const chatInfo = `📊 Информация о чате:

Chat ID: ${chatId}
Chat Type: ${msg.chat.type}
Chat Title: ${msg.chat.title || 'N/A'}
User ID: ${userId}
Username: @${msg.from.username || 'unknown'}

Используйте этот Chat ID в bot.js для проверки подписки.`;

  bot.sendMessage(chatId, chatInfo);
});

// Админские команды
bot.onText(/\/cards/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  const keyboard = {
    inline_keyboard: [
      [{ text: 'Добавить реквизит', callback_data: 'admin_add_card' }],
      [{ text: 'Удалить реквизит', callback_data: 'admin_delete_card' }]
    ]
  };

  bot.sendMessage(chatId, '🔧 Управление реквизитами:', { reply_markup: keyboard });
});

const moderationLabel = (msg, targetUserId) => {
  const member = msg.reply_to_message?.from;
  const name = member?.id === targetUserId
    ? (member.username ? `@${member.username}` : member.first_name || String(targetUserId))
    : String(targetUserId);
  return `<a href="tg://user?id=${targetUserId}">${escapeHtml(name)}</a>`;
};

const moderationReason = (reason) => escapeHtml(reason || 'Не указана');

// В ответе на сообщение: /mute причина или /mute минуты причина.
// Без ответа: /mute user_id минуты причина.
bot.onText(/^\/mute(?:@[\w_]+)?(?:\s|$)/, async (msg) => {
  const chatId = msg.chat.id;
  if (!moderationIds.has(msg.from.id)) return;
  if (!['group', 'supergroup'].includes(msg.chat.type)) return;

  const parsed = parseModerationCommand(msg.text, 'mute', msg.reply_to_message?.from?.id);
  if (!parsed || parsed.error) {
    bot.sendMessage(chatId, 'Ответь на сообщение: /mute оск или /mute 60 оск. По ID: /mute 123456789 60 оск.').catch(() => {});
    return;
  }

  try {
    await bot.restrictChatMember(chatId, parsed.targetUserId, {
      permissions: {
        can_send_messages: false,
        can_send_media_messages: false,
        can_send_polls: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false,
        can_change_info: false,
        can_invite_users: false,
        can_pin_messages: false
      },
      until_date: Math.floor(Date.now() / 1000) + parsed.minutes * 60
    });
    const text = `<tg-emoji emoji-id="5444879892548198876">🔷</tg-emoji><b>${moderationLabel(msg, parsed.targetUserId)} получил мут</b> на ${parsed.minutes} мин. <b>Причина: ${moderationReason(parsed.reason)}</b>`;
    bot.sendMessage(chatId, text, { parse_mode: 'HTML' }).catch(() => {});
  } catch (error) {
    console.error('Mute error:', error);
    bot.sendMessage(chatId, '❌ Не удалось выдать мут. Проверь права бота на ограничение участников.').catch(() => {});
  }
});

bot.onText(/^\/ban(?:@[\w_]+)?(?:\s|$)/, async (msg) => {
  const chatId = msg.chat.id;
  if (!moderationIds.has(msg.from.id)) return;
  if (!['group', 'supergroup'].includes(msg.chat.type)) return;

  const parsed = parseModerationCommand(msg.text, 'ban', msg.reply_to_message?.from?.id);
  if (!parsed || parsed.error) {
    bot.sendMessage(chatId, 'Ответь на сообщение: /ban причина. По ID: /ban 123456789 причина.').catch(() => {});
    return;
  }

  try {
    await bot.banChatMember(chatId, parsed.targetUserId);
    const text = `🚫 <b>${moderationLabel(msg, parsed.targetUserId)} получил бан</b> <b>Причина: ${moderationReason(parsed.reason)}</b>`;
    bot.sendMessage(chatId, text, { parse_mode: 'HTML' }).catch(() => {});
  } catch (error) {
    console.error('Ban error:', error);
    bot.sendMessage(chatId, '❌ Не удалось выдать бан. Проверь права бота на блокировку участников.').catch(() => {});
  }
});

// Команда для ручного обновления закрепленного сообщения (только для админов)
bot.onText(/\/updatepin/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  bot.sendMessage(chatId, '🔄 Обновляю закрепленное сообщение...');
  await loadPinnedMessageId();
  await updatePinnedMessage(bot, GENERAL_CHAT_ID);
  bot.sendMessage(chatId, '✅ Закрепленное сообщение обновлено!');
});

// Команда для отправки основной клавиатуры всем принятым пользователям (только для админов)
bot.onText(/\/sendkeyboard/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  // Проверка, что команда используется в личных сообщениях
  if (msg.chat.type !== 'private') {
    bot.sendMessage(chatId, '❌ Эта команда работает только в личных сообщениях с ботом');
    return;
  }

  bot.sendMessage(chatId, '⌨️ Начинаю отправку клавиатуры всем принятым пользователям...');

  // Получаем всех принятых пользователей (исключаем невалидные id)
  db.all(
    'SELECT DISTINCT user_id FROM users WHERE application_approved = 1 AND user_id IS NOT NULL AND user_id > 0',
    async (err, users) => {
    if (err) {
      console.error('Error getting users:', err);
      bot.sendMessage(chatId, '❌ Ошибка получения списка пользователей');
      return;
    }

    if (!users || users.length === 0) {
      bot.sendMessage(chatId, '❌ В базе данных нет принятых пользователей');
      return;
    }

    let successCount = 0;
    let failCount = 0;
    let firstFailureReason = '';
    const totalUsers = users.length;

    // Функция для отправки клавиатуры с задержкой
    const sendWithDelay = async (user, index) => {
      return new Promise((resolve) => {
        setTimeout(async () => {
          const targetId = Number(user.user_id);
          try {
            await sendMainKeyboard(targetId, { disableNotification: true });
            successCount++;
          } catch (error) {
            const summary = telegramErrorSummary(error);
    if (!firstFailureReason && summary) firstFailureReason = summary.slice(0, 400);
            console.error(`Failed to send keyboard to user ${targetId}:`, summary);
            failCount++;
          }
          resolve();
        }, index * 100); // Задержка 100мс между сообщениями
      });
    };

    // Отправляем клавиатуру всем пользователям
    const promises = users.map((user, index) => sendWithDelay(user, index));
    await Promise.all(promises);

    // Отправляем статистику админу
    const statsMessage = `✅ <b>Отправка клавиатуры завершена!</b>

📊 Статистика:
• Всего пользователей: ${totalUsers}
• Успешно доставлено: ${successCount}
• Не доставлено: ${failCount}${failCount > 0 && firstFailureReason ? `

<i>Пример ошибки Telegram (первый сбой):</i>
<code>${escapeHtml(firstFailureReason)}</code>` : ''}`;

    bot.sendMessage(chatId, statsMessage, { parse_mode: 'HTML' });
  });
});

// /broadcast — всем, /broadcast pro — только пользователям уровня PRO и выше.
bot.onText(/^\/broadcast(?:@[\w_]+)?(?:\s|$)/i, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  // Проверка, что команда используется в личных сообщениях
  if (msg.chat.type !== 'private') {
    bot.sendMessage(chatId, '❌ Эта команда работает только в личных сообщениях с ботом');
    return;
  }

  const audience = parseBroadcastAudience(msg.text);
  if (!audience) {
    bot.sendMessage(chatId, '❌ Использование: /broadcast — всем, /broadcast pro — пользователям PRO и выше.').catch(() => {});
    return;
  }

  db.all('SELECT DISTINCT user_id, total_earned FROM users', (err, users) => {
    if (err) {
      console.error('Error counting broadcast recipients:', err);
      bot.sendMessage(chatId, '❌ Не удалось получить список получателей. Попробуйте ещё раз.').catch(() => {});
      return;
    }
    const count = selectBroadcastRecipients(users || [], audience, AUTO_USER_ID_BASE).length;
    broadcastMode[userId] = audience;
    bot.sendMessage(chatId, `📢 <b>Режим рассылки активирован</b>\nАудитория: <b>${audience === 'pro' ? 'PRO и выше' : 'все пользователи'}</b>\nПолучателей сейчас: <b>${count}</b>\n\nОтправьте следующее сообщение для рассылки. Поддерживаются текст, фото, видео, документы и стикеры.\n\nДля отмены отправьте /cancel`, { parse_mode: 'HTML' }).catch(() => {});
  });
});

// Команда /cancel - отменить рассылку
bot.onText(/\/cancel/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const chatType = msg.chat.type;

  if (broadcastMode[userId]) {
    delete broadcastMode[userId];
    bot.sendMessage(chatId, '❌ Режим рассылки отменен');
  }

  // Отмена редактирования рассылки
  if (cancelRassEdit(userId)) {
    bot.sendMessage(chatId, '❌ Редактирование рассылки отменено');
  }

  // Отмена удаления профита
  if (profitDeleteState[userId]) {
    delete profitDeleteState[userId];
    bot.sendMessage(chatId, '❌ Поиск профитов отменён');
  }

  // Отмена настройки авто-публикации профитов
  if (cancelAutoFlow(userId)) {
    bot.sendMessage(chatId, '❌ Настройка авто-публикации отменена');
  }

  // Отмена создания реквизита
  if (cardSystem.cardCreationState[userId]) {
    delete cardSystem.cardCreationState[userId];
    bot.sendMessage(chatId, '❌ Создание реквизита отменено');
  }

  if (chatType !== 'private') return;

  // Отмена запроса реквизита
  if (cardSystem.cardRequestState[userId]) {
    delete cardSystem.cardRequestState[userId];
    bot.sendMessage(chatId, '❌ Запрос реквизита отменен');
  }

  // Отмена отправки чека
  if (cardSystem.checkSubmissionState[userId]) {
    delete cardSystem.checkSubmissionState[userId];
    bot.sendMessage(chatId, '❌ Отправка чека отменена');
  }
});

// ==================== СИСТЕМА УПРАВЛЕНИЯ РЕКВИЗИТАМИ ====================

// Команда /setcard - управление реквизитами (только для админов)
bot.onText(/\/setcard/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  const keyboard = {
    inline_keyboard: [
      [{ text: 'Создать реквизит', callback_data: 'card_create' }],
      [{ text: 'Удалить реквизит', callback_data: 'card_delete' }],
      [{ text: 'Изменить реквизит', callback_data: 'card_edit' }]
    ]
  };

  bot.sendMessage(chatId, '💳 <b>Управление реквизитами</b>', {
    parse_mode: 'HTML',
    reply_markup: keyboard
  });
});

// Автоматическое одобрение запросов на вступление в чат
bot.on('chat_join_request', async (chatJoinRequest) => {
  const chatId = chatJoinRequest.chat.id;
  const userId = chatJoinRequest.from.id;
  const username = chatJoinRequest.from.username || 'unknown';

  try {
    // Автоматически одобряем запрос на вступление
    await bot.approveChatJoinRequest(chatId, userId);
    console.log(`✅ Автоматически одобрен запрос на вступление от @${username} (ID: ${userId}) в чат ${chatId}`);

  } catch (error) {
    console.error('❌ Ошибка одобрения запроса на вступление:', error);
  }
});


// Принятые ранее пользователи: welcome_keyboard_sent не блокирует доступ
db.run(
  `UPDATE users SET welcome_keyboard_sent = 1 WHERE application_approved = 1 AND COALESCE(welcome_keyboard_sent, 0) = 0`,
  function onWelcomeMigrate(err) {
    if (err && !/no such column/i.test(String(err.message))) {
      console.error('welcome_keyboard_sent migration:', err.message);
    } else if (this.changes > 0) {
      console.log(`✅ welcome_keyboard_sent: обновлено ${this.changes} принятых пользователей`);
    }
  }
);

// ==================== АДМИН-УДАЛЕНИЕ ПРОФИТОВ ====================

// Показать список последних профитов для удаления
function showProfitList(chatId, userId, page = 0) {
  const PAGE_SIZE = 5;
  const offset = page * PAGE_SIZE;

  db.all(
    `SELECT p.id, p.user_id, p.amount, p.amount_to_pay, p.direction, p.created_at,
            u.username, u.name
     FROM profits p
     LEFT JOIN users u ON u.user_id = p.user_id
     ORDER BY p.id DESC
     LIMIT ? OFFSET ?`,
    [PAGE_SIZE + 1, offset],
    (err, rows) => {
      if (err) {
        console.error('Error fetching profits:', err);
        bot.sendMessage(chatId, '❌ Ошибка при загрузке профитов');
        return;
      }

      if (!rows || rows.length === 0) {
        bot.sendMessage(chatId, '📭 Профитов не найдено');
        return;
      }

      const hasMore = rows.length > PAGE_SIZE;
      const profits = rows.slice(0, PAGE_SIZE);

      let text = '<b>🗑 Удаление профитов</b>\n\nВыберите профит для удаления:\n\n';

      const buttons = [];
      for (const p of profits) {
        const dirName = p.direction === 1 ? 'Биржа' : p.direction === 2 ? 'Прямой' : 'Букмекер';
        const date = p.created_at ? new Date(p.created_at + 'Z').toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '?';
        const worker = p.username ? `@${p.username}` : p.name || `ID:${p.user_id}`;
        text += `<b>#${p.id}</b> | ${worker} | ${p.amount.toLocaleString()}₽ | ${dirName} | ${date}\n`;
        buttons.push([{ text: `❌ #${p.id} — ${p.amount.toLocaleString()}₽ (${worker})`, callback_data: `delprofit_select_${p.id}` }]);
      }

      const navRow = [];
      if (page > 0) navRow.push({ text: '⬅️ Назад', callback_data: `delprofit_page_${page - 1}` });
      if (hasMore) navRow.push({ text: 'Вперёд ➡️', callback_data: `delprofit_page_${page + 1}` });
      if (navRow.length) buttons.push(navRow);

      buttons.push([
        { text: '🔍 Поиск по username', callback_data: 'delprofit_search' },
        { text: '🔍 Поиск по ID профита', callback_data: 'delprofit_search_id' }
      ]);
      buttons.push([{ text: '❌ Отмена', callback_data: 'delprofit_cancel' }]);

      bot.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: buttons }
      });
    }
  );
}

// Показать подтверждение удаления
function showDeleteConfirmation(chatId, profitId) {
  db.get(
    `SELECT p.id, p.user_id, p.amount, p.amount_to_pay, p.direction, p.created_at,
            u.username, u.name, u.balance, u.total_earned, u.profit_count
     FROM profits p
     LEFT JOIN users u ON u.user_id = p.user_id
     WHERE p.id = ?`,
    [profitId],
    (err, profit) => {
      if (err || !profit) {
        bot.sendMessage(chatId, '❌ Профит не найден');
        return;
      }

      const dirName = profit.direction === 1 ? 'Биржа' : profit.direction === 2 ? 'Прямой' : 'Букмекер';
      const date = profit.created_at ? new Date(profit.created_at + 'Z').toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '?';
      const worker = profit.username ? `@${profit.username}` : profit.name || `ID:${profit.user_id}`;

      const text = `<b>⚠️ Подтвердите удаление профита</b>

<b>ID:</b> #${profit.id}
<b>Воркер:</b> ${worker}
<b>Сумма:</b> ${profit.amount.toLocaleString()}₽
<b>К выплате:</b> ${profit.amount_to_pay.toLocaleString()}₽
<b>Направление:</b> ${dirName}
<b>Дата:</b> ${date}

<b>После удаления:</b>
• Баланс воркера: ${profit.balance.toLocaleString()}₽ → ${Math.max(0, profit.balance - profit.amount_to_pay).toLocaleString()}₽
• Всего заработано: ${profit.total_earned.toLocaleString()}₽ → ${Math.max(0, profit.total_earned - profit.amount).toLocaleString()}₽
• Статистика профитов: ${profit.profit_count} → ${Math.max(0, profit.profit_count - 1)}
• Проектная касса уменьшится на ${profit.amount.toLocaleString()}₽

Это действие <b>необратимо</b>!`;

      const keyboard = {
        inline_keyboard: [
          [{ text: '✅ Да, удалить', callback_data: `delprofit_confirm_${profit.id}` }],
          [{ text: '⬅️ Назад к списку', callback_data: 'delprofit_list' }, { text: '❌ Отмена', callback_data: 'delprofit_cancel' }]
        ]
      };

      bot.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup: keyboard });
    }
  );
}

// Выполнить удаление профита
function executeProfitDeletion(chatId, profitId) {
  db.get(
    `SELECT p.id, p.user_id, p.amount, p.amount_to_pay, p.direction,
            u.username, u.name
     FROM profits p
     LEFT JOIN users u ON u.user_id = p.user_id
     WHERE p.id = ?`,
    [profitId],
    (err, profit) => {
      if (err || !profit) {
        bot.sendMessage(chatId, '❌ Профит не найден');
        return;
      }

      const xpGain = battlepass.xpFromAmount(profit.amount, profit.direction);

      // 1. Удаляем profit_shares
      db.run('DELETE FROM profit_shares WHERE profit_id = ?', [profitId], (err) => {
        if (err) console.error('Error deleting profit_shares:', err);
      });

      // 2. Удаляем community_profits (если есть)
      db.run('DELETE FROM community_profits WHERE profit_id = ?', [profitId], (err) => {
        if (err) console.error('Error deleting community_profits:', err);
      });

      // 3. Удаляем сам профит
      db.run('DELETE FROM profits WHERE id = ?', [profitId], (err) => {
        if (err) {
          console.error('Error deleting profit:', err);
          bot.sendMessage(chatId, '❌ Ошибка при удалении профита');
          return;
        }

        // 4. Обновляем статистику воркера
        db.run(`UPDATE users SET
          balance = MAX(0, balance - ?),
          total_earned = MAX(0, total_earned - ?),
          battlepass_earned = MAX(0, COALESCE(battlepass_earned, 0) - ?),
          battlepass_xp = MAX(0, COALESCE(battlepass_xp, 0) - ?),
          profit_count = MAX(0, profit_count - 1)
        WHERE user_id = ?`,
        [profit.amount_to_pay, profit.amount, profit.amount, xpGain, profit.user_id],
        (err) => {
          if (err) console.error('Error updating user stats:', err);
        });

        // 5. Обновляем статус воркера
        utils.updateWorkerStatus(profit.user_id, () => {});

        // 6. Обновляем статистику проекта
        db.get('SELECT value FROM stats WHERE key = ?', ['project_balance'], (err, row) => {
          if (!err && row) {
            const newBalance = Math.max(0, parseInt(row.value || '0') - profit.amount);
            db.run('UPDATE stats SET value = ? WHERE key = ?', [newBalance.toString(), 'project_balance']);
          }
        });
        db.get('SELECT value FROM stats WHERE key = ?', ['total_profits'], (err, row) => {
          if (!err && row) {
            const newCount = Math.max(0, parseInt(row.value || '0') - 1);
            db.run('UPDATE stats SET value = ? WHERE key = ?', [newCount.toString(), 'total_profits']);
          }
        });

        // 7. Обновляем закреп
        updatePinnedMessage(bot, GENERAL_CHAT_ID).catch(() => {});

        const worker = profit.username ? `@${profit.username}` : profit.name || `ID:${profit.user_id}`;
        bot.sendMessage(chatId, `✅ <b>Профит #${profit.id} удалён</b>

Воркер: ${worker}
Сумма: ${profit.amount.toLocaleString()}₽
Статистика воркера и проекта обновлены.`, { parse_mode: 'HTML' });
      });
    }
  );
}

// Команда /delprofit — панель удаления профитов (только админы)
bot.onText(/\/delprofit(?:@[\w_]+)?(?:\s|$)/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminIds.includes(userId)) {
    bot.sendMessage(chatId, '❌ У вас нет прав администратора');
    return;
  }

  if (msg.chat.type !== 'private') {
    bot.sendMessage(chatId, '❌ Эта команда работает только в личных сообщениях');
    return;
  }

  showProfitList(chatId, userId, 0);
});

// Обработка callback для удаления профитов
bot.on('callback_query', (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = query.data;

  if (!data.startsWith('delprofit_')) return;
  if (!adminIds.includes(userId)) {
    bot.answerCallbackQuery(query.id, { text: '❌ Нет прав', show_alert: true });
    return;
  }

  bot.answerCallbackQuery(query.id);

  // Отмена
  if (data === 'delprofit_cancel') {
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    bot.sendMessage(chatId, '❌ Удаление профита отменено');
    return;
  }

  // Список профитов
  if (data === 'delprofit_list') {
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    showProfitList(chatId, userId, 0);
    return;
  }

  // Пагинация
  if (data.startsWith('delprofit_page_')) {
    const page = parseInt(data.replace('delprofit_page_', ''));
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    showProfitList(chatId, userId, page);
    return;
  }

  // Выбор профита
  if (data.startsWith('delprofit_select_')) {
    const profitId = parseInt(data.replace('delprofit_select_', ''));
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    showDeleteConfirmation(chatId, profitId);
    return;
  }

  // Подтверждение удаления
  if (data.startsWith('delprofit_confirm_')) {
    const profitId = parseInt(data.replace('delprofit_confirm_', ''));
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    executeProfitDeletion(chatId, profitId);
    return;
  }

  // Поиск по username
  if (data === 'delprofit_search') {
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    profitDeleteState[userId] = { mode: 'search_username' };
    bot.sendMessage(chatId, '🔍 Введите username для поиска профитов (без @):');
    return;
  }

  // Поиск по ID профита
  if (data === 'delprofit_search_id') {
    bot.deleteMessage(chatId, query.message.message_id).catch(() => {});
    profitDeleteState[userId] = { mode: 'search_id' };
    bot.sendMessage(chatId, '🔍 Введите ID профита для поиска:');
    return;
  }
});

// Обработка текстовых сообщений для поиска профитов
bot.on('message', (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (msg.chat.type !== 'private') return;
  if (!adminIds.includes(userId)) return;

  const state = profitDeleteState[userId];
  if (!state) return;

  const text = (msg.text || '').trim();
  if (!text) return;

  if (state.mode === 'search_username') {
    const searchTerm = text.replace(/^@+/, '').toLowerCase();

    db.all(
      `SELECT p.id, p.user_id, p.amount, p.amount_to_pay, p.direction, p.created_at,
              u.username, u.name
       FROM profits p
       LEFT JOIN users u ON u.user_id = p.user_id
       WHERE LOWER(u.username) = ? OR LOWER(u.name) = ?
       ORDER BY p.id DESC
       LIMIT 10`,
      [searchTerm, searchTerm],
      (err, rows) => {
        delete profitDeleteState[userId];

        if (err) {
          bot.sendMessage(chatId, '❌ Ошибка поиска');
          return;
        }

        if (!rows || rows.length === 0) {
          bot.sendMessage(chatId, '📭 Профиты не найдены для этого пользователя');
          return;
        }

        let text = `<b>🔍 Результаты поиска:</b>\n\n`;
        const buttons = [];
        for (const p of rows) {
          const dirName = p.direction === 1 ? 'Биржа' : p.direction === 2 ? 'Прямой' : 'Букмекер';
          const date = p.created_at ? new Date(p.created_at + 'Z').toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '?';
          const worker = p.username ? `@${p.username}` : p.name || `ID:${p.user_id}`;
          text += `<b>#${p.id}</b> | ${worker} | ${p.amount.toLocaleString()}₽ | ${dirName} | ${date}\n`;
          buttons.push([{ text: `❌ #${p.id} — ${p.amount.toLocaleString()}₽`, callback_data: `delprofit_select_${p.id}` }]);
        }
        buttons.push([{ text: '⬅️ Назад к списку', callback_data: 'delprofit_list' }, { text: '❌ Отмена', callback_data: 'delprofit_cancel' }]);

        bot.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: buttons } });
      }
    );
  } else if (state.mode === 'search_id') {
    const profitId = parseInt(text);

    if (isNaN(profitId)) {
      bot.sendMessage(chatId, '❌ Введите корректный числовой ID');
      return;
    }

    delete profitDeleteState[userId];
    showDeleteConfirmation(chatId, profitId);
  }
});

console.log('🤖 Бот запущен...');
