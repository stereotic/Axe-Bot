const emoji = (id, fallback) => `<tg-emoji emoji-id="${id}">${fallback}</tg-emoji>`;
const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
const rub = (value) => `${Number(value || 0).toLocaleString('en-US')}₽`;

function info(total, count) {
  return `<b>${emoji('5231311054616706267', '💸')} Выплаты
${emoji('5231154034907328477', '🔹')} Пополнение · 75%
${emoji('5231154034907328477', '🔹')} ТП Биржа · 10%
${emoji('5231086883093654240', '🔹')} Прямой перевод · 77%</b>

<b>${emoji('5231320868616972779', '📋')} Сервисы
${emoji('5231154034907328477', '🔹')} ${emoji('5415994480840979316', '📈')} Биржа WEB
${emoji('5231086883093654240', '🔹')} ${emoji('5228747861084123812', '🎰')} Букмекер WEB</b>

<b>${emoji('5230951132062332595', '🏦')} Касса проекта <i>${rub(total)}</i>
╰ Кол-во профитов · <i>${Number(count || 0).toLocaleString('en-US')} шт</i></b>

${emoji('5233190493650726494', '📅')} <b>Дата открытия проекта ·</b> 06.06.2026`;
}

const bookmaker = `<b>${emoji('5231320868616972779', '📋')} Сервис · Букмекер</b>

<b>${emoji('5233408562025243722', '🌐')} Сайт</b>
${emoji('5231086883093654240', '🔹')} <a href="https://limebet.top/"><b>Открыть сайт</b></a>

<b>${emoji('5233588297816646088', '💬')} Тех.Поддержка</b>
${emoji('5231086883093654240', '🔹')} <b>[9-21] @Aether_AXE</b>

<b>${emoji('5231240179066382143', '📖')} Мануал</b>
${emoji('5231086883093654240', '🔹')} <a href="https://telegra.ph/Bukmeker-11-09"><b>Букмекер</b></a> ← Читать

${emoji('5233469215553400739', '⚠️')}<b>WORK-Панель открывается в формате WEB и MiniApp</b>`;

const exchange = `<b>${emoji('5231320868616972779', '📋')} Сервис · Биржа WEB</b> <i>(TRADE, NFT, Акции, Exchange)</i>

<b>${emoji('5233408562025243722', '🌐')} Сайт</b>
${emoji('5231086883093654240', '🔹')} <a href="https://enixbit.com/"><b>Открыть сайт</b></a>

<b>${emoji('5233499800015508754', '💬')} Фейк отзывы</b>
${emoji('5231154034907328477', '🔹')} <a href="https://zeronoise.wiki/"><b>Zeronoise</b></a>
${emoji('5231086883093654240', '🔹')} <a href="https://kursiv.world/"><b>Kursiv</b></a>

<b>${emoji('5233588297816646088', '💬')} Тех.Поддержка</b>
${emoji('5231086883093654240', '🔹')} <b>[9-21] @arach_axe</b>

<b>${emoji('5231240179066382143', '📖')} Мануал</b>
${emoji('5231086883093654240', '🔹')} <a href="https://telegra.ph/Birzha-11-11-4"><b>Биржа</b></a> ← Читать

${emoji('5233469215553400739', '⚠️')}<b>WORK-Панель открывается в формате WEB и MiniApp</b>`;

function profile(user, topPosition, status, { includeWallet = true } = {}) {
  const methods = { cryptobot: 'CryptoBot', xrocket: 'XRocet', trc20: 'TRC20', bep20: 'BEP20' };
  const method = methods[user.payout_method] || 'CryptoBot';
  return `<b>${emoji('5233285047355745418', '👤')}Воркер:</b> @${escapeHtml(user.username || 'unknown')}
${emoji('5231154034907328477', '🔹')} <b>Name:</b> ${escapeHtml(user.name || '#')}
${emoji('5231086883093654240', '🔹')} <b>Статус:</b> ${escapeHtml(status)}

<b>${emoji('5231181660136975550', '🏆')} Место в топе: ${Number(topPosition || 0)}</b>

${emoji('5230998471191869430', '🏦')} <b>Касса воркера:</b> <i>${rub(user.total_earned)}</i>
${emoji('5231086883093654240', '🔹')} <b>Кол-во профитов:</b> ${Number(user.profit_count || 0)}${includeWallet ? `

<b>${emoji('5231233715140605063', '💼')} Кошелек</b>
${emoji('5231154034907328477', '🔹')} <b>${method}</b>
${emoji('5231086883093654240', '🔹')} <b>К выплате: ${rub(user.balance)}</b>` : ''}`;
}

function mentorCard(mentor, studentsCount, months) {
  return `<b>${emoji('5231053189075216988', '👨‍🏫')}Куратор: @${escapeHtml(mentor.username)}</b>

${emoji('5231428577806823429', '🔹')}${emoji('5231320868616972779', '📋')}<b>Сервисы</b> - ${escapeHtml(mentor.service)}
${emoji('5231154034907328477', '🔹')}${emoji('5230996967953314735', '🕒')}<b>На должности</b> - ${escapeHtml(months)}
${emoji('5231154034907328477', '🔹')}${emoji('5230967852370012935', '👥')}<b>Обучается</b> - ${Number(studentsCount || 0)} чел
${emoji('5231154034907328477', '🔹')}${emoji('5231273529487439418', '📊')}<b>Процент с профита</b> - ${Number(mentor.percent)}%
${emoji('5231154034907328477', '🔹')}${emoji('5231015023995826636', '📖')}<b>Время обучения</b> - ${Number(mentor.trainingProfits)} профитов
${emoji('5231086883093654240', '🔹')}${emoji('5231324227281402527', '🕒')}<b>Рабочее время</b> - ${escapeHtml(mentor.workingHours)} Мск

${emoji('5231432847004316363', '📝')}<b>Описание:</b>
<i>${escapeHtml(mentor.description)}</i>

${emoji('5233658980093440657', '💡')}<b>Что ты получаешь?:</b>
${escapeHtml(mentor.benefits)}`;
}

module.exports = { info, bookmaker, exchange, profile, mentorCard };
