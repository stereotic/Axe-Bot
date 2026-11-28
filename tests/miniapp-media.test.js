const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('emoji image requests use Telegram proxy and return binary data', async () => {
  const calls = [];
  const image = Buffer.from([0x52, 0x49, 0x46, 0x46]);
  const context = {
    module: { exports: {} }, console, Buffer, URL, URLSearchParams,
    __dirname: path.join(__dirname, '..'),
    process: { env: { TELEGRAM_PROXY: 'http://127.0.0.1:7890' } },
    require(name) {
      if (name === 'dotenv') return { config() {} };
      if (name === './database' || name === './battlepass') return {};
      if (name === './telegram_proxy') return { telegramRequestOptions: proxy => ({ proxy }) };
      if (name === 'request') return { get(options, cb) { calls.push(options); cb(null, { statusCode: 200 }, image); } };
      return require(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'battlepass_server.js'), 'utf8') + '\nmodule.exports.download=httpsBuffer;', context);
  const result = await context.module.exports.download('https://api.telegram.org/test');
  assert.equal(calls[0].proxy, 'http://127.0.0.1:7890');
  assert.equal(calls[0].timeout, 15000);
  assert.equal(calls[0].encoding, null);
  assert.deepEqual(result, image);
});

test('viewport blocks pinch while keeping single touch scrolling and restores failed avatars once', () => {
  const handlers = {};
  class Image {}
  const context = { HTMLImageElement: Image, document: { addEventListener(name, cb) { handlers[name] = cb; } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'webapp/viewport.js'), 'utf8'), context);
  let prevented = 0;
  handlers.touchmove({ touches: [1], preventDefault() { prevented++; } });
  assert.equal(prevented, 0);
  handlers.touchmove({ touches: [1, 2], preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  handlers.dblclick({ preventDefault() { prevented++; } });
  assert.equal(prevented, 2);
  const img = new Image(); img.dataset = {}; img.classList = { contains: () => true };
  handlers.error({ target: img });
  assert.equal(img.src, '/img/avatar-fallback.svg');
  img.src = 'second-failure'; handlers.error({ target: img });
  assert.equal(img.src, 'second-failure');
});
