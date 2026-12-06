const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');
const strategy = require('../lib/sw-strategy.js');

const root = path.join(__dirname, '..');
const FIX = 'Serve the network response while online, and use the cache only when the network fails. Cache-first kept the previous index.html until CACHE_NAME was bumped (expense-tracker-v3 through v11).';

function shellRequest() {
  return new Request('http://127.0.0.1/index.html');
}

test('online shell fetch returns the network body when the cache is stale', async () => {
  const puts = [];
  const res = await strategy.resolveShellRequest(shellRequest(), {
    fetchImpl: async () => new Response('NEW', { status: 200 }),
    openCache: async () => ({
      put: async (_req, response) => {
        puts.push(await response.text());
      },
    }),
    match: async () => new Response('OLD', { status: 200 }),
    isShell: true,
    fallbackUrl: './index.html',
  });
  assert.equal(await res.text(), 'NEW', FIX);
  assert.deepEqual(puts, ['NEW'], 'Store the network shell so the next offline open still has it. ' + FIX);
});

test('offline shell fetch falls back to the cache', async () => {
  const res = await strategy.resolveShellRequest(shellRequest(), {
    fetchImpl: async () => {
      throw new TypeError('offline');
    },
    openCache: async () => {
      throw new Error('cache should not be opened when the network fails');
    },
    match: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (String(url).includes('index.html')) return new Response('CACHED', { status: 200 });
      return undefined;
    },
    isShell: true,
    fallbackUrl: './index.html',
  });
  assert.equal(await res.text(), 'CACHED', 'When the network fails, serve the cached shell. ' + FIX);
});

test('a cache write failure still returns the network shell', async () => {
  const res = await strategy.resolveShellRequest(shellRequest(), {
    fetchImpl: async () => new Response('NEW', { status: 200 }),
    openCache: async () => ({
      put: async () => {
        throw new Error('quota');
      },
    }),
    match: async () => new Response('OLD', { status: 200 }),
    isShell: true,
    fallbackUrl: './index.html',
  });
  assert.equal(await res.text(), 'NEW', 'A cache write must not hide a good network response. ' + FIX);
});

test('offline with no entry for this URL falls back to the cached app shell', async () => {
  const res = await strategy.resolveShellRequest(new Request('http://127.0.0.1/favicon.ico'), {
    fetchImpl: async () => {
      throw new TypeError('offline');
    },
    openCache: async () => {
      throw new Error('cache should not be opened when the network fails');
    },
    match: async (req) => (typeof req === 'string' ? new Response('SHELL', { status: 200 }) : undefined),
    isShell: false,
    fallbackUrl: './index.html',
  });
  assert.equal(await res.text(), 'SHELL', 'When this URL is not cached, fall back to ./index.html. ' + FIX);
});

test('a failed response does not replace the cached shell', async () => {
  let puts = 0;
  const res = await strategy.resolveShellRequest(shellRequest(), {
    fetchImpl: async () => new Response('nope', { status: 500 }),
    openCache: async () => ({
      put: async () => {
        puts += 1;
      },
    }),
    match: async () => new Response('OLD', { status: 200 }),
    isShell: true,
    fallbackUrl: './index.html',
  });
  assert.equal(res.status, 500);
  assert.equal(puts, 0, 'Do not cache an error over the last good shell. ' + FIX);
});

test('cross-origin and non-GET requests are not intercepted', () => {
  assert.equal(
    strategy.shouldHandleFetch(new Request('https://cdn.jsdelivr.net/npm/tesseract.js'), 'http://127.0.0.1'),
    false,
    'Leave cross-origin requests to the browser. ' + FIX
  );
  assert.equal(
    strategy.shouldHandleFetch(new Request('http://127.0.0.1/index.html', { method: 'POST' }), 'http://127.0.0.1'),
    false,
    'Do not cache non-GET requests. Expense writes are localStorage and IndexedDB. ' + FIX
  );
});

test('shell matching follows the file name, not a cache version', () => {
  const shell = ['./index.html', './manifest.webmanifest', './sw.js', './lib/sw-strategy.js'];
  assert.equal(strategy.isShellRequest('http://127.0.0.1/index.html', shell), true);
  assert.equal(strategy.isShellRequest('http://127.0.0.1/lib/sw-strategy.js', shell), true);
  assert.equal(strategy.isShellRequest('http://127.0.0.1/favicon.ico', shell), false);
});

test('sw.js delegates to the network-first strategy', () => {
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.match(sw, /importScripts\('\.\/lib\/sw-strategy\.js'\)/, FIX);
  assert.match(sw, /resolveShellRequest\(event\.request/, FIX);
  assert.match(sw, /shouldHandleFetch\(event\.request,\s*self\.location\.origin\)/, FIX);
  assert.doesNotMatch(
    sw,
    /caches\.match\(event\.request\)/,
    'Do not answer with caches.match(event.request) before the network. ' + FIX
  );
  assert.doesNotMatch(
    sw,
    /expense-tracker-v\d+/,
    'Do not version the shell cache. A CACHE_NAME bump is not what publishes a new index.html. ' + FIX
  );
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function startServer(dir) {
  const rootDir = path.resolve(dir);
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.resolve(rootDir, rel);
    if (!file.startsWith(rootDir + path.sep) && file !== rootDir) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      const ext = path.extname(file);
      const type = ext === '.js' ? 'text/javascript' : ext === '.html' ? 'text/html' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function openCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let next = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const waiter = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else waiter.resolve(msg.result);
      }
    });
    ws.addEventListener('error', () => reject(new Error('CDP websocket failed for ' + wsUrl)));
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = ++next;
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
    });
  });
}

async function evalPage(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    const text = result.exceptionDetails.text || '';
    const desc = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
    throw new Error(desc || text || 'page eval failed');
  }
  return result.result.value;
}

async function launchChrome(userDataDir, debugPort) {
  const chrome = spawn('/usr/local/bin/google-chrome', [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--no-first-run',
    '--disable-background-networking',
    '--user-data-dir=' + userDataDir,
    '--remote-debugging-port=' + debugPort,
    'about:blank',
  ], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  chrome.stdout.on('data', (chunk) => {
    logs += chunk;
  });
  chrome.stderr.on('data', (chunk) => {
    logs += chunk;
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + debugPort + '/json/version');
      if (res.ok) return { chrome, logs: () => logs };
    } catch {
      // Chrome is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    process.kill(-chrome.pid, 'SIGKILL');
  } catch {
    chrome.kill('SIGKILL');
  }
  throw new Error('Chrome did not open a debug port\n' + logs.slice(-2000));
}

function prepareApp(dir, swFile) {
  fs.cpSync(path.join(root, 'index.html'), path.join(dir, 'index.html'));
  fs.cpSync(path.join(root, 'manifest.webmanifest'), path.join(dir, 'manifest.webmanifest'));
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.cpSync(path.join(root, 'lib/sw-strategy.js'), path.join(dir, 'lib/sw-strategy.js'));
  fs.cpSync(swFile, path.join(dir, 'sw.js'));
  const htmlPath = path.join(dir, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8').replace('<title>Expense Tracker</title>', '<title>BUILD_A</title>');
  fs.writeFileSync(htmlPath, html);
}

async function probeShell(swFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-sw-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-chrome-'));
  const debugPort = await freePort();
  let server;
  let chrome;
  try {
    prepareApp(dir, swFile);
    server = await startServer(dir);
    const launched = await launchChrome(profile, debugPort);
    chrome = launched.chrome;
    const list = await fetch('http://127.0.0.1:' + debugPort + '/json/list').then((res) => res.json());
    const page = list.find((target) => target.type === 'page');
    if (!page) throw new Error('Chrome opened no page\n' + launched.logs().slice(-2000));
    const cdp = await openCdp(page.webSocketDebuggerUrl);
    try {
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
      await cdp.send('Page.navigate', { url });
      let controlled = false;
      let lastSnap = '';
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        try {
          lastSnap = await evalPage(cdp, `(async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            return JSON.stringify({
              href: location.href,
              controller: Boolean(navigator.serviceWorker.controller),
              active: reg && reg.active ? reg.active.state : null,
            });
          })()`);
        } catch (err) {
          lastSnap = String(err);
          continue;
        }
        const snap = JSON.parse(lastSnap);
        if (snap.href && snap.href.includes('index.html') && snap.controller) {
          controlled = true;
          break;
        }
      }
      if (!controlled) {
        throw new Error('service worker never controlled the page (' + lastSnap + ')\n' + launched.logs().slice(-2000));
      }
      const htmlPath = path.join(dir, 'index.html');
      fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace('<title>BUILD_A</title>', '<title>BUILD_B</title>'));
      return await evalPage(cdp, `fetch('index.html', { cache: 'no-store' }).then((res) => res.text()).then((text) => {
        if (text.includes('<title>BUILD_B</title>')) return 'fresh';
        if (text.includes('<title>BUILD_A</title>')) return 'stale';
        return 'missing-title';
      })`);
    } finally {
      cdp.close();
    }
  } finally {
    if (chrome) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {
        chrome.kill('SIGKILL');
      }
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome can still be releasing the profile directory.
    }
  }
}

test('a controlled page sees a changed index.html without a cache-name bump', { timeout: 90000 }, async (t) => {
  if (!fs.existsSync('/usr/local/bin/google-chrome')) {
    t.skip('google-chrome is not installed; the strategy tests above still cover this');
    return;
  }
  await t.test('network-first worker', async () => {
    const seen = await probeShell(path.join(root, 'sw.js'));
    assert.equal(seen, 'fresh', FIX);
  });
  await t.test('historical cache-first worker', async () => {
    const seen = await probeShell(path.join(root, 'test/fixtures/cache-first-sw.txt'));
    assert.equal(
      seen,
      'stale',
      'The v11 cache-first worker must still serve BUILD_A after index.html changes, or this harness no longer detects that bug. ' + FIX
    );
  });
});
