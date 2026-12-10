#!/usr/bin/env python3
"""Switch the main Telegram bot on the VPS without printing or committing its token."""

from datetime import datetime, timezone
from getpass import getpass
import os
from pathlib import Path
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / '.env'
USERNAME = 'Dezik_xBOT'
BOT_ID = '9183332078'

VERIFY_SCRIPT = r"""
require('dotenv').config({ path: '.env', override: true });
process.env.BOT_TOKEN = process.env.NEW_MAIN_BOT_TOKEN;
const TelegramBot = require('node-telegram-bot-api');
const { telegramRequestOptions } = require('./telegram_proxy');
const proxy = process.env.TELEGRAM_PROXY;
const request = proxy ? telegramRequestOptions(proxy) : undefined;
const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: false, request });
bot.getMe().then(me => {
  if (String(me.id) !== process.env.EXPECTED_BOT_ID ||
      String(me.username).toLowerCase() !== process.env.EXPECTED_BOT_USERNAME.toLowerCase()) {
    console.error('Token belongs to a different bot');
    process.exitCode = 2;
    return;
  }
  console.log('Token verified for @' + me.username + ' (ID ' + me.id + ')');
}).catch(error => {
  console.error('Telegram getMe failed:', error.code || error.message);
  process.exitCode = 1;
});
"""


def main():
    if os.geteuid() != 0:
        raise RuntimeError('Run as root on the VPS')
    if not ENV_FILE.exists():
        raise RuntimeError(f'{ENV_FILE} does not exist')

    token = getpass('Новый BOT_TOKEN (ввод скрыт): ').strip()
    if not token.startswith(BOT_ID + ':'):
        raise ValueError('Token ID does not match the new bot')

    verify_env = {**os.environ, 'NEW_MAIN_BOT_TOKEN': token,
                  'EXPECTED_BOT_ID': BOT_ID, 'EXPECTED_BOT_USERNAME': USERNAME}
    verified = subprocess.run(['node', '-e', VERIFY_SCRIPT], cwd=ROOT, env=verify_env,
                              capture_output=True, text=True, timeout=30, check=False)
    if verified.returncode:
        raise RuntimeError(verified.stderr.strip() or 'Bot token verification failed')
    print(verified.stdout.strip())

    backup = ROOT / f'.env.before-main-bot-{datetime.now(timezone.utc):%Y%m%d%H%M%S}'
    shutil.copy2(ENV_FILE, backup)
    backup.chmod(0o600)

    lines = [line for line in ENV_FILE.read_text(encoding='utf-8').splitlines()
             if not line.startswith(('BOT_TOKEN=', 'BOT_USERNAME=', 'PINNED_MESSAGE_ID='))]
    lines.extend((f'BOT_TOKEN={token}', f'BOT_USERNAME={USERNAME}'))
    ENV_FILE.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    ENV_FILE.chmod(0o600)

    pm2_env = {**os.environ, 'BOT_TOKEN': token, 'BOT_USERNAME': USERNAME,
               'PINNED_MESSAGE_ID': ''}
    for service in ('axe-bot', 'axe-web', 'grooming-bot'):
        subprocess.run(['pm2', 'restart', service, '--update-env'], cwd=ROOT,
                       env=pm2_env, check=True)
    subprocess.run(['pm2', 'save'], cwd=ROOT, env=pm2_env, check=True)
    print('Основной бот переключён на @' + USERNAME)
    print('Резервная копия прежнего .env:', backup)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Ошибка переключения:', error, file=sys.stderr)
        sys.exit(1)
