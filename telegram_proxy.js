const { SocksProxyAgent } = require('socks-proxy-agent');

function telegramRequestOptions(proxyUrl) {
  const value = proxyUrl?.trim();
  if (!value) return undefined;

  const url = new URL(value);
  if (url.protocol === 'socks5:' || url.protocol === 'socks5h:') {
    return { agent: new SocksProxyAgent(url) };
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return { proxy: value };
  }
  throw new Error(`Unsupported TELEGRAM_PROXY protocol: ${url.protocol}`);
}

async function retryTelegramTls(operation) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const beforeTls = String(error?.message || '').includes('Client network socket disconnected before secure TLS connection was established');
      if (!beforeTls || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

module.exports = { telegramRequestOptions, retryTelegramTls };
