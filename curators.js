// Конфигурация кураторов: единый источник для бота и обработчиков.
const mentors = [
  null, // Старые кнопки Maximus_AXE с индексом 0 должны стать недействительными.
  {
    username: 'arach_axe',
    aliases: ['Arachnophobia_AXE'],
    userId: 8247581610,
    banner: 'mentor_alprazalam.jpg',
    service: 'Биржа, Букмекер',
    hiredAt: '05.08.2026',
    percent: 20,
    trainingProfits: 5,
    workingHours: '13:00 - 00:00',
    description: `Активный и опытный воркер. Обучу работе с разнообразным трафиком, так же дам советы и актуальные способы в поиске трафика, доведу твои навыки до совершенства. Перед обучение просьба ознакомиться с базовым мануалом по кардингу. Найду индивидуальный подход к каждому воркеру, отвечу на каждый ваш вопрос и наставлю на четкую и профессиональную работу. Покажу на вашем примере, что если есть цель и желание, то большие профиты окажутся в ваших руках.`,
    benefits: `• Обучение без мануалов!
• Материалы для работы за твой %
• Обучение по качественной обработке трафика
• Психологические маневры для большего шанса успеха на профит`
  }
];

function normalizeUsername(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase();
}

function mentorUsernames(mentor) {
  return [mentor.username, ...(mentor.aliases || [])];
}

function isMentorUsername(mentor, username) {
  const needle = normalizeUsername(username);
  return Boolean(mentor && needle && mentorUsernames(mentor).some((name) => normalizeUsername(name) === needle));
}

function displayCuratorUsername(username) {
  const mentor = getMentorByUsername(username);
  return mentor ? mentor.username : String(username || '').replace(/^@/, '');
}

function getMentorByIndex(index) {
  return mentors[index] || null;
}

function getMentorByUsername(username) {
  const needle = normalizeUsername(username);
  if (!needle) return null;
  return mentors.find((m) => isMentorUsername(m, needle)) || null;
}

function getMentorByCurrentUsername(username) {
  const needle = normalizeUsername(username);
  return mentors.find((m) => m && normalizeUsername(m.username) === needle) || null;
}

function getMentorByUser(userId, username) {
  const id = Number(userId);
  const boundMentor = mentors.find((m) => m && m.userId === id);
  if (boundMentor) return boundMentor;
  const mentor = getMentorByCurrentUsername(username);
  return mentor && !mentor.userId ? mentor : null;
}

// Резолвим Telegram ID куратора: сначала in-memory, затем по users таблице (username/name).
function resolveMentorChatId(db, mentor, callback) {
  if (mentor.userId) {
    callback(mentor.userId);
    return;
  }
  const needle = normalizeUsername(mentor.username);
  db.get(
    'SELECT user_id FROM users WHERE LOWER(username) = ? LIMIT 1',
    [needle],
    (err, row) => {
      if (!err && row) {
        mentor.userId = row.user_id;
        return callback(row.user_id);
      }
      callback(null);
    }
  );
}

// Процент куратора с профита: приоритет у записи ученика, фолбэк — конфиг куратора.
function resolveCuratorPercent(studentPercent, curatorUsername) {
  if (studentPercent && Number(studentPercent) > 0) return Number(studentPercent);
  const mentor = getMentorByUsername(curatorUsername);
  return mentor ? Number(mentor.percent) : 20;
}

const fmtRus = (n) => Number(n).toLocaleString('ru-RU').replace(/,/g, '.');

// Уведомление куратору о профите ученика: Твой ученик совершил профит!
function notifyCuratorOfProfit(bot, db, profit) {
  if (!profit || !profit.curator) return;
  const mentor = getMentorByUsername(profit.curator);
  if (!mentor) return;

  const percent = resolveCuratorPercent(profit.percent, profit.curator);
  const amount = Number(profit.amount) || 0;
  const curatorCut = Math.floor(amount * percent / 100);
  const student = String(profit.username || profit.name || '').replace(/^[@#]+/, '');
  const studentLabel = student ? `@${student}` : 'ID';
  const directionName = profit.directionName || 'Биржа';

  const text = `<b><tg-emoji emoji-id="5445088267181531740">🪓</tg-emoji>Твой ученик совершил профит!

Ученик: ${studentLabel}
Сервис: ${directionName}, (БК)
Сумма: ${fmtRus(amount)}₽
Твой профит: ${percent}% (${fmtRus(curatorCut)}₽)</b>`;

  resolveMentorChatId(db, mentor, (mentorChatId) => {
    if (!mentorChatId) return;
    bot.sendMessage(mentorChatId, text, { parse_mode: 'HTML' }).catch((err) => {
      console.error('Error sending curator profit notification:', err);
    });
  });
}

module.exports = {
  mentors,
  getMentorByIndex,
  getMentorByUsername,
  getMentorByCurrentUsername,
  getMentorByUser,
  mentorUsernames,
  isMentorUsername,
  displayCuratorUsername,
  resolveMentorChatId,
  resolveCuratorPercent,
  notifyCuratorOfProfit
};
