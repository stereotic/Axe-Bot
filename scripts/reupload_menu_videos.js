require('dotenv').config();

const fs = require('fs');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { telegramRequestOptions } = require('../telegram_proxy');

const chatId = Number(process.argv[2]);
if (!Number.isSafeInteger(chatId) || chatId <= 0) {
  console.error('Usage: node scripts/reupload_menu_videos.js <private_chat_id>');
  process.exit(1);
}

const token = process.env.BOT_TOKEN;
if (!token) throw new Error('BOT_TOKEN is missing');

const botId = token.split(':', 1)[0];
const cachePath = path.join(__dirname, '..', `.photo_file_id_cache_v2_${botId}.json`);
const cache = fs.existsSync(cachePath)
  ? JSON.parse(fs.readFileSync(cachePath, 'utf8'))
  : {};
const bot = new TelegramBot(token, {
  polling: false,
  request: telegramRequestOptions(process.env.TELEGRAM_PROXY)
});

async function upload(name) {
  const filePath = path.join(__dirname, '..', 'videos', name);
  const { size, mtimeMs } = fs.statSync(filePath);
  const key = `${filePath}:${size}:${mtimeMs}`;
  let sent;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      sent = await bot.sendVideo(chatId, filePath, {
        width: 2560,
        height: 1440,
        supports_streaming: true,
        caption: `Проверка видеобаннера: ${name}`
      });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      console.error(`${name}: upload attempt ${attempt} failed; retrying`);
      await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
    }
  }
  const video = sent.video;
  console.log(`${name}: Telegram reports ${video?.width}x${video?.height}, ${video?.file_size} bytes`);
  if (!video?.file_id || video.width !== 2560 || video.height !== 1440 || video.file_size !== size) {
    throw new Error(`Telegram did not preserve the expected video metadata for ${name}`);
  }
  cache[key] = video.file_id;
  fs.writeFileSync(cachePath, JSON.stringify(cache), { mode: 0o600 });
}

(async () => {
  for (const name of ['exchange.mp4', 'bookmaker.mp4']) {
    await upload(name);
  }
  console.log('Both menu videos are cached with 16:9 dimensions. Restart axe-bot to load the new IDs.');
})().catch((error) => {
  console.error('Video upload failed:', error.response?.body?.description || error.message);
  process.exitCode = 1;
});
