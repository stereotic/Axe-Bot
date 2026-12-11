function parseModerationCommand(text, command, replyUserId) {
  const match = String(text || '').trim().match(new RegExp(`^/${command}(?:@[\\w_]+)?(?:\\s+([\\s\\S]*))?$`, 'i'));
  if (!match) return null;

  const parts = String(match[1] || '').trim().split(/\s+/).filter(Boolean);
  let targetUserId = replyUserId || null;
  let minutes = 60;

  if (!targetUserId && parts.length && /^\d+$/.test(parts[0])) {
    targetUserId = Number(parts.shift());
  }
  if (command === 'mute' && targetUserId && parts.length && /^\d+$/.test(parts[0])) {
    minutes = Number(parts.shift());
  }

  const reason = parts.join(' ').trim();
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) return { error: 'target' };
  if (command === 'mute' && (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600)) {
    return { error: 'duration' };
  }
  return { targetUserId, minutes, reason };
}

module.exports = { parseModerationCommand };
