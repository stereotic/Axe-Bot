const { randomBytes } = require('node:crypto');
const path = require('node:path');

const parseInvite = text => /^\/start(?:@\w+)? move_([a-f0-9]{32})$/.exec(text)?.[1];
class Denied extends Error {}

function check(db, id, receiving) {
  const u = db.prepare('SELECT * FROM users WHERE user_id=? AND application_approved=1').get(id);
  if (!u) throw new Denied('Оба аккаунта должны пройти регистрацию и получить одобрение.');
  if (u.balance !== 0 || db.prepare("SELECT 1 FROM withdrawals WHERE user_id=? AND status IN ('pending','processing')").get(id))
    throw new Denied('Перенос возможен после завершения выплат при нулевом балансе обоих аккаунтов.');
  if (db.prepare("SELECT 1 FROM curator_detach_requests WHERE student_id=? AND status IN ('pending','processing')").get(id))
    throw new Denied('Сначала завершите отвязку куратора.');
  const history = db.prepare('SELECT count(*) n, coalesce(sum(amount),0) total FROM profits WHERE user_id=?').get(id);
  if (receiving && (u.status !== 'NEW' || u.total_earned || u.profit_count || history.n ||
      u.battlepass_xp || u.battlepass_earned || u.curator ||
      db.prepare('SELECT 1 FROM tickets WHERE user_id=?').get(id) ||
      db.prepare('SELECT 1 FROM chat_unlocks WHERE user_id=?').get(id)))
    throw new Denied('Для получения нужен пустой профиль без прогресса и куратора.');
  if (!receiving && (history.n !== u.profit_count || history.total !== u.total_earned))
    throw new Denied('История профиля требует сверки с администрацией.');
  return u;
}

// Dedicated connection: no other handler can enqueue writes inside this transaction.
function transition(db, actor, action, token, now = Date.now()) {
  if (!Number.isSafeInteger(actor) || actor <= 0) throw new Denied('Неверный аккаунт.');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS profile_moves (
      token TEXT PRIMARY KEY, owner INTEGER NOT NULL, recipient INTEGER,
      expires INTEGER NOT NULL, completed INTEGER)`);
    db.prepare('DELETE FROM profile_moves WHERE completed IS NULL AND expires<=?').run(now);
    let result;
    if (action === 'new') {
      check(db, actor, false);
      db.prepare('DELETE FROM profile_moves WHERE owner=? AND completed IS NULL').run(actor);
      token = randomBytes(16).toString('hex');
      db.prepare('INSERT INTO profile_moves(token,owner,expires) VALUES(?,?,?)').run(token, actor, now + 600000);
      result = { token };
    } else {
      const request = db.prepare('SELECT * FROM profile_moves WHERE token=? AND completed IS NULL').get(token || '');
      const invalid = new Denied('Заявка недоступна или срок истёк.');
      if (!request) throw invalid;
      const { owner, recipient } = request;
      if (action === 'accept' && actor !== owner && recipient === null) {
        check(db, actor, true);
        db.prepare('UPDATE profile_moves SET recipient=? WHERE token=?').run(actor, token);
        result = { owner };
      } else if (action === 'cancel' && (actor === owner || actor === recipient)) {
        db.prepare('DELETE FROM profile_moves WHERE token=?').run(token);
      } else if (action === 'confirm' && actor === owner && recipient && recipient !== owner) {
        const u = check(db, owner, false);
        const target = check(db, recipient, true);
        db.prepare(`UPDATE users SET name=?,status=?,total_earned=?,profit_count=?,battlepass_earned=?,
          battlepass_xp=?,profile_hidden=?,curator=?,percent=? WHERE user_id=?`).run(
          u.name,u.status,u.total_earned,u.profit_count,u.battlepass_earned,u.battlepass_xp,
          u.profile_hidden,u.curator,u.percent,recipient);
        db.prepare(`UPDATE users SET name='#Worker'||coalesce(worker_number,user_id),status='NEW',
          total_earned=0,profit_count=0,battlepass_earned=0,battlepass_xp=0,profile_hidden=1,
          curator=NULL,percent=NULL WHERE user_id=?`).run(owner);
        db.prepare(`UPDATE community_profits SET user_id=? WHERE user_id=?
          AND profit_id IN (SELECT id FROM profits WHERE user_id=?)`).run(recipient,owner,owner);
        db.prepare('UPDATE profits SET user_id=? WHERE user_id=?').run(recipient,owner);
        db.prepare('UPDATE tickets SET user_id=?,username=? WHERE user_id=?').run(recipient,target.username,owner);
        db.prepare('UPDATE chat_unlocks SET user_id=? WHERE user_id=?').run(recipient,owner);
        db.prepare('UPDATE profile_moves SET completed=? WHERE token=?').run(now,token);
        db.prepare(`DELETE FROM profile_moves WHERE completed IS NULL AND
          (owner IN (?,?) OR recipient IN (?,?))`).run(owner,recipient,owner,recipient);
        result = { recipient };
      } else throw invalid;
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function handle(bot, event, action, token) {
  const id = event.from.id;
  const chat = event.chat || event.message?.chat;
  if (!event.chat) await bot.answerCallbackQuery(event.id).catch(() => {});
  if (chat?.type !== 'private' || chat.id !== id || event.from.is_bot) return;
  if (!['new','accept','confirm','cancel'].includes(action)) return;
  const send = (to, text, buttons) => bot.sendMessage(to, text, buttons ?
    { reply_markup: { inline_keyboard: [buttons] } } : {}).catch(() => null);
  if (event.chat) {
    return send(id, 'Принять перенос на этот аккаунт? Подтверждайте только свою ссылку. Владелец старого профиля увидит ваш Telegram ID и имя пользователя.',
      [{ text: 'Принять на этот аккаунт', callback_data: 'move:accept:' + token }]);
  }
  let result;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(__dirname, 'database.db'));
    try { result = transition(db, id, action, token); }
    finally { db.close(); }
  } catch (error) {
    if (error instanceof Denied) return send(id, error.message);
    console.error('[profile move]', error.code);
    return send(id, 'Не удалось обработать заявку. Проверьте профиль.');
  }
  const cancel = key => ({ text: 'Отменить', callback_data: 'move:cancel:' + key });
  if (action === 'new') {
    const url = 'https://t.me/' + (process.env.BOT_USERNAME || 'Dezik_xBOT') + '?start=move_' + result.token;
    return send(id, 'Откройте ссылку со своего нового аккаунта и нажмите «Старт». Ссылка действует 10 минут. Никому её не передавайте. Затем подтвердите перенос здесь.\n' + url, [cancel(result.token)]);
  }
  if (action === 'accept') {
    const sent = await send(result.owner, 'Перенести ваш профиль на Telegram ID ' + id +
      (event.from.username ? ' (@' + event.from.username + ')' : '') +
      '?\nСтарый профиль обнулится. Перейдут имя, статус, профиты, AXE PASS, билеты и куратор. Кошельки и история выплат останутся на своих аккаунтах. Если это не ваш аккаунт, отмените заявку.',
      [{ text: 'Подтверждаю перенос', callback_data: 'move:confirm:' + token }, cancel(token)]);
    return send(id, sent ? 'Подтвердите перенос на старом аккаунте.' : 'Не удалось доставить запрос владельцу. Создайте новую ссылку на старом аккаунте.', [cancel(token)]);
  }
  if (action === 'cancel') return send(id, 'Перенос отменён.');
  await Promise.all([send(id, 'Профиль перенесён на ID ' + result.recipient), send(result.recipient, 'Профиль перенесён. Откройте /me.')]);
}

module.exports = { handle, parseInvite, transition };
