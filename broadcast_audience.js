const { STATUS_THRESHOLDS } = require('./utils');

const PRO_THRESHOLD = STATUS_THRESHOLDS.find(({ status }) => status === 'PRO').threshold;

function parseBroadcastAudience(text) {
  const match = String(text || '').trim().match(/^\/broadcast(?:@[\w_]+)?(?:\s+(\S+))?$/i);
  if (!match) return null;
  if (!match[1]) return 'all';
  return match[1].toLowerCase() === 'pro' ? 'pro' : null;
}

function selectBroadcastRecipients(users, audience, autoUserIdBase) {
  if (audience === 'all') return users;
  if (audience !== 'pro') return [];
  return users.filter((user) => {
    const userId = Number(user.user_id);
    return Number.isSafeInteger(userId) && userId > 0 && userId < autoUserIdBase &&
      Number(user.total_earned || 0) >= PRO_THRESHOLD;
  });
}

module.exports = { parseBroadcastAudience, selectBroadcastRecipients };
