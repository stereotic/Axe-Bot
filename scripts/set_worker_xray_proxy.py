#!/usr/bin/env python3
"""Replace only Xray's telegram-socks outbound, with verification and rollback."""

import base64
import copy
from datetime import datetime, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time


CONFIG = Path('/usr/local/etc/xray/config.json')
XRAY = '/usr/local/bin/xray'
TARGET = 'api.telegram.org'
TELEGRAM_DC = '149.154.175.53'


def read_exact(connection, count):
    data = b''
    while len(data) < count:
        part = connection.recv(count - len(data))
        if not part:
            raise OSError('proxy closed the connection')
        data += part
    return data


def check_tls(connection):
    with ssl.create_default_context().wrap_socket(connection, server_hostname=TARGET) as tls:
        tls.settimeout(8)
        tls.sendall(f'HEAD / HTTP/1.1\r\nHost: {TARGET}\r\nConnection: close\r\n\r\n'.encode())
        if not tls.recv(16).startswith(b'HTTP/'):
            raise OSError('Telegram did not return an HTTP response')


def probe_http(host, port, user, password, destination=TARGET):
    with socket.create_connection((host, port), timeout=8) as connection:
        connection.settimeout(8)
        token = base64.b64encode(f'{user}:{password}'.encode()).decode()
        request = (f'CONNECT {destination}:443 HTTP/1.1\r\n'
                   f'Host: {destination}:443\r\nProxy-Authorization: Basic {token}\r\n\r\n')
        connection.sendall(request.encode())
        response = b''
        while b'\r\n\r\n' not in response and len(response) < 8192:
            response += read_exact(connection, 1)
        if not response.startswith(b'HTTP/') or b' 200 ' not in response.split(b'\r\n', 1)[0]:
            raise OSError('HTTP CONNECT was rejected')
        if destination == TARGET:
            check_tls(connection)


def probe_socks(host, port, user, password, destination=TARGET):
    user_bytes, pass_bytes = user.encode(), password.encode()
    if len(user_bytes) > 255 or len(pass_bytes) > 255:
        raise ValueError('SOCKS credentials are too long')
    with socket.create_connection((host, port), timeout=8) as connection:
        connection.settimeout(8)
        method = 2 if user or password else 0
        connection.sendall(bytes([5, 1, method]))
        if read_exact(connection, 2) != bytes([5, method]):
            raise OSError('SOCKS authentication method is unavailable')
        if method == 2:
            connection.sendall(bytes([1, len(user_bytes)]) + user_bytes + bytes([len(pass_bytes)]) + pass_bytes)
            if read_exact(connection, 2) != b'\x01\x00':
                raise OSError('SOCKS authentication failed')
        target = destination.encode()
        connection.sendall(b'\x05\x01\x00\x03' + bytes([len(target)]) + target + (443).to_bytes(2, 'big'))
        reply = read_exact(connection, 4)
        if reply[:2] != b'\x05\x00':
            raise OSError('SOCKS CONNECT was rejected')
        address_length = {1: 4, 4: 16}.get(reply[3])
        if reply[3] == 3:
            address_length = read_exact(connection, 1)[0]
        if address_length is None:
            raise OSError('Invalid SOCKS response')
        read_exact(connection, address_length + 2)
        if destination == TARGET:
            check_tls(connection)


def command(*args, timeout=20):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed with exit code {result.returncode}')


def verify_local_route():
    deadline = time.monotonic() + 10
    while True:
        try:
            probe_socks('127.0.0.1', 10808, '', '', TELEGRAM_DC)
            return
        except ConnectionRefusedError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.5)


def main():
    if os.geteuid() != 0:
        raise RuntimeError('Run this script as root on the server')
    raw = getpass('Новый прокси IP:порт:логин:пароль (ввод скрыт): ').strip()
    parts = raw.split(':', 3)
    if len(parts) != 4 or not parts[0] or not parts[1].isdigit() or not all(parts[2:]):
        raise ValueError('Expected IP:port:username:password')
    host, port_text, user, password = parts
    port = int(port_text)
    if not 1 <= port <= 65535:
        raise ValueError('Invalid port')

    protocol = None
    for candidate, probe in (('http', probe_http), ('socks', probe_socks)):
        try:
            probe(host, port, user, password)
            probe(host, port, user, password, TELEGRAM_DC)
            protocol = candidate
            break
        except (OSError, ssl.SSLError, ValueError) as error:
            print(f'{candidate} check failed: {type(error).__name__}: {error}', file=sys.stderr)
    if protocol is None:
        raise RuntimeError('New proxy did not reach Telegram; Xray was not changed')

    original = json.loads(CONFIG.read_text())
    updated = copy.deepcopy(original)
    matches = [item for item in updated.get('outbounds', []) if item.get('tag') == 'telegram-socks']
    if len(matches) != 1:
        raise RuntimeError('Expected exactly one telegram-socks outbound; Xray was not changed')
    matches[0]['protocol'] = protocol
    matches[0]['settings'] = {'address': host, 'port': port, 'user': user, 'pass': password}
    matches[0].pop('streamSettings', None)

    backup = CONFIG.with_name(f'{CONFIG.name}.backup-{datetime.now(timezone.utc):%Y%m%d%H%M%S}')
    original_stat = CONFIG.stat()
    shutil.copy2(CONFIG, backup)
    backup.chmod(0o600)
    fd, temporary_name = tempfile.mkstemp(prefix='config.', suffix='.json', dir=CONFIG.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            json.dump(updated, output, ensure_ascii=False, indent=2)
            output.write('\n')
        os.chown(temporary, original_stat.st_uid, original_stat.st_gid)
        temporary.chmod(original_stat.st_mode & 0o777)
        command(XRAY, 'run', '-test', '-config', str(temporary))
        os.replace(temporary, CONFIG)
        try:
            stage = 'restart Xray'
            command('systemctl', 'restart', 'xray')
            stage = 'Telegram DC via Xray'
            verify_local_route()
            stage = 'restart telegram-account-worker'
            command('systemctl', 'restart', 'telegram-account-worker')
        except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
            shutil.copy2(backup, CONFIG)
            os.chown(CONFIG, original_stat.st_uid, original_stat.st_gid)
            CONFIG.chmod(original_stat.st_mode & 0o777)
            command('systemctl', 'restart', 'xray')
            raise RuntimeError(f'{stage} failed ({type(error).__name__}: {error}); previous Xray config restored')
    finally:
        temporary.unlink(missing_ok=True)

    print(f'Готово: telegram-socks использует {protocol} прокси {host}:{port}.')
    print(f'Резервная копия Xray: {backup}')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Ошибка: {error}', file=sys.stderr)
        sys.exit(1)
