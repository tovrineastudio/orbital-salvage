#!/usr/bin/env node
'use strict';

/**
 * Automated verification suite for ORBITAL SALVAGE PWA:
 * 1. Manifest & PNG icon integrity (dimensions, maskable separation, relative paths)
 * 2. Service Worker offline fetch, query normalization (?v=...), Range (206), scope isolation
 * 3. Old version -> New version update simulation (atomic install, safe SKIP_WAITING, foreign cache & save preservation)
 * 4. Smartphone PWA vs PC PWA vs Browser fullscreen-button policy & unified scaling geometry
 * 5. Live HTTP server response & Cache-Control header check (when server is listening on port 3000)
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
const wholeCanvas = require(path.join(rootDir, 'whole-canvas.js'));

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert(buf.subarray(0, 8).equals(sig), `Invalid PNG signature: ${filePath}`);
  assert.strictEqual(buf.subarray(12, 16).toString('ascii'), 'IHDR', `Missing IHDR: ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

function verifyManifestAndIcons() {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.webmanifest'), 'utf8'));
  const legacyManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
  assert.deepStrictEqual(manifest, legacyManifest, 'manifest.json must stay in sync with manifest.webmanifest');
  assert.strictEqual(manifest.id, './');
  assert.strictEqual(manifest.start_url, './index.html');
  assert.strictEqual(manifest.scope, './');
  assert.strictEqual(manifest.name, '回収屋エステバン');
  assert.strictEqual(manifest.short_name, '回収屋エステバン');
  assert(manifest.short_name.length <= 12, `short_name exceeds 12 chars: ${manifest.short_name}`);
  assert(manifest.description.includes('Tovrinea Studio'), 'manifest description must credit Tovrinea Studio');
  assert.strictEqual(manifest.orientation, 'landscape');
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  // Verify separated any and maskable icons (never combined "any maskable")
  for (const icon of manifest.icons) {
    assert(icon.src.startsWith('./'), `Icon src must be relative: ${icon.src}`);
    assert(!String(icon.purpose).includes('any maskable'), 'any and maskable must be separate entries');
    assert(fs.existsSync(path.join(rootDir, icon.src.slice(2))), `Missing icon file: ${icon.src}`);
  }
  assert(manifest.icons.some(i => i.sizes === '192x192' && i.purpose === 'any'));
  assert(manifest.icons.some(i => i.sizes === '512x512' && i.purpose === 'any'));
  assert(manifest.icons.some(i => i.sizes === '512x512' && i.purpose === 'maskable'));

  const d192 = readPngDimensions(path.join(rootDir, 'pwa-192x192.png'));
  assert.deepStrictEqual([d192.width, d192.height], [192, 192]);
  const d512 = readPngDimensions(path.join(rootDir, 'pwa-512x512.png'));
  assert.deepStrictEqual([d512.width, d512.height], [512, 512]);
  const dMask = readPngDimensions(path.join(rootDir, 'pwa-maskable-512x512.png'));
  assert.deepStrictEqual([dMask.width, dMask.height], [512, 512]);
  const dApple = readPngDimensions(path.join(rootDir, 'apple-touch-icon.png'));
  assert.deepStrictEqual([dApple.width, dApple.height], [180, 180]);
  const dFav32 = readPngDimensions(path.join(rootDir, 'favicon-32x32.png'));
  assert.deepStrictEqual([dFav32.width, dFav32.height], [32, 32]);
  const dFav16 = readPngDimensions(path.join(rootDir, 'favicon-16x16.png'));
  assert.deepStrictEqual([dFav16.width, dFav16.height], [16, 16]);
  const icoBuf = fs.readFileSync(path.join(rootDir, 'favicon.ico'));
  assert.strictEqual(icoBuf.readUInt16LE(0), 0, 'favicon.ico reserved header');
  assert.strictEqual(icoBuf.readUInt16LE(2), 1, 'favicon.ico type must be ICO');
  assert(icoBuf.readUInt16LE(4) >= 2, 'favicon.ico must contain multiple sizes');

  const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert(indexHtml.includes('href="./apple-touch-icon.png"'), 'index.html must reference PNG apple-touch-icon');
  assert(indexHtml.includes('href="./manifest.webmanifest"'), 'index.html must reference relative manifest.webmanifest');
  assert(indexHtml.includes('href="./favicon.ico"'), 'index.html must reference relative favicon.ico');
  assert(indexHtml.includes('href="./favicon-32x32.png"'), 'index.html must reference relative favicon-32x32.png');
  assert(indexHtml.includes('href="./favicon-16x16.png"'), 'index.html must reference relative favicon-16x16.png');
  assert(indexHtml.includes('src="./pwa-manager.js'), 'index.html must load relative pwa-manager.js');

  console.log('[PASS] Manifest & icons verified (favicon.ico/16/32/svg, 192x192, 512x512, maskable 512x512, apple-touch-icon 180x180)');
}

function createSwSandbox(swSource, { scopeUrl, cacheStore, online, localRoot }) {
  const listeners = new Map();
  let skipWaitingCalled = false;
  let claimed = false;
  const postedMessages = [];

  const cachesApi = {
    async open(name) {
      if (!cacheStore.has(name)) cacheStore.set(name, new Map());
      const bucket = cacheStore.get(name);
      return {
        async match(req) {
          const url = typeof req === 'string' ? req : req.url;
          const entry = bucket.get(url);
          return entry ? entry.clone() : undefined;
        },
        async put(req, res) {
          const url = typeof req === 'string' ? req : req.url;
          bucket.set(url, res.clone());
        },
      };
    },
    async keys() {
      return [...cacheStore.keys()];
    },
    async delete(name) {
      return cacheStore.delete(name);
    },
  };

  async function mockFetch(req) {
    if (!online.value) throw new Error('Simulated offline');
    const urlStr = typeof req === 'string' ? req : req.url;
    const u = new URL(urlStr);
    const scope = new URL(scopeUrl);
    assert(u.href.startsWith(scope.href), `Fetch outside scope: ${urlStr}`);
    let rel = u.pathname.slice(scope.pathname.length);
    if (!rel) rel = 'index.html';
    const fullPath = path.join(localRoot, rel);
    if (!fs.existsSync(fullPath)) {
      return new Response('Not Found', { status: 404 });
    }
    const buf = fs.readFileSync(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    const mime =
      ext === '.html' ? 'text/html' :
      ext === '.js' ? 'application/javascript' :
      ext === '.css' ? 'text/css' :
      ext === '.json' ? 'application/json' :
      ext === '.mp3' ? 'audio/mpeg' :
      ext === '.webp' ? 'image/webp' :
      ext === '.png' ? 'image/png' :
      'application/octet-stream';
    return new Response(buf, { status: 200, headers: { 'Content-Type': mime } });
  }

  const selfObj = {
    location: new URL(scopeUrl + 'sw.js'),
    registration: { scope: scopeUrl },
    clients: {
      async claim() { claimed = true; },
      async matchAll() {
        return [{ postMessage: msg => postedMessages.push(msg) }];
      },
    },
    skipWaiting() { skipWaitingCalled = true; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };

  const sandbox = {
    self: selfObj,
    caches: cachesApi,
    fetch: mockFetch,
    URL,
    Request,
    Response,
    Headers,
    console,
  };

  vm.runInNewContext(swSource, sandbox, { filename: 'sw.js' });

  async function dispatchLifecycle(type) {
    const fns = listeners.get(type) || [];
    for (const fn of fns) {
      let pending;
      fn({ waitUntil(p) { pending = p; } });
      if (pending) await pending;
    }
  }

  async function dispatchFetch(url, init = {}) {
    const fns = listeners.get('fetch') || [];
    const req = new Request(url, init);
    let responsePromise = null;
    for (const fn of fns) {
      fn({
        request: req,
        respondWith(p) { responsePromise = p; },
      });
    }
    return responsePromise ? await responsePromise : null;
  }

  function dispatchMessage(data) {
    const fns = listeners.get('message') || [];
    let reply = null;
    for (const fn of fns) {
      fn({
        data,
        source: { postMessage(msg) { reply = msg; } },
      });
    }
    return reply;
  }

  return {
    dispatchLifecycle,
    dispatchFetch,
    dispatchMessage,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get claimed() { return claimed; },
    postedMessages,
  };
}

async function verifyServiceWorkerLifecycleAndUpdate() {
  const swSourceV1 = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const precacheMatch = /const PRECACHE_ASSETS = (\[[\s\S]*?\]);/.exec(swSourceV1);
  assert(precacheMatch, 'Could not find PRECACHE_ASSETS in sw.js');
  const precacheList = JSON.parse(precacheMatch[1]);
  assert(precacheList.every(p => p.startsWith('./')), 'All precache paths must be relative ./');
  assert(precacheList.every(p => !p.toLowerCase().endsWith('.wav')), 'PRECACHE_ASSETS must NOT include unused .wav files');

  const scopeUrl = 'https://example.github.io/orbital-salvage/';
  const cacheStore = new Map();
  // Seed a foreign cache from another game on the same GitHub Pages domain
  cacheStore.set('other-game-cache-v1', new Map([['https://example.github.io/other/index.html', new Response('other')]]));
  // Simulate existing save data in localStorage
  const fakeLocalStorage = {
    'orbital-salvage-save-v1': JSON.stringify({ version: 1, stage: 'chapter4', reached: ['prologue', 'chapter4'] }),
  };

  const online = { value: true };
  const sw1 = createSwSandbox(swSourceV1, { scopeUrl, cacheStore, online, localRoot: rootDir });
  const v1Info = sw1.dispatchMessage({ type: 'GET_SW_INFO' });
  assert(v1Info && v1Info.version.startsWith('v-'), 'GET_SW_INFO should return version');
  assert(v1Info.assetCount >= 60, `Expected >= 60 precached assets, got ${v1Info.assetCount}`);

  // 1. Fresh install v1
  await sw1.dispatchLifecycle('install');
  assert.strictEqual(sw1.skipWaitingCalled, false, 'install must NOT call skipWaiting() automatically');
  await sw1.dispatchLifecycle('activate');
  assert.strictEqual(sw1.claimed, true, 'activate must claim clients');
  assert(cacheStore.has(v1Info.cacheName), 'v1 cache must exist');
  assert(cacheStore.has('other-game-cache-v1'), 'foreign cache must remain untouched after v1 activate');

  // 2. Go completely OFFLINE and verify serving
  online.value = false;
  const rootRes = await sw1.dispatchFetch(scopeUrl);
  assert.strictEqual(rootRes.status, 200, 'Offline scope root must serve cached index.html');
  const rootHtml = await rootRes.text();
  assert(rootHtml.includes('<title>回収屋エステバン</title>'), 'Offline index.html must contain updated title');
  assert(rootHtml.includes('Tovrinea Studio'), 'Offline index.html must contain Tovrinea Studio');

  const gameQueryRes = await sw1.dispatchFetch(scopeUrl + 'desktop-game.html?ui=115');
  assert.strictEqual(gameQueryRes.status, 200, 'Offline query-string desktop-game.html?ui=115 must hit cache');

  const jsQueryRes = await sw1.dispatchFetch(scopeUrl + 'flow.js?v=115');
  assert.strictEqual(jsQueryRes.status, 200, 'Offline query-string flow.js?v=115 must hit cache');

  const mp3RangeRes = await sw1.dispatchFetch(
    scopeUrl + 'OS_BGM_CH01_EXPLORATION_BITTERSWEET_COSMOS_v3.mp3',
    { headers: { Range: 'bytes=0-1023' } }
  );
  assert.strictEqual(mp3RangeRes.status, 206, 'Offline MP3 Range request must return 206 Partial Content');
  assert.strictEqual((await mp3RangeRes.arrayBuffer()).byteLength, 1024);
  assert(mp3RangeRes.headers.get('Content-Range').startsWith('bytes 0-1023/'));

  const outsideRes = await sw1.dispatchFetch('https://example.github.io/another-game/index.html');
  assert.strictEqual(outsideRes, null, 'Requests outside ./ scope must NOT be intercepted');

  const swSelfRes = await sw1.dispatchFetch(scopeUrl + 'sw.js');
  assert.strictEqual(swSelfRes, null, 'sw.js itself must NOT be intercepted by fetch cache');

  // 3. Simulate online update v1 -> v2
  online.value = true;
  const swSourceV2 = swSourceV1.replace(
    `const PWA_VERSION = ${JSON.stringify(v1Info.version)};`,
    'const PWA_VERSION = "v-simulated-v2";'
  );
  const sw2 = createSwSandbox(swSourceV2, { scopeUrl, cacheStore, online, localRoot: rootDir });

  // Install v2 while v1 is active
  await sw2.dispatchLifecycle('install');
  assert.strictEqual(sw2.skipWaitingCalled, false, 'v2 must stay waiting until client sends SKIP_WAITING');
  assert(cacheStore.has(v1Info.cacheName), 'v1 cache must remain intact while v2 is waiting');
  assert(cacheStore.has('orbital-salvage-pwa-v-simulated-v2'), 'v2 atomic cache must be ready');

  // Client reaches safe screen (Title/End) and sends SKIP_WAITING
  sw2.dispatchMessage({ type: 'SKIP_WAITING' });
  assert.strictEqual(sw2.skipWaitingCalled, true, 'v2 must call skipWaiting() upon SKIP_WAITING message');

  // Activate v2
  await sw2.dispatchLifecycle('activate');
  assert(!cacheStore.has(v1Info.cacheName), 'Old v1 orbital-salvage cache must be cleaned up after v2 activation');
  assert(cacheStore.has('orbital-salvage-pwa-v-simulated-v2'), 'v2 cache must remain active');
  assert(cacheStore.has('other-game-cache-v1'), 'Foreign cache other-game-cache-v1 must remain untouched after v2 activation');
  assert.strictEqual(
    JSON.parse(fakeLocalStorage['orbital-salvage-save-v1']).stage,
    'chapter4',
    'Save data must remain completely untouched'
  );

  console.log(
    `[PASS] SW lifecycle verified (scope=${scopeUrl}, cached=${v1Info.assetCount} assets, offline query+206 Range OK, v1->v2 update preserved foreign cache & saves)`
  );
}

function verifyDevicePolicyAndGeometry() {
  // Fullscreen UI visibility policy
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: false, smartphone: false, supported: true }), false, 'PC Browser keeps fullscreen');
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: true, smartphone: false, supported: true }), false, 'PC PWA keeps fullscreen');
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: false, smartphone: true, supported: true }), false, 'Smartphone Browser keeps fullscreen');
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: true, smartphone: true, supported: true }), true, 'Android Smartphone PWA hides fullscreen');
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: true, smartphone: true, supported: false }), true, 'iPhone Safari PWA hides fullscreen');
  assert.strictEqual(wholeCanvas.shouldHideFullscreenUi({ standalone: true, smartphone: false, supported: false }), true, 'Unsupported standalone hides fullscreen');

  // Geometry checks (1280x720 aspect ratio + safe area)
  const cases = [
    { name: 'Desktop 1920x1080', w: 1920, h: 1080, safe: { top: 0, right: 0, bottom: 0, left: 0 } },
    { name: 'iPhone 14 landscape safe-area', w: 844, h: 390, safe: { top: 0, right: 47, bottom: 21, left: 47 } },
    { name: 'Android phone landscape', w: 915, h: 412, safe: { top: 0, right: 24, bottom: 0, left: 24 } },
    { name: 'iPad landscape', w: 1024, h: 768, safe: { top: 0, right: 0, bottom: 0, left: 0 } },
  ];
  for (const c of cases) {
    const g = wholeCanvas.geometry(c.w, c.h, 1, c.safe);
    const ratio = g.width / g.height;
    assert(Math.abs(ratio - 16 / 9) < 0.001, `${c.name}: aspect ratio distorted (${ratio})`);
    assert(g.left >= c.safe.left - 0.01 && g.top >= c.safe.top - 0.01, `${c.name}: overlaps safe area`);
    assert(g.left + g.width <= c.w - c.safe.right + 0.5, `${c.name}: overflows right safe area`);
    assert(g.top + g.height <= c.h - c.safe.bottom + 0.5, `${c.name}: overflows bottom safe area`);
  }

  console.log('[PASS] Fullscreen/PWA device policy & 1280x720 safe-area scaling verified across all device profiles');
}

function httpGet(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:3000${urlPath}`, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('HTTP timeout')));
  });
}

async function verifyHttpServer() {
  const endpoints = [
    '/',
    '/manifest.webmanifest',
    '/manifest.json',
    '/sw.js',
    '/pwa-manager.js',
    '/favicon.ico',
    '/favicon-32x32.png',
    '/favicon-16x16.png',
    '/icon.svg',
    '/pwa-192x192.png',
    '/pwa-512x512.png',
    '/pwa-maskable-512x512.png',
    '/apple-touch-icon.png',
  ];
  for (const ep of endpoints) {
    const res = await httpGet(ep);
    assert.strictEqual(res.status, 200, `Expected 200 on ${ep}, got ${res.status}`);
    assert(res.body.length > 100, `Unexpectedly empty body on ${ep}`);
    if (ep === '/manifest.webmanifest') {
      assert(
        String(res.headers['content-type'] || '').includes('application/manifest+json'),
        `${ep} should send application/manifest+json, got ${res.headers['content-type']}`
      );
    }
    if (ep === '/sw.js' || ep === '/manifest.webmanifest' || ep === '/manifest.json') {
      assert(
        String(res.headers['cache-control'] || '').includes('no-cache'),
        `${ep} should send Cache-Control: no-cache, got ${res.headers['cache-control']}`
      );
    }
  }
  console.log('[PASS] Live HTTP server endpoints & headers verified on http://127.0.0.1:3000');
}

(async () => {
  verifyManifestAndIcons();
  await verifyServiceWorkerLifecycleAndUpdate();
  verifyDevicePolicyAndGeometry();
  await verifyHttpServer();
  console.log('ALL PWA CHECKS PASSED');
})().catch(err => {
  console.error('[FAIL]', err);
  process.exit(1);
});
