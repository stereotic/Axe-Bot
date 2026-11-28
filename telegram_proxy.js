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

module.exports = { telegramRequestOptions };
