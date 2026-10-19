'use strict';
// Bounded child process, not a security sandbox. Python owns all HTTP requests.
// Only a freshly fetched allowlisted Tencent TDC script is accepted by its caller.
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const deny = () => { throw new Error('network_disabled'); };
for (const name of ['node:http', 'node:https']) {
  const mod = require(name); mod.request = deny; mod.get = deny;
}
for (const name of ['node:net', 'node:tls']) {
  const mod = require(name); mod.connect = deny; mod.createConnection = deny;
}
require('node:net').Socket.prototype.connect = deny;
const dns = require('node:dns');
for (const key of Object.keys(dns)) if (/^(resolve|reverse|lookup)/.test(key) && typeof dns[key] === 'function') dns[key] = deny;
globalThis.fetch = deny;

function featureBits(w) {
  // Capability checks, not spoofed Chrome feature claims. Unsupported probes are false.
  const el = () => w.document.createElement('div');
  const history = () => Boolean(w.history && w.history.pushState);
  const checks = [
    () => 'matches' in el(), () => 'msMatchesSelector' in el(), () => 'webkitMatchesSelector' in el(),
    () => !!w.matchMedia?.('(min-width: 400px)').matches, () => !!w.CSS?.supports?.('display', 'block'),
    () => !!w.document.createRange, () => !!w.CustomEvent, () => 'scrollIntoView' in el(),
    () => 'getUserMedia' in w.navigator, () => !!w.IntersectionObserver, () => 'ontouchstart' in el(),
    () => 'performance' in w, () => !!w.performance?.timing, () => 'MediaSource' in w,
    () => 'onpageshow' in w, () => 'onhashchange' in w, () => !!(w.requestFileSystem || w.webkitRequestFileSystem),
    () => !!w.screen.orientation, () => false, () => false, () => 'FileReader' in w, () => !!w.atob,
    () => !!w.JSON?.parse, () => 'postMessage' in w, () => false, () => 'vibrate' in w.navigator,
    () => 'Promise' in w, () => 'setImmediate' in w, () => 'isInfinite' in w.Number,
    () => 'indexedDB' in w, () => 'Proxy' in w, () => 'serviceWorker' in w.navigator,
    () => 'postMessage' in w, () => 'Crypto' in w, () => 'openDatabase' in w,
    () => 'Notification' in w, () => 'currentScript' in w.document,
    () => ['webkitHidden', 'mozHidden', 'msHidden', 'oHidden', 'hidden'].some(k => w.document[k] !== undefined),
    () => !!w.localStorage?.setItem, () => !!w.sessionStorage?.setItem, () => 'console' in w,
    () => 'requestAnimationFrame' in w, () => 'geolocation' in w.navigator,
    () => 'webkitSpeechRecognition' in w, history, () => 'TextEncoder' in w, history, history,
    () => new w.URL('/', 'https://sv.aq.qq.com/').href === 'https://sv.aq.qq.com/',
    () => { try { 'a'.localeCompare('b', 'i'); } catch (e) { return e.name === 'RangeError'; } return false; },
  ];
  const groups = [];
  checks.forEach((check, index) => {
    let yes = false; try { yes = !!check(); } catch { /* truthful unavailable feature */ }
    if (yes) { const bit = index + 1; groups[Math.floor(bit / 6)] = (groups[Math.floor(bit / 6)] || 0) | (1 << (bit % 6)); }
  });
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from({ length: groups.length }, (_, i) => alphabet[groups[i] || 0]).join('');
}

async function run(input) {
  if (!input || typeof input.source !== 'string' || input.source.length > 1_000_000) throw new Error('invalid_input');
  const url = new URL(input.iframeUrl);
  if (url.protocol !== 'https:' || !['turing.captcha.qcloud.com', 'turing.captcha.gtimg.com'].includes(url.hostname)) throw new Error('invalid_origin');
  const silent = new VirtualConsole();
  const dom = new JSDOM('<!doctype html><html><body><div id="captcha"></div></body></html>', {
    url: url.href, referrer: 'https://h5.37.com/sdkpage/verify.html',
    runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: silent,
    storageQuota: 200000,
  });
  const w = dom.window;
  try {
    for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker']) Object.defineProperty(w, key, { value: undefined, configurable: true });
    Object.defineProperty(w.navigator, 'userAgent', { value: String(input.userAgent || ''), configurable: true });
    Object.defineProperty(w.navigator, 'languages', { value: ['zh-CN', 'zh'], configurable: true });
    const screen = /^(\d{2,4})\*(\d{2,4})$/.exec(input.screen || '');
    const width = screen ? Number(screen[1]) : 1920, height = screen ? Number(screen[2]) : 1080;
    for (const [key, value] of Object.entries({ width, height, availWidth: width, availHeight: height, colorDepth: 24, pixelDepth: 24 })) Object.defineProperty(w.screen, key, { value, configurable: true });
    const context = dom.getInternalVMContext();
    new vm.Script(input.source, { filename: 'fresh-tdc.js' }).runInContext(context, { timeout: 1500 });
    await new Promise(resolve => setTimeout(resolve, 300));
    new vm.Script('if (!window.TDC || typeof TDC.getData !== "function" || typeof TDC.getInfo !== "function") throw Error("tdc_api_unavailable")').runInContext(context, { timeout: 1000 });
    const start = Array.isArray(input.initial) ? input.initial : [0, 0];
    const end = Array.isArray(input.target) ? input.target : start;
    w.document.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, clientX: start[0], clientY: start[1], buttons: 1 }));
    for (let i = 1; i <= 20; i++) {
      const p = i / 20;
      w.document.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: start[0] + (end[0] - start[0]) * p, clientY: start[1], buttons: 1 }));
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    w.document.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, clientX: end[0], clientY: end[1] }));
    const ft = JSON.stringify(featureBits(w));
    const result = new vm.Script(`(() => {
      TDC.setData?.({ft: ${ft}});
      const collect = decodeURIComponent(TDC.getData(true) || '');
      const info = TDC.getInfo() || {};
      return JSON.stringify({ok: !!collect && !!info.info, collect, eks: info.info || '', tkid: String(info.tokenid || '').split(':')[0], tlg: collect.length});
    })()`).runInContext(context, { timeout: 1500 });
    return JSON.parse(result);
  } finally { w.close(); }
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    process.stdout.write('{"ready":true}');
    process.exit(0);
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; if (input.length > 1_100_000) process.exit(2); });
  process.stdin.on('end', () => {
    const timer = setTimeout(() => process.exit(2), 6500);
    let parsed; try { parsed = JSON.parse(input); } catch { clearTimeout(timer); process.stdout.write('{"ok":false}'); process.exitCode = 1; return; }
    run(parsed).then(result => {
      clearTimeout(timer); process.stdout.write(JSON.stringify(result));
    }).catch(() => { clearTimeout(timer); process.stdout.write('{"ok":false}'); process.exitCode = 1; });
  });
}
module.exports = { run, featureBits };
