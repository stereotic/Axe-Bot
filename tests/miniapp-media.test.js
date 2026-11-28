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
  const context = { HTMLImageElement: Image, document: {
    addEventListener(name, cb) { handlers[name] = cb; },
    createElement() { return { setAttribute() {} }; }
  } };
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
  const icon = new Image(); icon.dataset = {};
  icon.classList = { contains: name => name === 'premium-emoji' };
  icon.closest = () => ({});
  icon.replaceWith = replacement => { icon.replacement = replacement; };
  handlers.error({ target: icon });
  assert.equal(icon.replacement.textContent, '⚙');
});

test('Mini App serves all three local premium images without Telegram access', async t => {
  const http = require('node:http');
  const context = {
    module: { exports: {} }, console, Buffer, URL, URLSearchParams,
    __dirname: path.join(__dirname, '..'), process: { env: {} },
    require(name) {
      if (name === 'dotenv') return { config() {} };
      if (name === './database' || name === './battlepass') return {};
      return require(name.startsWith('./') ? path.join(__dirname, '..', name) : name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'battlepass_server.js'), 'utf8') + '\nmodule.exports.httpServer=server;', context);
  const server = context.module.exports.httpServer;
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  for (const name of ['default_avatar', 'search', 'settings']) {
    const result = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${server.address().port}/img/premium-${name}.webp`, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.equal(result.status, 200);
    assert.equal(result.type, 'image/webp');
    assert.equal(result.body.subarray(0, 4).toString(), 'RIFF');
  }
});
