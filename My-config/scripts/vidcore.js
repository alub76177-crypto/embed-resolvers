/**
 * VidCore Advanced Resolver v1.0-VC  (provider: vidcore.io)
 * =========================================================
 * Ye vidcore.io embed ke liye FULL standalone engine hai — vidbolt engine ke
 * Kotlin contract par chalta hai (koi Kotlin change nahi):
 *
 *   Kotlin -> JS : __SiteResolver.tick(targetServer)   (har ~600ms)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, selected)
 *                  AndroidBridge.onMedia(url, type, label)
 *
 * ---------------------------------------------------------------
 * VIDCORE KA ASLI MECHANISM (live reverse-engineered, 17 Dec 2026):
 * ---------------------------------------------------------------
 *  1. Page Next.js hai. Server RSC payload me player props bhejta hai:
 *       { artifact, en (signed token, 180s, ip-bound), material [4x uint32],
 *         host, hideServer, id, season, episode, title, year, server, ... }
 *  2. Player ka obfuscated client ECDH + AES envelope protocol (v3) chalata
 *     hai — sab kuch IN-PAGE hota hai (koi direct API nahi):
 *       POST /gacvejtu/t/<a>/<b>/vm-key-v2      (key exchange)
 *       POST /gacvejtu/t/<a>/<b>/E667VXFGSf8    (stream info  -> server 1/2)
 *       POST /gacvejtu/t/<a>/<b>/vbgEt-wzqEE    (stream info refresh/alt)
 *  3. DECRYPTED response ka JSON (JSON.parse se parse hota hai — yahi hook
 *     point hai):
 *       { 4kAvailable, mp4, noReferrer, title, tmdbId, poster, backdrop,
 *         tracks: [ {file: "<signed vtt>", label: "English"}, ... ],
 *         url: "https://moon.goldenkite.top/vd/<tok>/master.m3u8?s=s1..." }
 *  4. HAR server ka apna signed m3u8 url hota hai. Ek load me 3 servers mile:
 *       moon.goldenkite.top/vd/...   -> VidCore A   (master + 1080/720/480)
 *       moon.goldenkite.top/vdb/...  -> VidCore B
 *       sun1.warmsquare.top/...      -> VidCore Backup (media playlist)
 *  5. REFERER RULE (bahut zaroori): CDN full page URL referer maangta hai.
 *       Referer: https://vidcore.io/tv/291507/1/1   -> 200
 *       Referer: https://vidcore.io/                -> 403 (variants par)
 *       ExoPlayer DataSource ko ye referer HAR request (master/variant/seg/
 *       vtt) par set karna hoga, warna 403. Engine verify bhi isi se karta
 *       hai (fetch referrerPolicy: unsafe-url).
 *  6. s= signature LONG-LIVED hai (30+ min tested) par client beech-beech me
 *     RE-SIGN karta hai (naya s=, same base). Engine har base ka pehla
 *     verified url report karta hai; agar 403 aaye to dialog dobara kholo —
 *     fresh capture ho jayega.
 *  7. Subtitles: 40+ vtt tracks bhi url ke saath milte hain (signed). Kotlin
 *     contract me subtitle channel nahi — engine unhe report nahi karta.
 *  8. Protected path (manifest.vfm + section-*.vfs + hls.worker) page ke
 *     andar hi play hota hai — ye engine EXTERNAL m3u8 urls deta hai jo
 *     ExoPlayer seedha play kar sakta hai.
 *
 * ---------------------------------------------------------------
 * ENGINE DESIGN (passive-capture, zero API calls apne taraf se):
 * ---------------------------------------------------------------
 *  - document-start par JSON.parse hook — player ka decrypted stream-info
 *    object hote hi capture (url + tracks + metadata).
 *  - fetch/XHR passive hooks (watchdog/timing ke liye).
 *  - RSC props (__next_f) se title/id/season/episode/year.
 *  - Har NAYA base (query-strip karke) = ek server. Generic naming:
 *      /vd/ -> VidCore A, /vdb/ -> VidCore B, /vdc/ -> C ... (vd + alpha)
 *      warmsquare/backup hosts -> VidCore Backup
 *  - VERIFY LAYER (nxsha v1.1 pattern): in-page fetch se #EXTM3U check
 *    (referrerPolicy unsafe-url -> sahi referer). Dead/403 = report NAHI.
 *  - Dedupe by base; signature-only changes same base me absorb hote hain.
 *  - TARGET mode: target naam se match karne wala server pehle verify+report.
 *  - Cache (localStorage): sirf base->name hints, koi stream URL cache nahi
 *    (signed/rotating).
 *
 * File me koi dollar character nahi — Kotlin raw-string template safe.
 */
(function () {
  'use strict';
  if (window.__VIDCORE_RESOLVER__) return;
  window.__VIDCORE_RESOLVER__ = true;

  // ------------------------------------------------------------------
  // CAPTURE LAYER — document-start par hi JSON.parse hook (page ke player
  // chunk se bhi pehle). Ye engine ka core hai: vidcore ka client decrypted
  // stream-info JSON.parse se parse karta hai, hum output pakad lete hain.
  // ------------------------------------------------------------------
  var S = {
    ticks: 0,
    rscDone: false,
    rscProps: null,          // {id, season, episode, title, year, server, hideServer}
    target: '',
    targetHit: false,
    selectedAnnounced: false,
    captures: {},            // base -> {url, latest, title, mp4, fourK, ts, name, id, count}
    captureOrder: [],        // pehli baar dikhne ka order
    verifying: {},           // base -> true
    verified: {},            // base -> true (alive)
    reported: {},            // base -> true (Kotlin ko chala)
    sentServers: {},         // id -> true
    sentMedia: {},           // url+label -> true
    verifyTries: {},         // base -> attempts
    usedNames: {},           // unique server names per session
    foundAnyStream: false,
    fetchSeen: 0,
    lastError: '',
    cacheTried: false,
    nameCache: {}            // base -> name hint (localStorage se)
  };
  var CAP_MAX = 12;          // max servers (safety)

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

  // ---- JSON.parse hook (CORE) ----
  var _parse = JSON.parse;
  JSON.parse = function (text) {
    var out = _parse.apply(this, arguments);
    try { inspect(out); } catch (_) {}
    return out;
  };
  function inspect(o) {
    if (!o || typeof o !== 'object') return;
    // stream-info object: url (m3u8/mp4) + tracks/title/mp4 jaise fields
    var u = null;
    if (typeof o.url === 'string' && /^https?:/.test(o.url)) u = o.url;
    if (!u) return;
    var isStream = (o.tracks && o.tracks.length) || o.tmdbId || typeof o.mp4 === 'boolean' || typeof o[('4k' + 'Available')] === 'boolean';
    if (!isStream) return;
    if (/\.(vtt|srt|jpg|png|jpeg|webp)(\?|\b)/i.test(u)) return;   // subs/thumbs skip
    captureStream(String(u), o);
  }
  function captureStream(url, info) {
    var base = baseOf(url);
    if (!base) return;
    var cur = S.captures[base];
    if (!cur) {
      if (S.captureOrder.length >= CAP_MAX) return;
      var nm = nameFor(base, info);
      S.captures[base] = {
        base: base,
        url: url,                 // report wala (first captured)
        latest: url,              // freshest signature
        title: String(info.title || (S.rscProps && S.rscProps.title) || ''),
        mp4: info.mp4 === true || /\.mp4(\?|\b)/i.test(url),
        fourK: info[('4k' + 'Available')] === true,
        ts: Date.now(),
        name: nm,
        subs: Array.isArray(info.tracks) ? info.tracks.length : 0
      };
      S.captureOrder.push(base);
    } else {
      cur.latest = url;           // re-sign -> latest yaad rakho (report me nahi)
      cur.ts = Date.now();
      if (!cur.title && info.title) cur.title = String(info.title);
      if (info.mp4 === true) cur.mp4 = true;
    }
  }
  function nameFor(base, info) {
    var hint = S.nameCache[base];
    if (hint) return uniqueName(hint);
    var host = hostOf(base);
    var m = base.match(/\/vd([a-z])?(\/|\b)/);
    if (m && /goldenkite|vidcore/i.test(host)) {
      var letter = (m[1] || 'a').toUpperCase();
      return uniqueName('VidCore ' + letter);
    }
    if (/warmsquare|warm|sun\d/i.test(host)) return uniqueName('VidCore Backup');
    if (/goldenkite/i.test(host)) return uniqueName('VidCore Alt');
    // generic: host ka pehla label part
    var h = host.split('.')[0];
    h = h.replace(/[^a-z0-9]/gi, '');
    if (!h) h = 'Server';
    h = h.charAt(0).toUpperCase() + h.slice(1).toLowerCase();
    return uniqueName('VidCore (' + h + ')');
  }
  function uniqueName(nm) {
    if (!S.usedNames[nm]) { S.usedNames[nm] = 1; return nm; }
    var n = S.usedNames[nm] + 1;
    S.usedNames[nm] = n;
    return nm + ' ' + n;
  }

  // ---- fetch/XHR passive hooks (watchdog counting only) ----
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
  // RSC PROPS — title/id/season/episode/year (metadata + cache key)
  // ------------------------------------------------------------------
  function readRsc() {
    if (S.rscDone) return;
    try {
      var pushes = window.__next_f || [];
      for (var i = 0; i < pushes.length; i++) {
        var row = pushes[i];
        if (!row || !row[1] || typeof row[1] !== 'string') continue;
        var t = row[1];
        var k = t.indexOf('"artifact"');
        if (k < 0) continue;
        var seg = t.slice(Math.max(0, k - 400), k + 1400);
        var props = {};
        function grab(key) {
          var mm = seg.match(new RegExp('"' + key + '":"([^"]*)"'));
          return mm ? mm[1] : undefined;
        }
        props.artifact = grab('artifact');
        props.id = grab('id');
        props.season = grab('season');
        props.episode = grab('episode');
        props.title = grab('title');
        props.year = grab('year');
        props.server = grab('server');
        var hs = seg.match(/"hideServer":(true|false)/);
        props.hideServer = hs ? hs[1] === 'true' : undefined;
        S.rscProps = props;
        S.rscDone = true;
        return;
      }
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // VERIFY LAYER v1.0.1 — in-page fetch PAR browser Origin/Sec-Fetch
  // headers jodta hai jinhe goldenkite/warmsquare CDN 403 karta hai (503
  // wale dead hosts se alag!). Kotlin ExoPlayer sirf Referer bhejta hai —
  // curl se PROVEN: full-path referer par 200 (teeno servers). Isliye:
  //   200 + #EXTM3U            -> verified (strong)
  //   4xx readable             -> referer-artifact -> REPORT (soft-ok)
  //   5xx readable             -> dead (skip)
  //   fetch reject (TypeError) -> no-cors probe: reject = dead, resolve = ok
  // Cache 10 min.
  // ------------------------------------------------------------------
  var VERIFY_TTL = 10 * 60 * 1000;
  var VERIFY_TTL_DEAD = 60 * 1000;   // dead par chhota TTL — jaldi retry
  function noCorsProbe(url) {
    var ctrl = null;
    try { if (typeof AbortController === 'function') ctrl = new AbortController(); } catch (_) { ctrl = null; }
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
    return _fetch(url, { mode: 'no-cors', credentials: 'omit' }).then(function () {
      if (timer) { try { clearTimeout(timer); } catch (_) {} }
      return true;                     // opaque resolve = host reachable
    }).catch(function () {
      if (timer) { try { clearTimeout(timer); } catch (_) {} }
      return false;                    // network-level dead
    });
  }
  function verifyUrl(url, isMp4) {
    var cur = S.captures[baseOf(url)];
    var now = Date.now();
    if (cur && cur._v && (now - cur._v.t < (cur._v.ttl || VERIFY_TTL))) return Promise.resolve(cur._v.kind || 'dead');
    var ctrl = null;
    try { if (typeof AbortController === 'function') ctrl = new AbortController(); } catch (_) { ctrl = null; }
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
    var opts = { credentials: 'omit', referrerPolicy: 'unsafe-url' };
    if (ctrl) opts.signal = ctrl.signal;
    return _fetch(url, opts).then(function (r) {
      var st = r && r.status;
      if (!st) return 'net';
      if (st < 400) {
        if (isMp4) {
          var ct = (r.headers && typeof r.headers.get === 'function') ? String(r.headers.get('content-type') || '') : '';
          try { if (r.body && typeof r.body.cancel === 'function') r.body.cancel(); } catch (_) {}
          return /text\/html/i.test(ct) ? 'dead' : 'ok';
        }
        return r.text().then(function (txt) {
          return String(txt || '').slice(0, 2048).indexOf('#EXTM3U') >= 0 ? 'ok' : 'dead';
        }).catch(function () { return 'net'; });
      }
      try { if (r.body && typeof r.body.cancel === 'function') r.body.cancel(); } catch (_) {}
      // 4xx = browser-added headers ka artifact (CDN ne referer rule enforce
      // kiya) — Kotlin apna sahi Referer bhejta hai -> soft-ok
      if (st < 500) return 'soft';
      return 'dead';
    }).catch(function () {
      return 'net';
    }).then(function (kind) {
      if (timer) { try { clearTimeout(timer); } catch (_) {} }
      var p;
      if (kind === 'ok' || kind === 'soft') p = Promise.resolve(kind);
      else if (kind === 'dead') p = Promise.resolve('dead');
      else p = noCorsProbe(url).then(function (alive) { return alive ? 'soft' : 'dead'; });
      return p.then(function (finalKind) {
        var c2 = S.captures[baseOf(url)];
        if (c2) c2._v = { t: Date.now(), kind: finalKind, ok: finalKind !== 'dead', soft: finalKind === 'soft', ttl: (finalKind === 'dead') ? VERIFY_TTL_DEAD : VERIFY_TTL };
        return finalKind;
      });
    });
  }

  // ------------------------------------------------------------------
  // REPORTING — server sirf VERIFIED url ke saath (nxsha v1.1 rule)
  // ------------------------------------------------------------------
  function announceServer(id, name, selected) {
    var br = bridge();
    if (!br || !id || !name) return;
    if (selected) { br.onServer(String(id), String(name), true); return; }
    if (S.sentServers[String(id)]) return;
    S.sentServers[String(id)] = true;
    br.onServer(String(id), String(name), false);
  }
  function labelFor(cap) {
    var nm = cap.name || 'VidCore';
    if (cap.fourK) return nm + ' | HLS 4K';
    if (cap.mp4) return nm + ' | MP4';
    return nm + ' | HLS';
  }
  function serverId(base) {
    var m = base.match(/\/vd([a-z])?(\/|\b)/);
    if (m && /goldenkite/i.test(hostOf(base))) return 'vidcore-' + String(m[1] || 'a').toLowerCase();
    var h = hostOf(base).split('.').slice(-2).join('-').replace(/[^a-z0-9-]/gi, '');
    return 'vc-' + (h || 'srv') + '-' + (S.captureOrder.indexOf(base) + 1);
  }
  function verifyTick() {
    // ek tick me max 2 naye verify (concurrency 2, drain queue)
    var started = 0;
    for (var i = 0; i < S.captureOrder.length && started < 2; i++) {
      var base = S.captureOrder[i];
      if (S.verifying[base] || S.reported[base]) continue;
      var cap = S.captures[base];
      if (!cap) continue;
      var isTgt = isTargetCap(cap);
      // TARGET priority: target milne tak sirf target-cap verify; 30 tick
      // (~18s) me target ka stream-info na aaya to sab normal chalo
      if (S.target && !isTgt && !S.targetHit && S.ticks < 30) continue;
      S.verifying[base] = true;
      S.verifyTries[base] = (S.verifyTries[base] || 0) + 1;
      (function (b, c) {
        verifyUrl(c.url, c.mp4).then(function (kind) {
          S.verifying[b] = false;
          if (kind !== 'dead') {
            S.verified[b] = true;
            if (kind === 'soft') S.softCount = (S.softCount || 0) + 1;
            S.reported[b] = true;
            reportCap(c);
          } else if (c.latest !== c.url) {
            // dead tha — freshest signature se dobara (re-sign recovered)
            c.url = c.latest;
            c._v = null;
          }
        }).catch(function () { S.verifying[b] = false; });
      })(base, cap);
      started++;
    }
  }
  function isTargetCap(cap) {
    if (!S.target) return false;
    var t = String(S.target).toLowerCase();
    var id = serverId(cap.base).toLowerCase();
    var nm = String(cap.name || '').toLowerCase();
    return id === t || nm === t || id.indexOf(t) === 0 || nm.indexOf(t) === 0;
  }
  function reportCap(cap) {
    var br = bridge();
    if (!br) return;
    var id = serverId(cap.base);
    var lbl = labelFor(cap);
    var key = cap.url + '::' + lbl;
    if (S.sentMedia[key]) return;
    var sel = !S.selectedAnnounced && !S.target && (S.captureOrder[0] === cap.base || S.captureOrder[0] === undefined);
    var selTgt = !S.selectedAnnounced && S.target && isTargetCap(cap) && !S.targetHit;
    if (sel || selTgt) {
      S.selectedAnnounced = true;
      if (selTgt) S.targetHit = true;
      announceServer(id, cap.name, true);
    } else {
      announceServer(id, cap.name, false);
    }
    S.sentMedia[key] = true;
    S.foundAnyStream = true;
    var type = cap.mp4 ? 'mp4' : 'hls';
    br.onMedia(cap.url, type, lbl);
    nameCacheSave();
  }

  // ------------------------------------------------------------------
  // CACHE — sirf base->name hints (koi stream URL cache nahi)
  // ------------------------------------------------------------------
  var NAME_KEY = 'vidcore:namecache:v1';
  function nameCacheLoad() {
    try {
      var ls = window.localStorage;
      if (!ls) return;
      var raw = ls.getItem(NAME_KEY);
      var m = raw ? JSON.parse(raw) : null;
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
      try { var raw = ls.getItem(NAME_KEY); m = raw ? JSON.parse(raw) : {}; } catch (_) { m = {}; }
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
  // MAIN TICK — Kotlin har ~600ms call karta hai. Passively capture hote
  // servers ko verify karke report karta hai. Target pehle.
  // ------------------------------------------------------------------
  function tick(targetServer) {
    if (typeof targetServer === 'string' && targetServer && !S.target) S.target = targetServer;
    S.ticks++;
    if (!S.cacheTried) { S.cacheTried = true; nameCacheLoad(); }
    readRsc();
    // captured (new) bases -> verify -> report
    verifyTick();
    // target mode: target aya hi nahi aur baaki sab report ho gaye — thoda
    // intezar (target ka stream-info baad me aa sakta hai)
  }
  function debugJson() {
    return JSON.stringify({
      v: '1.0-VC', rsc: S.rscProps, target: S.target, targetHit: S.targetHit,
      ticks: S.ticks, fetchSeen: S.fetchSeen,
      captured: S.captureOrder.length,
      verified: Object.keys(S.verified).length,
      soft: S.softCount || 0,
      media: Object.keys(S.sentMedia).length,
      servers: S.captureOrder.map(function (b) {
        var c = S.captures[b];
        return c ? c.name + '[' + serverId(b) + ']' + (S.verified[b] ? 'v' : '') + (S.reported[b] ? 'r' : '') : b;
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