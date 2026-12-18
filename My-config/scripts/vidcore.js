/**
 * VidCore Advanced Resolver v1.1-VC  (provider: vidcore.io)
 * =========================================================
 * vidbolt ke Kotlin contract par FULL standalone engine:
 *   Kotlin -> JS : __SiteResolver.tick(targetServer)   (har ~600ms)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, selected)
 *                  AndroidBridge.onMedia(url, type, label [, headersJson])
 *                  AndroidBridge.onStreamHosts(csv)     (v1.1, optional)
 *   Debug        : __VidcoreEngine.debug()
 *
 * ---------------------------------------------------------------
 * v1.1-VC me kya badla (user feedback: "sirf 1 default server; kabhi
 * kabhi kuch nahi milta; play par awaaz aati hai video nahi"):
 *  1. IMMEDIATE REPORTING: pehle engine verify-fetch karta tha — wahi fetch
 *     Kotlin ke shouldInterceptRequest me "Default" naam se pakda jata tha
 *     (onServer rename se pehle latch fire ho jata tha). Ab koi fetch nahi —
 *     capture hote hi onServer + onMedia turant (handshake-signed URL = site
 *     khud verify karti hai). Intercept race + latch race khatam.
 *  2. CUSTOM HEADERS (4th arg): goldenkite/warmsquare CDN full episode page
 *     URL referer maangta hai ("https://vidcore.io/tv/<id>/<s>/<e>") — root
 *     referer par variants 403 dete hain. Engine ab onMedia ke 4th param me
 *     headers JSON bhejta hai (Kotlin overload optional; purane engines
 *     3-arg par chalte rahenge).
 *  3. LATE-INJECTION CATCH-UP: Kotlin engine ko onPageFinished ke baad
 *     inject karta hai — agar page ka handshake pehle hi ho chuka tha to
 *     JSON.parse hook miss ho jata tha ("kabhi kabhi nahi milta"). Ab engine
 *     detect karta hai (performance entries me gacvejtu calls + 0 captures)
 *     aur EK BAAR reload karke fresh handshake pakadta hai (reload ke baad
 *     poller injection handshake se pehle ho jata hai).
 *  4. onStreamHosts: engine apne stream CDNs declare karta hai — Kotlin
 *     intercept sirf in hosts ke m3u8 ko hi count karega (vidcore ke ad/
 *     pre-roll streams "Default" me ghus kar play nahi honge — wahi
 *     "awaaz aati hai video nahi" wala issue).
 *
 * ---------------------------------------------------------------
 * VIDCORE KA MECHANISM (live reverse-engineered, 17 Dec 2026):
 *  - Next.js page RSC props: { en (signed token, 180s), material [4x u32],
 *    id, season, episode, title, year, hideServer, ... }
 *  - Obfuscated client in-page ECDH+AES envelope handshake karta hai:
 *      POST /gacvejtu/t/<a>/<b>/vm-key-v2   (key exchange)
 *      POST /gacvejtu/t/<a>/<b>/E667VXFGSf8 (stream info 1)
 *      POST /gacvejtu/t/<a>/<b>/vbgEt-wzqEE (stream info 2/refresh)
 *    aur decrypted result JSON.parse se parse hota hai — HOOK POINT.
 *  - Decrypted stream-info: { url (master.m3u8?s=s1...), tracks [41 vtt],
 *    title, tmdbId, mp4, 4kAvailable, poster, backdrop }
 *  - Servers (site-side variance: kabhi 3, kabhi sirf main):
 *      moon.goldenkite.top/vd/   -> VidCore A   (1080p/720p/480p master)
 *      moon.goldenkite.top/vdb/  -> VidCore B
 *      sun*.warmsquare.top/...   -> VidCore Backup (VOD media playlist)
 *  - s= signature long-lived (30+ min tested); client beech-beech me
 *    re-sign karta hai (same base, naya s=) — duplicate nahi banta.
 *  - Subtitles (41 vtt) contract me channel nahi — report nahi karte.
 *
 * File me koi dollar character nahi — Kotlin raw-string template safe.
 */
(function () {
  'use strict';
  if (window.__VIDCORE_RESOLVER__) return;
  window.__VIDCORE_RESOLVER__ = true;

  var S = {
    ticks: 0,
    target: '',
    targetHit: false,
    selectedAnnounced: false,
    captures: {},            // base -> {url, latest, name, mp4, fourK, subs, ts}
    captureOrder: [],
    reportedBases: {},       // base -> true
    declaredHosts: {},       // stream-host suffixes Kotlin ko batayi gayi
    fetchSeen: 0,
    reloadArmed: false,
    reloadDone: false,
    cacheTried: false,
    nameCache: {}            // base -> name hint (localStorage, hints only)
  };
  var CAP_MAX = 12;
  var KNOWN_HOSTS = ['goldenkite.top', 'warmsquare.top'];   // live RE se
  var RELOAD_MARK = 'vidcore:reloaded:v1';
  var TARGET_WINDOW = 30;    // target ke stream-info ki window (ticks)

  function hostOf(u) {
    try { return String(u).split('/')[2] || ''; } catch (_) { return ''; }
  }
  function baseOf(u) {
    try { return String(u).split('?')[0]; } catch (_) { return String(u); }
  }
  function bridge() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.onMedia === 'function') return window.AndroidBridge;
      if (window.__ResolveBridge && typeof window.__ResolveBridge.onMedia === 'function') return window.__ResolveBridge;
    } catch (_) {}
    return null;
  }

  // ------------------------------------------------------------------
  // CAPTURE LAYER — JSON.parse hook (page ke player chunk se bhi pehle
  // install ho jata hai jab Kotlin poller pehla tickJs chalata hai).
  // ------------------------------------------------------------------
  var _parse = JSON.parse;
  JSON.parse = function (text) {
    var out = _parse.apply(this, arguments);
    try { inspect(out); } catch (_) {}
    return out;
  };
  function inspect(o) {
    if (!o || typeof o !== 'object') return;
    var u = null;
    if (typeof o.url === 'string' && /^https?:/.test(o.url)) u = o.url;
    if (!u) return;
    if (!/\.(m3u8|mp4)(\?|\b)/i.test(u)) return;                 // sirf streams
    var isStream = (o.tracks && o.tracks.length) || o.tmdbId ||
      typeof o.mp4 === 'boolean' ||
      typeof o[('4k' + 'Available')] === 'boolean';
    if (!isStream) return;
    if (/\.(vtt|srt|jpg|png|jpeg|webp)(\?|\b)/i.test(u)) return; // subs/thumbs
    captureStream(String(u), o);
  }
  function captureStream(url, info) {
    var base = baseOf(url);
    if (!base) return;
    var cur = S.captures[base];
    if (!cur) {
      if (S.captureOrder.length >= CAP_MAX) return;
      cur = {
        base: base,
        url: url,
        latest: url,
        mp4: info.mp4 === true || /\.mp4(\?|\b)/i.test(url),
        fourK: info[('4k' + 'Available')] === true,
        ts: Date.now(),
        name: '',
        subs: Array.isArray(info.tracks) ? info.tracks.length : 0
      };
      cur.name = nameFor(base);
      S.captures[base] = cur;
      S.captureOrder.push(base);
      declareHost(hostOf(base));
      reportCap(cur);                       // IMMEDIATE — koi verify fetch nahi
    } else {
      cur.latest = url;                     // re-sign -> same server
      cur.ts = Date.now();
    }
  }
  function nameFor(base) {
    var hint = S.nameCache[base];
    if (hint) return uniqueName(hint);
    var host = hostOf(base);
    var m = base.match(/\/vd([a-z])?(\/|\b)/);
    if (m && /goldenkite|vidcore/i.test(host)) {
      return uniqueName('VidCore ' + (m[1] || 'a').toUpperCase());
    }
    if (/warmsquare|warm|sun\d/i.test(host)) return uniqueName('VidCore Backup');
    if (/goldenkite/i.test(host)) return uniqueName('VidCore Alt');
    var h = (host.split('.')[0] || '').replace(/[^a-z0-9]/gi, '');
    if (!h) h = 'Server';
    return uniqueName('VidCore (' + h.charAt(0).toUpperCase() + h.slice(1).toLowerCase() + ')');
  }
  function uniqueName(nm) {
    if (!S.usedNames) S.usedNames = {};
    if (!S.usedNames[nm]) { S.usedNames[nm] = 1; return nm; }
    var n = S.usedNames[nm] + 1;
    S.usedNames[nm] = n;
    return nm + ' ' + n;
  }
  function serverId(base) {
    var m = base.match(/\/vd([a-z])?(\/|\b)/);
    if (m && /goldenkite/i.test(hostOf(base))) return 'vidcore-' + String(m[1] || 'a').toLowerCase();
    var h = hostOf(base).split('.').slice(-2).join('-').replace(/[^a-z0-9-]/gi, '');
    return 'vc-' + (h || 'srv') + '-' + (S.captureOrder.indexOf(base) + 1);
  }

  // ------------------------------------------------------------------
  // STREAM HOST DECLARATION — Kotlin intercept sirf in hosts ko ginta
  // hai (vidcore ke ad/pre-roll streams dialog me nahi ghusenge). Har
  // naye captured host par update hota hai.
  // ------------------------------------------------------------------
  function declareHost(host) {
    if (!host) return;
    var changed = false;
    KNOWN_HOSTS.forEach(function (h) {
      if (!S.declaredHosts[h]) { S.declaredHosts[h] = true; changed = true; }
    });
    var done = false;
    for (var k in S.declaredHosts) {
      if (host === k || (host.length > k.length && host.charAt(host.length - k.length - 1) === '.' && host.slice(-k.length) === k)) { done = true; break; }
    }
    if (!done) {
      var reg = host.split('.').slice(-2).join('.');
      if (!S.declaredHosts[reg]) { S.declaredHosts[reg] = true; changed = true; }
    }
    if (changed) pushStreamHosts();
  }
  function pushStreamHosts() {
    var br = bridge();
    if (!br || typeof br.onStreamHosts !== 'function') return;
    var arr = [];
    for (var k in S.declaredHosts) arr.push(k);
    try { br.onStreamHosts(arr.join(',')); } catch (_) {}
  }
  var _hostsPushed = false;
  function pushStreamHostsOnce() {
    if (_hostsPushed) return;
    _hostsPushed = true;
    pushStreamHosts();
  }

  // ------------------------------------------------------------------
  // fetch/XHR passive counter — sirf missed-handshake detection ke liye
  // ------------------------------------------------------------------
  try {
    var _fetch = window.fetch;
    window.fetch = function (u, o) {
      try {
        var su = String((u && u.url) || u || '');
        if (su.indexOf('gacvejtu') >= 0 || su.indexOf('_protection') >= 0 || su.indexOf('wyzie') >= 0) S.fetchSeen++;
      } catch (_) {}
      return _fetch.apply(this, arguments);
    };
    var _open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) {
      try {
        var su = String(u || '');
        if (su.indexOf('gacvejtu') >= 0 || su.indexOf('_protection') >= 0 || su.indexOf('wyzie') >= 0) S.fetchSeen++;
      } catch (_) {}
      return _open.apply(this, arguments);
    };
  } catch (_) {}

  // ------------------------------------------------------------------
  // LATE-INJECTION CATCH-UP — agar injection ke waqt handshake pehle hi
  // ho chuka tha (performance entries me gacvejtu calls, par capture 0)
  // to EK reload karke fresh handshake pakdo. Guard: sessionStorage flag.
  // ------------------------------------------------------------------
  function armReload() {
    if (S.reloadArmed) return;
    S.reloadArmed = true;
    setTimeout(function () {
      try {
        if (S.captureOrder.length > 0 || S.reloadDone) return;
        var seen = false;
        try {
          var ents = performance.getEntriesByType('resource') || [];
          for (var i = 0; i < ents.length; i++) {
            var n = ents[i].name || '';
            if (n.indexOf('vm-key') >= 0 || n.indexOf('VXFGSf8') >= 0 || n.indexOf('vbgEt') >= 0) { seen = true; break; }
          }
        } catch (_) {}
        if (!seen) return;                       // handshake hua hi nahi — reload bekar
        var mark = null;
        try { mark = window.sessionStorage.getItem(RELOAD_MARK); } catch (_) {}
        if (mark === '1') { S.reloadDone = true; return; }   // ek hi baar
        try { window.sessionStorage.setItem(RELOAD_MARK, '1'); } catch (_) {}
        S.reloadDone = true;
        window.location.reload();
      } catch (_) {}
    }, 2600);
  }

  // ------------------------------------------------------------------
  // REPORTING — capture ke turant baad. onServer PEHLE, phir onMedia
  // (Kotlin 'default' intercept-junk ko isi naam par rename karta hai).
  // headersJson (4th arg): FULL episode page URL referer — CDN rule.
  // ------------------------------------------------------------------
  function reportCap(cap) {
    var br = bridge();
    if (!br || S.reportedBases[cap.base]) return;
    S.reportedBases[cap.base] = true;
    var id = serverId(cap.base);
    var isTgt = S.target && isTargetCap(cap);
    var sel = !S.selectedAnnounced && (!S.target || isTgt);
    if (sel) {
      S.selectedAnnounced = true;
      if (isTgt) S.targetHit = true;
    }
    try { br.onServer(id, cap.name, sel === true); } catch (_) {}
    var hdrs = null;
    try {
      hdrs = JSON.stringify({
        'Referer': String((window.location && window.location.href) || ''),
        'Origin': String((window.location && window.location.origin) || '')
      });
    } catch (_) { hdrs = null; }
    var type = cap.mp4 ? 'mp4' : 'hls';
    var sent = false;
    try {
      if (hdrs) { br.onMedia(cap.url, type, cap.name, hdrs); sent = true; }   // 4-arg overload
    } catch (_) { sent = false; }
    if (!sent) {
      try { br.onMedia(cap.url, type, cap.name); } catch (_) {}               // 3-arg fallback
    }
  }
  function isTargetCap(cap) {
    if (!S.target) return false;
    var t = String(S.target).toLowerCase();
    var id = serverId(cap.base).toLowerCase();
    var nm = String(cap.name || '').toLowerCase();
    return id === t || nm === t || id.indexOf(t) === 0 || nm.indexOf(t) === 0;
  }

  // ------------------------------------------------------------------
  // CACHE — sirf base->name hints (koi stream URL cache nahi — signed)
  // ------------------------------------------------------------------
  var NAME_KEY = 'vidcore:namecache:v1';
  function nameCacheLoad() {
    try {
      var ls = window.localStorage;
      if (!ls) return;
      var raw = ls.getItem(NAME_KEY);
      var m = raw ? _parse(raw) : null;
      if (m && typeof m === 'object') {
        var now = Date.now();
        Object.keys(m).forEach(function (k) {
          if (m[k] && m[k].t && (now - m[k].t < 14 * 24 * 3600 * 1000)) S.nameCache[k] = m[k].n;
        });
      }
    } catch (_) {}
  }
  function nameCacheSave() {
    try {
      var ls = window.localStorage;
      if (!ls) return;
      var m = {};
      try { var raw = ls.getItem(NAME_KEY); m = raw ? _parse(raw) : {}; } catch (_) { m = {}; }
      S.captureOrder.forEach(function (b) {
        var c = S.captures[b];
        if (c && c.name) m[b] = { n: c.name, t: Date.now() };
      });
      var keys = Object.keys(m);
      if (keys.length > 40) keys.slice(0, keys.length - 40).forEach(function (k) { delete m[k]; });
      ls.setItem(NAME_KEY, JSON.stringify(m));
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // MAIN TICK — Kotlin har ~600ms. Captured bases turant report ho
  // chuke hain; yahan target-window hold + cache dump hota hai.
  // ------------------------------------------------------------------
  function tick(targetServer) {
    if (typeof targetServer === 'string' && targetServer && !S.target) S.target = targetServer;
    S.ticks++;
    if (!S.cacheTried) { S.cacheTried = true; nameCacheLoad(); armReload(); }
    pushStreamHostsOnce();
    // TARGET hold: target set hai aur target ka media ab tak report nahi
    // hua — target wala pehle report karo (dialog order me upar)
    if (S.target && !S.targetHit && S.ticks <= TARGET_WINDOW) {
      for (var i = 0; i < S.captureOrder.length; i++) {
        var b = S.captureOrder[i];
        var c = S.captures[b];
        if (c && isTargetCap(c) && !S.reportedBases[b]) {
          reportCap(c);
          break;
        }
      }
    }
    nameCacheSave();
  }
  function debugJson() {
    return JSON.stringify({
      v: '1.1-VC', target: S.target, targetHit: S.targetHit,
      ticks: S.ticks, fetchSeen: S.fetchSeen,
      reloadArmed: S.reloadArmed, reloadDone: S.reloadDone,
      href: String((window.location && window.location.href) || '').slice(0, 80),
      captured: S.captureOrder.length,
      reported: Object.keys(S.reportedBases).length,
      hosts: (function () { var a = []; for (var k in S.declaredHosts) a.push(k); return a; })(),
      servers: S.captureOrder.map(function (b) {
        var c = S.captures[b];
        return c ? c.name + '[' + serverId(b) + ']' + (S.reportedBases[b] ? 'r' : '') : b;
      })
    });
  }
  window.__SiteResolver = { tick: tick };
  window.__VidcoreEngine = {
    tick: tick,
    debug: debugJson,
    state: S,
    _captureNow: captureStream   // testing hook
  };
})();