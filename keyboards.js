// Кнопка мини-аппа. Telegram принимает web_app только по https — иначе строку не рисуем.
// URL читаем из .env при КАЖДОМ показе профиля: туннель перезапускается с новым адресом,
// и кнопка подхватывает его без перезапуска бота.
const fs = require('fs');
const path = require('path');
const PRODUCTION_BATTLEPASS_URL = 'https://axe.crystalcards.store';

// URL мини-аппа кэшируем на 30с: перезапущенный туннель подхватывается без
// перезапуска бота, но .env не читается с диска при каждом показе меню.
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
    let url = PRODUCTION_BATTLEPASS_URL;
    if (m && /^https:\/\//.test(m[1].trim()) && !/\.trycloudflare\.com\/?$/.test(m[1].trim())) {
      url = m[1].trim();
    }
    battlePassCache = { url, at: now };
    return url;
  } catch (e) { /* .env нет — кнопки не будет */ }
  battlePassCache = { url: PRODUCTION_BATTLEPASS_URL, at: now };
  return PRODUCTION_BATTLEPASS_URL;
}

const keyboards = {
  main: {
    remove_keyboard: true
  },

  get menu() {
    const battlePassUrl = getBattlePassUrl();
    let passUrl = battlePassUrl;
    try {
      const parsed = new URL(battlePassUrl);
      parsed.pathname = '/pass';
      parsed.search = '';
      parsed.hash = '';
      passUrl = parsed.toString();
    } catch (e) { /* fallback to the configured mini-app URL */ }
    const passButton = battlePassUrl
      ? { text: 'AXE PASS', icon_custom_emoji_id: '5445088267181531740', web_app: { url: passUrl } }
      : { text: 'AXE PASS', icon_custom_emoji_id: '5445088267181531740', callback_data: 'battlepass_unavailable' };

    return {
      inline_keyboard: [
        [{ text: 'Профиль', callback_data: 'profile' }],
        [passButton],
        [
          { text: 'Букмекер', callback_data: 'card' },
          { text: 'Биржа', callback_data: 'work' }
        ],
        [
          { text: 'Комьюнити', callback_data: 'community' },
          { text: 'Обучение', callback_data: 'training' }
        ],
        [
          { text: 'Feedback', url: 'https://t.me/AXE_TEAM_Official' },
          { text: 'Полезное', callback_data: 'useful' }
        ],
        [
          { text: 'AXE SMS', icon_custom_emoji_id: '5452028784008010696', url: 'https://t.me/AXE_SMS_xBot' },
          { text: 'AXE DICE', icon_custom_emoji_id: '5447414344159631158', url: 'https://t.me/AXE_DICE_xBot' }
        ],
        [{ text: 'INFO', icon_custom_emoji_id: '5449873797052148929', callback_data: 'information' }],
        [{ text: 'AXE Poker Project', icon_custom_emoji_id: '5445164597340316440', url: 'https://t.me/AXE_PokerProject_xBot' }]
      ]
    };
  },

  work: {
    inline_keyboard: [
      [{ text: 'WORK-Панель', web_app: { url: 'https://enixbit.com/worker' } }],
      [{ text: 'Материалы', url: 'https://t.me/+_ar-kJayFPExNmMy' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  bookmaker: {
    inline_keyboard: [
      [{ text: 'Work-Панель', web_app: { url: 'https://limebet.top/traffpanel' } }],
      [{ text: 'Расписание матчей', url: 'https://t.me/+fDxvm7h765ZjZDQy' }],
      [{ text: 'Материалы', url: 'https://t.me/+_ar-kJayFPExNmMy' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  training: {
    inline_keyboard: [
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  card: {
    inline_keyboard: [
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  settings_menu: {
    inline_keyboard: [
      [{ text: 'Настройки профиля', callback_data: 'profile_settings' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  useful: {
    inline_keyboard: [
      [{ text: 'AXE PROXI', icon_custom_emoji_id: '5449523636958438337', url: 'https://t.me/AxeProxyrobot' }],
      [{ text: 'AXE SMS', icon_custom_emoji_id: '5451807855185273693', url: 'https://t.me/AXE_SMS_xBot' }],
      [{ text: 'AXE SPAM', icon_custom_emoji_id: '5444879892548198876', url: 'https://t.me/Axe_spm_xBOT' }],
      [{ text: 'AXE VPN', icon_custom_emoji_id: '5452080710162619656', url: 'https://t.me/AXE_VPNxBot' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  profile: () => ({
    inline_keyboard: [
      [{ text: 'Оформить выплату', callback_data: 'withdraw' }],
      [{ text: 'Настройки', callback_data: 'profile_settings' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  }),

  profile_settings: (isHidden, curator) => ({
    inline_keyboard: [
      [{ text: 'Изменить Name', callback_data: 'change_name' }],
      [{ text: isHidden ? 'Открыть профиль' : 'Скрыть профиль', callback_data: 'hide_profile' }],
      [{ text: '💼 Кошелек для выплаты', callback_data: 'payout_wallet' }],
      [{ text: 'Перенести профиль', callback_data: 'transfer_profile' }],
      ...(curator ? [[{ text: 'Отвязаться от куратора', callback_data: 'detach_curator' }]] : []),
      [{ text: 'Назад', callback_data: 'profile' }]
    ]
  }),

  payout_wallet: (method) => ({
    inline_keyboard: [
      [{ text: method === 'cryptobot' ? 'СryptoBot✅' : 'СryptoBot', callback_data: 'wallet_set_cryptobot' }],
      [{ text: method === 'xrocket' ? 'xRocket✅' : 'xRocket', callback_data: 'wallet_set_xrocket' }],
      [
        { text: method === 'trc20' ? 'TRC20✅' : 'TRC20', callback_data: 'wallet_set_trc20' },
        { text: method === 'bep20' ? 'BEP20✅' : 'BEP20', callback_data: 'wallet_set_bep20' }
      ],
      [{ text: 'Назад', callback_data: 'profile_settings' }]
    ]
  }),

  feedback: {
    inline_keyboard: [
      [{ text: 'Feedback', url: 'https://t.me/AXE_TEAM_Official' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  materials: {
    inline_keyboard: [
      [{ text: 'Материалы', url: 'https://t.me/+_ar-kJayFPExNmMy' }],
      [{ text: 'Назад', callback_data: 'work' }]
    ]
  },

  community: {
    inline_keyboard: [
      [{ text: 'Создать комьюнити', callback_data: 'create_community' }],
      [{ text: 'Назад в меню', callback_data: 'back_to_menu' }]
    ]
  },

  application_start: {
    inline_keyboard: [
      [{ text: 'Начать', callback_data: 'start_application' }]
    ]
  },

  rules_confirm: {
    inline_keyboard: [
      [{ text: 'Ознакомлен', callback_data: 'rules_confirmed' }]
    ]
  },

  subscription_check: {
    inline_keyboard: [
      [{ text: 'AXE | CHAT', url: 'https://t.me/+IfB7hA8SPC1lODc6' }],
      [{ text: 'AXE | NEWS', url: 'https://t.me/+hycJ-0Zv4d4yOGRi' }],
      [{ text: 'Проверить подписку', callback_data: 'check_subscription' }]
    ]
  },

  admin_application: (applicationId) => ({
    inline_keyboard: [
      [
        { text: 'Принять', callback_data: `approve_application_${applicationId}` },
        { text: 'Отклонить', callback_data: `reject_application_${applicationId}` }
      ]
    ]
  })
};

module.exports = keyboards;
