/**
 * NxSha Advanced Resolver v1.1-NX  (provider: nxsha.space)
 * =========================================================
 * v1.1 CHANGES (user feedback: "kabhi saare server milte hain kabhi kam;
 * kai servers choose karne par stream not available"):
 *  1. VERIFIED-ONLY REPORTING: har source in-page CORS fetch se VERIFY hota
 *     hai (mpd -> '<MPD' body, m3u8 -> '#EXTM3U', file -> Range GET +
 *     content-type). Player khud in manifest ko page se fetch karta hai
 *     (ACAO: nxsha.space allowed) — engine bhi kar sakta hai. DEAD source
 *     (403/502/404/html-page) dialog me jata hi nahi -> "stream not
 *     available" khatam. Download-page links (HubCloud/HubDrive — HTML
 *     pages) bhi generic rule se filter ho jate hain, koi blacklist nahi.
 *  2. SERVER SIRF TAB ANNOUNCE jab uske >=1 VERIFIED source mile. 0-source
 *     providers (per-title khali) + cache ke purane names ab tappable nahi.
 *  3. UNION + RETRY: nxsha backend per-request VARIABLE hai (castle ko ek
 *     call me 2, agli me 3; movone kabhi 2 kabhi 0). Per-provider 4 attempts
 *     tak (catch-up passes + jitter); cache hint (kabhi sources the) par 6.
 *  4. App ki apni captured /api/sources responses bhi VERIFY+announce path
 *     se guzarti hain (pehle media bhejte the par onServer missing tha —
 *     isliye count inconsistent dikhta tha).
 *  5. Cache ab SIRF HINT hai ("is provider ne kabhi sources diye the") —
 *     direct announce nahi; catch-up us provider ko phir fetch karke sirf
 *     verified media ke saath hi dikhata hai.
 * =========================================================
 * Ye nxsha.space embed ke liye FULL standalone engine hai — vidbolt engine ke
 * Kotlin contract par hi chalta hai (koi Kotlin change nahi):
 *
 *   Kotlin -> JS : __SiteResolver.tick(targetServer)   (har ~600ms)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, selected)
 *                  AndroidBridge.onMedia(url, type, label)
 *
 * ---------------------------------------------------------------
 * NXSHA KA ASLI API (reverse-engineered, headless browser se):
 * ---------------------------------------------------------------
 *  1. GET /api/servers?q=<enc>     -> {"_hash":"<enc>"}
 *  2. GET /api/sources?q=<enc>     -> {"_hash":"<enc>"}
 *     - enc = CryptoJS.AES(JSON, PASSPHRASE) OpenSSL-style:
 *       "Salted__" + 8-byte salt + AES-256-CBC(PKCS7), key/iv = EVP_BytesToKey
 *       (MD5), output base64-URLSAFE (+ -> -, / -> _, = hata).
 *     - PASSPHRASE (page chunk se, module const):
 *       38c8cd65d781936f4b9fe1fd985234fd7335699855051abf76ea3493bcfc0120
 *     - REQUEST payload : {tmdbId, imdb_id, type, season, episode,
 *                          ex_lang?, provider?, _req_ts, _req_salt}
 *     - RESPONSE payload: {servers:[{name, scraper, position, quality,
 *                        country, status, types[], isDisable}]} /
 *                        {sources:[{id, provider, url, label, quality,
 *                        type(mpd|hls|m3u8|mp4|mkv|embed), isEmbed, headers}]}
 *  3. imdb_id OPTIONAL hai (imdb_id:"" bhi 27 servers deta hai — verified).
 *  4. _req_ts stale bhi chalega (verified) — engine retry kar sakta hai.
 *  5. URL se ids milte hain: /embed/tv/<tmdbId>/<season>/<episode>
 *                            /embed/movie/<tmdbId>
 *  6. BACKEND PER-REQUEST VARIABLE: ek hi provider ke liye do calls alag
 *     alag source count de sakte hain — engine union+retry isliye.
 *
 * ---------------------------------------------------------------
 * "SERVER SWITCH FAIL / OVERLAP NAHI" — design guarantee:
 * ---------------------------------------------------------------
 *  - Engine KOI page click NAHI karta. Saare servers + language variants
 *    DIRECT API se aate hain — dialog me har entry ek VERIFIED stream URL.
 *    Switch = Kotlin seedha wahi URL play karta hai. Page-state race,
 *    chip-click fail, duplicate-post — kuch possible nahi.
 *  - Label chain: "<ServerName> | <label>" (jaise "Mahalala - [Multi-Lang] |
 *    Arabic sub : 1080p") — BLANK KABHI NAHI.
 *  - Dedupe: (url+label) global; server announce dedupe by scraper.
 *  - TARGET mode: target provider ke sources SABSE PEHLE verify+report
 *    (Kotlin ka putIfAbsent race jeet), baaki background me. No clicks.
 *
 * Reliability (vidbolt v3.2 patterns + nxsha-specific):
 *  - API retry + backoff (transient 403/CF par 3 attempts), hang watchdog.
 *  - CATCH-UP passes (4 tak, hint-provider par 6 attempts).
 *  - VERIFY cache (in-memory URL-level + localStorage host-level).
 *  - Passive hooks: app ki apni /api/* calls + introdb (imdb_id) + manifest
 *    capture (actual playing attribution).
 *  - WebCrypto na mile to passive-only mode.
 *
 * File me koi dollar character nahi — Kotlin raw-string template safe.
 */
(function () {
  'use strict';
  if (window.__NXSHA_RESOLVER__) return;
  window.__NXSHA_RESOLVER__ = true;

  // ------------------------------------------------------------------
  // PATH PARSE: /embed/tv/<id>/<s>/<e> | /embed/movie/<id>
  // ------------------------------------------------------------------
  function parsePath() {
    try {
      const m = String(location.pathname || '').match(/\/embed\/(tv|movie)\/(\d+)(?:\/(\d+))?(?:\/(\d+))?/);
      if (m) return { type: m[1], tmdbId: m[2], season: m[3] || '', episode: m[4] || '' };
      const m2 = String(location.pathname || '').match(/\/(?:tv|show|series)\/(\d+)(?:\/(\d+))?(?:\/(\d+))?/);
      if (m2) return { type: 'tv', tmdbId: m2[1], season: m2[2] || '', episode: m2[3] || '' };
      const m3 = String(location.pathname || '').match(/\/(?:movie|film)\/(\d+)/);
      if (m3) return { type: 'movie', tmdbId: m3[1], season: '', episode: '' };
    } catch (_) {}
    return null;
  }

  // ------------------------------------------------------------------
  // CRYPTO (pure-JS MD5 + WebCrypto AES-CBC) — CryptoJS-compatible:
  // OpenSSL "Salted__" format, EVP_BytesToKey(MD5) -> key 32B + iv 16B.
  // ------------------------------------------------------------------
  var PASSPHRASE = '38c8cd65d781936f4b9fe1fd985234fd7335699855051abf76ea3493bcfc0120';
  function md5bytes(bytes) {
    // bytes: Uint8Array -> Uint8Array(16). Standard RFC 1321 implementation.
    function rotl(x, c) { return (x << c) | (x >>> (32 - c)); }
    function toWords(bs) {
      const w = [];
      for (let i = 0; i < bs.length; i += 4) {
        w.push((bs[i] | (bs[i + 1] << 8) | (bs[i + 2] << 16) | ((bs[i + 3] || 0) << 24)) | 0);
      }
      return w;
    }
    const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    let K = [];
    for (let i = 0; i < 64; i++) K[i] = (Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296)) | 0;
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const origLen = bytes.length;
    const bitLenLo = (origLen * 8) % 4294967296, bitLenHi = Math.floor((origLen * 8) / 4294967296);
    const withOne = new Uint8Array((((origLen + 8) >> 6) + 1) * 64);
    withOne.set(bytes);
    withOne[origLen] = 0x80;
    const dv = new DataView(withOne.buffer);
    dv.setUint32(withOne.length - 8, bitLenLo >>> 0, true);
    dv.setUint32(withOne.length - 4, bitLenHi >>> 0, true);
    const M = toWords(withOne);
    for (let chunk = 0; chunk < withOne.length; chunk += 64) {
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F = 0, g = 0;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[chunk / 4 + g]) | 0;
        A = D; D = C; C = B;
        B = (B + rotl(F, S[i])) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    const out = new Uint8Array(16);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, a0 >>> 0, true); odv.setUint32(4, b0 >>> 0, true);
    odv.setUint32(8, c0 >>> 0, true); odv.setUint32(12, d0 >>> 0, true);
    return out;
  }
  function evpKey(passStr, salt) {
    // EVP_BytesToKey(MD5): D1=MD5(pass|salt), Dn=MD5(Dn-1|pass|salt); key+iv concat
    const pass = new TextEncoder().encode(passStr);
    let total = new Uint8Array(0);
    let prev = new Uint8Array(0);
    const need = 48;
    while (total.length < need) {
      const cat = new Uint8Array(prev.length + pass.length + salt.length);
      cat.set(prev, 0); cat.set(pass, prev.length); cat.set(salt, prev.length + pass.length);
      prev = md5bytes(cat);
      const nt = new Uint8Array(total.length + prev.length);
      nt.set(total, 0); nt.set(prev, total.length);
      total = nt;
    }
    return { key: total.slice(0, 32), iv: total.slice(32, 48) };
  }
  function b64UrlEncode(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }
  function b64UrlDecode(str) {
    let s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4 !== 0) s += '=';
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function subtleSupport() {
    try { return !!(window.crypto && window.crypto.subtle && typeof window.crypto.subtle.encrypt === 'function'); } catch (_) { return false; }
  }
  function aesEncryptJson(obj) {
    // -> promise(urlsafe token). Payload me _req_ts/_req_salt app jaisa hi.
    // NOTE CryptoJS OpenSSL format: sirf DATA encrypt hota hai; "Salted__"
    // header + 8-byte salt ciphertext ke BAHAR prepend hote hain.
    const merged = {};
    Object.keys(obj || {}).forEach(function (k) { merged[k] = obj[k]; });
    merged._req_ts = Date.now();
    merged._req_salt = Math.random().toString(36).substring(2, 12);
    const data = new TextEncoder().encode(JSON.stringify(merged));
    const salt = window.crypto.getRandomValues(new Uint8Array(8));
    const kd = evpKey(PASSPHRASE, salt);
    return window.crypto.subtle.importKey('raw', kd.key, { name: 'AES-CBC' }, false, ['encrypt'])
      .then(function (k) { return window.crypto.subtle.encrypt({ name: 'AES-CBC', iv: kd.iv }, k, data); })
      .then(function (buf) {
        const ct = new Uint8Array(buf);
        const out = new Uint8Array(8 + salt.length + ct.length);
        out.set(new TextEncoder().encode('Salted__'), 0);
        out.set(salt, 8);
        out.set(ct, 8 + salt.length);
        return b64UrlEncode(out);
      });
  }
  function aesDecryptToken(token) {
    // urlsafe token -> promise(string). "Salted__" + salt + ciphertext parse.
    const raw = b64UrlDecode(token);
    if (raw.length < 32) return Promise.reject(new Error('short'));
    const head = String.fromCharCode(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7]);
    if (head !== 'Salted__') return Promise.reject(new Error('no-salt'));
    const salt = raw.slice(8, 16);
    const kd = evpKey(PASSPHRASE, salt);
    return window.crypto.subtle.importKey('raw', kd.key, { name: 'AES-CBC' }, false, ['decrypt'])
      .then(function (k) { return window.crypto.subtle.decrypt({ name: 'AES-CBC', iv: kd.iv }, k, raw.slice(16)); })
      .then(function (buf) { return new TextDecoder().decode(buf); });
  }

  // ------------------------------------------------------------------
  // STATE + BRIDGE
  // ------------------------------------------------------------------
  var S = {
    title: parsePath(),
    imdbId: '',                 // introdb / api captures se
    target: '',                 // Kotlin dialog target (scraper ya name)
    targetHit: false,
    ticks: 0,
    apiMode: subtleSupport(),   // WebCrypto na ho to passive-only
    enumFlight: false,
    enumFlightAt: 0,
    enumDone: false,
    enumTries: 0,
    enumFails: 0,
    retryAt: 0,
    servers: [],                // {id(scraper), name, position, quality, country}
    serversById: {},
    failedIds: [],
    triedIds: {},
    sourceCount: {},            // scraper -> sources mile
    sentMedia: {},              // url+label -> true (global dedupe)
    sentServers: {},            // scraper -> true
    selectedAnnounced: false,
    prefId: '',
    currentUrlHosts: {},        // provider -> host (manifest attribution)
    lastServerName: '',
    activeId: '',
    cacheTried: false,
    savedCount: 0,
    manifestSelId: '',
    probeCache: {},             // url -> {t, ok} (verification cache)
    attempts: {},               // scraper -> api attempts (cap ke liye)
    hintCnt: {},                // scraper -> cached count (SIRF hint)
    verifiedCount: {},          // scraper -> VERIFIED alive sources
    verifiedUrls: {},           // scraper -> {url: true} (distinct)
    verifiedOrder: [],          // jis order me verify hue
    verifyFlight: {},           // scraper -> verify chal raha hai
    catchUps: 0,
    catchUpAt: 0,
    hooksOn: false,
    imdbTries: 0,
    foundAnyStream: false,
    manifestSeen: false
  };

  function bridge() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.onMedia === 'function') return window.AndroidBridge;
      if (window.__ResolveBridge && typeof window.__ResolveBridge.onMedia === 'function') return window.__ResolveBridge;
    } catch (_) {}
    return null;
  }
  function readPref() {
    try {
      const p = window.localStorage ? (window.localStorage.getItem('pref') || window.localStorage.getItem('nxsha_pref') || '') : '';
      return String(p || '').toLowerCase();
    } catch (_) { return ''; }
  }
  function findTarget() {
    if (!S.target) return null;
    const t = String(S.target).toLowerCase();
    let hit = null;
    S.servers.forEach(function (sv) {
      const id = String(sv.id || '').toLowerCase();
      const nm = String(sv.name || '').toLowerCase();
      if (id === t || nm === t || id.indexOf(t) === 0 || nm.indexOf(t) === 0) hit = sv;
    });
    return hit;
  }
  function announceServer(id, name, selected) {
    const br = bridge();
    const key = String(id || '').toLowerCase();
    if (!key || !br || !name) return;
    if (selected) {
      if (!S.selectedAnnounced) { S.selectedAnnounced = true; br.onServer(String(id), String(name), true); return; }
      // selected dobara (per-switch tracking) — Kotlin activeServer update karta hai
      br.onServer(String(id), String(name), true);
      return;
    }
    if (S.sentServers[key]) return;
    S.sentServers[key] = true;
    br.onServer(String(id), String(name), false);
  }
  function labelFor(serverName, src) {
    // BLANK KABHI NAHI: label -> quality -> "<server> | Auto" -> last -> Nxsha
    const parts = [];
    const svName = String(serverName || S.lastServerName || '').trim();
    if (svName) parts.push(svName);
    const lbl = String((src && (src.label || src.quality)) || '').replace(/\s+/g, ' ').trim();
    if (lbl) parts.push(lbl);
    if (!parts.length) return 'Nxsha';
    if (parts.length === 1 && svName) return svName + ' | Auto';
    return parts.join(' | ');
  }
  function reportSource(sv, src) {
    const br = bridge();
    if (!br || !src || !src.url) return;
    const url = String(src.url);
    const type = String(src.type || '').toLowerCase();
    if (type === 'embed' || src.isEmbed === true) return;   // page-link — media skip, server phir bhi registered
    if (!/^https?:/.test(url)) return;
    const key = url + '::' + labelFor(sv && sv.name, src);
    if (S.sentMedia[key]) return;
    S.sentMedia[key] = true;
    S.lastServerName = String((sv && sv.name) || S.lastServerName || '');
    if (sv && sv.id) S.activeId = sv.id;
    S.foundAnyStream = true;
    let t = 'mp4';
    if (type === 'mpd') t = 'dash';
    else if (type === 'hls' || type === 'm3u8') t = 'hls';
    else if (type === 'mkv') t = 'mkv';
    else if (type === 'dash') t = 'dash';
    br.onMedia(url, t, labelFor(sv && sv.name, src));
  }
  function reportServerNameOnly(sv) {
    // v1.1: name-only announce HATA diya — bina verified media ke server
    // dialog me jana hi nahi chahiye ("stream not available" tap isliye hota
    // tha). Ye function ab sirf internal count ke liye.
    if (!sv || !sv.id) return;
    S.sourceCount[String(sv.id)] = S.sourceCount[String(sv.id)] || 0;
  }

  // ------------------------------------------------------------------
  // API CLIENT — engine apna q bana ke khud call karta hai (same-origin).
  // ------------------------------------------------------------------
  var _fetch = window.fetch;
  function apiUrl(path, q) { return 'https://' + String(location.host) + path + '?q=' + encodeURIComponent(q); }
  function apiGet(path, payload) {
    return aesEncryptJson(payload).then(function (q) {
      return _fetch(apiUrl(path, q), { credentials: 'same-origin' });
    }).then(function (r) {
      if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 0));
      return r.json();
    }).then(function (j) {
      const tok = j && (j._hash || j.hash);
      if (!tok) throw new Error('no-hash');
      return aesDecryptToken(tok);
    }).then(function (txt) {
      const o = JSON.parse(txt);
      delete o._req_ts; delete o._req_salt;
      return o;
    });
  }
  function apiServers() {
    const t = S.title || {};
    return apiGet('/api/servers', { tmdbId: Number(t.tmdbId) || t.tmdbId, imdb_id: S.imdbId || '', type: t.type, season: String(t.season || ''), episode: String(t.episode || '') })
      .then(function (o) {
        const list = (o && o.servers) || [];
        return list.filter(function (s) {
          if (s.isDisable === true) return false;
          if (s.status && s.status !== 'online') return false;
          if (Array.isArray(s.types) && s.types.length && S.title && s.types.indexOf(S.title.type) < 0) return false;
          return true;
        }).map(function (s) {
          return {
            id: String(s.scraper || s.id || s.name),
            name: String(s.name || s.scraper || 'Server'),
            position: Number(s.position || 0),
            quality: String(s.quality || ''),
            country: String(s.country || '')
          };
        });
      });
  }
  function apiSources(scraperId) {
    const t = S.title || {};
    return apiGet('/api/sources', {
      ex_lang: false, provider: String(scraperId),
      tmdbId: Number(t.tmdbId) || t.tmdbId, imdb_id: S.imdbId || '',
      type: t.type, season: String(t.season || ''), episode: String(t.episode || '')
    }).then(function (o) {
      return (o && o.sources) || [];
    }).then(function (list) {
      // normalise: url/label/type mandatory
      return list.map(function (x) {
        return {
          url: String(x.url || ''),
          label: String(x.label || x.quality || ''),
          type: String(x.type || '').toLowerCase(),
          isEmbed: x.isEmbed === true || String(x.type || '').toLowerCase() === 'embed'
        };
      });
    });
  }

  // ------------------------------------------------------------------
  // VERIFY LAYER (v1.1) — har source ko page ke andar se CORS fetch karke
  // check karo (player khud aise hi manifest fetch karta hai). Dead source
  // (403/502/404/HTML page) dialog me jata hi nahi.
  // ------------------------------------------------------------------
  var PROBE_KEY = 'nxsha:vprobe:v1';
  var VERIFY_TTL_OK = 10 * 60 * 1000;
  var VERIFY_TTL_DEAD = 5 * 60 * 1000;
  function probeMap() {
    try {
      const ls = window.localStorage;
      if (!ls || typeof ls.getItem !== 'function') return {};
      const raw = ls.getItem(PROBE_KEY);
      const m = raw ? JSON.parse(raw) : null;
      return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
    } catch (_) { return {}; }
  }
  function hostOf(url) {
    try { return String(url).split('/')[2] || ''; } catch (_) { return ''; }
  }
  function verifySource(url, type) {
    const now = Date.now();
    const prev = S.probeCache[url];
    if (prev && (prev.ok ? (now - prev.t < VERIFY_TTL_OK) : (now - prev.t < VERIFY_TTL_DEAD))) {
      return Promise.resolve(prev.ok === true);
    }
    const host = hostOf(url);
    const hp = host ? probeMap()[host] : null;
    if (hp && !hp.ok && (now - hp.t < VERIFY_TTL_DEAD)) {
      // pura host recently dead tha — turant skip
      S.probeCache[url] = { t: now, ok: false };
      return Promise.resolve(false);
    }
    const t = String(type || '').toLowerCase();
    const isMpd = (t === 'mpd' || t === 'dash');
    const isHls = (t === 'hls' || t === 'm3u8');
    const isManifest = isMpd || isHls;
    let ctrl = null;
    try { if (typeof AbortController === 'function') ctrl = new AbortController(); } catch (_) { ctrl = null; }
    const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 8000) : null;
    const opts = { credentials: 'omit' };
    if (ctrl) opts.signal = ctrl.signal;
    if (!isManifest) opts.headers = { Range: 'bytes=0-1' };
    return _fetch(url, opts).then(function (r) {
      const st = r && r.status;
      if (!st || st >= 400) return false;
      const ct = (r.headers && typeof r.headers.get === 'function') ? String(r.headers.get('content-type') || '') : '';
      if (isMpd || isHls) {
        return r.text().then(function (txt) {
          const s = String(txt || '').slice(0, 4096);
          if (isMpd) return s.indexOf('<MPD') >= 0 || /dash\+xml/i.test(ct);
          return s.indexOf('#EXTM3U') >= 0 || /mpegurl/i.test(ct);
        }).catch(function () { return false; });
      }
      // direct file (mp4/mkv/other): HTML page nahi hona chahiye
      try { if (r.body && typeof r.body.cancel === 'function') r.body.cancel(); } catch (_) {}
      if (/text\/html/i.test(ct)) return false;
      return true;
    }).catch(function () {
      return false;
    }).then(function (ok) {
      if (timer) { try { clearTimeout(timer); } catch (_) {} }
      const okb = ok === true;
      S.probeCache[url] = { t: Date.now(), ok: okb };
      if (host) {
        try {
          const m = probeMap();
          m[host] = { t: Date.now(), ok: okb };
          window.localStorage.setItem(PROBE_KEY, JSON.stringify(m));
        } catch (_) {}
      }
      return okb;
    });
  }
  function verifyProviderSources(sv, srcs) {
    // sequential-ish verify (concurrency 2); pehla ALIVE -> announce + report;
    // lagatar 3 dead -> provider skip (download-host wall)
    const playable = (srcs || []).filter(function (x) { return x.url && !x.isEmbed && /^https?:/.test(x.url); });
    if (!playable.length) return Promise.resolve(0);
    let deadStreak = 0;
    let announced = false;
    let alive = 0;
    let stop = false;
    const aliveUrls = [];
    try {
      const h0 = hostOf(playable[0].url);
      if (h0) S.currentUrlHosts[String(sv.id)] = h0;
    } catch (_) {}
    return drainList(playable, 2, function (src) {
      if (stop) return Promise.resolve();
      return verifySource(src.url, src.type).then(function (ok) {
        if (!ok) { deadStreak++; if (deadStreak >= 3) stop = true; return; }
        deadStreak = 0;
        alive++;
        aliveUrls.push(String(src.url));
        if (!announced) {
          announced = true;
          const k = String(sv.id).toLowerCase();
          const tgt = findTarget();
          const isTgt = !!(tgt && String(tgt.id).toLowerCase() === k);
          const isPref = !!S.prefId && k === String(S.prefId).toLowerCase();
          if ((isTgt || isPref) && !S.selectedAnnounced && !S.manifestSelId) {
            announceServer(sv.id, sv.name, true);
          } else {
            announceServer(sv.id, sv.name, false);
          }
        }
        reportSource(sv, src);
      });
    }).then(function () {
      if (alive > 0 && S.verifiedOrder.indexOf(String(sv.id)) < 0) S.verifiedOrder.push(String(sv.id));
      // per-provider VERIFIED = distinct alive urls is session me (union-safe)
      if (!S.verifiedUrls[String(sv.id)]) S.verifiedUrls[String(sv.id)] = {};
      aliveUrls.forEach(function (u) { S.verifiedUrls[String(sv.id)][u] = true; });
      S.verifiedCount[String(sv.id)] = Object.keys(S.verifiedUrls[String(sv.id)]).length;
      S.sourceCount[String(sv.id)] = Math.max(S.sourceCount[String(sv.id)] || 0, S.verifiedCount[String(sv.id)]);
      return alive;
    });
  }

  // ------------------------------------------------------------------
  // PASSIVE HOOKS — app ki apni API calls se imdb_id + q tokens + responses,
  // aur manifest (.m3u8/.mpd) capture (attribution by known-source host).
  // ------------------------------------------------------------------
  function noteImdb(str) {
    const m = String(str || '').match(/tt\d{6,10}/);
    if (m && !S.imdbId) { S.imdbId = m[0]; return true; }
    return false;
  }
  function captureApiPayload(txt) {
    // kisi bhi captured /api response ko decrypt karke servers/sources merge
    let o = null;
    try { o = JSON.parse(txt); } catch (_) { return false; }
    const tok = o && (o._hash || o.hash);
    if (!tok || typeof tok !== 'string') return false;
    if (!S.apiMode) return false;
    try {
      aesDecryptToken(tok).then(function (plain) {
        const d = JSON.parse(plain);
        delete d._req_ts; delete d._req_salt;
        if (Array.isArray(d.servers)) mergeServerList(d.servers);
        if (Array.isArray(d.sources)) mergeSourceList(d.sources);
        if (d._req_ts === undefined && d.servers === undefined && d.sources === undefined) return;
      }).catch(function () {});
      return true;
    } catch (_) { return false; }
  }
  function mergeServerList(list) {
    let grew = false;
    list.forEach(function (s) {
      if (s.isDisable === true) return;
      if (s.status && s.status !== 'online') return;
      if (Array.isArray(s.types) && s.types.length && S.title && s.types.indexOf(S.title.type) < 0) return;
      const id = String(s.scraper || s.id || s.name || '');
      if (!id) return;
      if (!S.serversById[id.toLowerCase()]) {
        S.serversById[id.toLowerCase()] = true;
        S.servers.push({ id: id, name: String(s.name || id), position: Number(s.position || 0), quality: String(s.quality || ''), country: String(s.country || '') });
        grew = true;
      }
    });
    S.servers.sort(function (a, b) { return a.position - b.position; });
    if (grew && S.enumDone) S.catchUps = 0;   // naye servers -> catch-up pass phir chalega
    if (grew) cacheSave();
  }
  function mergeSourceList(list) {
    // App ki apni captured sources — ab VERIFY+announce path se (v1.1):
    // provider group karke verifyProviderSources ko do (announce+media wahi
    // se, warna onServer missing rehta tha aur count inconsistent dikhta tha)
    const byProv = {};
    (list || []).forEach(function (x) {
      if (!x || !x.url) return;
      const prov = String(x.provider || (String(x.id || '').split('-')[0]) || '');
      if (!prov) return;
      const norm = {
        url: String(x.url),
        label: String(x.label || x.quality || ''),
        type: String(x.type || '').toLowerCase(),
        isEmbed: x.isEmbed === true || String(x.type || '').toLowerCase() === 'embed'
      };
      (byProv[prov] = byProv[prov] || []).push(norm);
    });
    Object.keys(byProv).forEach(function (prov) {
      let found = null;
      S.servers.forEach(function (s2) { if (s2.id === prov) found = s2; });
      if (!found) {
        found = { id: prov, name: prov.charAt(0).toUpperCase() + prov.slice(1), position: 999, quality: '', country: '' };
        S.servers.push(found);
        S.servers.sort(function (a, b) { return a.position - b.position; });
        S.serversById[prov.toLowerCase()] = true;
      }
      try {
        const h = hostOf(byProv[prov][0].url);
        if (h) S.currentUrlHosts[found.id] = h;
      } catch (_) {}
      if (S.verifyFlight[found.id]) return;   // isi provider ka verify chal raha hai
      S.verifyFlight[found.id] = true;
      verifyProviderSources(found, byProv[prov]).then(function () {
        S.verifyFlight[found.id] = false;
        cacheSave();
      }).catch(function () { S.verifyFlight[found.id] = false; });
    });
  }
  function hookNetwork() {
    if (S.hooksOn) return;
    S.hooksOn = true;
    try {
      const of = window.fetch;
      window.fetch = function (u, o) {
        try {
          const su = String((u && u.url) || u || '');
          if (su.indexOf('/api/') >= 0) {
            noteImdb(su);
            const resp = of.apply(this, arguments);
            resp.then(function (r) {
              try {
                const cl = r.clone();
                cl.text().then(function (t) { captureApiPayload(t); }).catch(function () {});
              } catch (_) {}
            }).catch(function () {});
          } else if (/\.m3u8|\.mpd|master\./i.test(su)) {
            manifestSeen(su);
          }
        } catch (_) {}
        return of.apply(this, arguments);
      };
      const oo = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (m, u) {
        try {
          const su = String(u || '');
          if (/\.m3u8|\.mpd|master\./i.test(su)) manifestSeen(su);
          if (su.indexOf('/api/') >= 0) {
            noteImdb(su);
            this.addEventListener('load', function () {
              try { captureApiPayload(this.responseText); } catch (_) {}
            });
          }
        } catch (_) {}
        return oo.apply(this, arguments);
      };
    } catch (_) {}
  }
  function manifestSeen(url) {
    S.manifestSeen = true;
    // URL se provider attribution: jis provider ke kisi source ka host/path match
    let best = null;
    S.servers.forEach(function (sv) {
      const host = S.currentUrlHosts[String(sv.id)];
      if (!host) return;
      try { if (String(url).indexOf(host) >= 0 && (!best || String(sv.id).length < String(best.id).length)) best = sv; } catch (_) {}
    });
    // AUTHORITATIVE: jo actually play ho raha hai wahi selected — default
    // selection ko OVERRIDE karta hai (Kotlin activeServer update hota hai)
    if (best && S.manifestSelId !== best.id) {
      S.manifestSelId = best.id;
      announceServer(best.id, best.name, true);
    }
  }

  // ------------------------------------------------------------------
  // CHIP DOM SCAN (v1.1: debug-only) — nxsha chips React-side truncate karta
  // hai ("hguider | ..."). Pehle ye names announce hote the — bina media ke
  // tappable server ban jate the ("stream not available"). Ab SIRF flag.
  // ------------------------------------------------------------------
  function scanChipNames() {
    if (S.scanTries >= 3 || S.chipsFound) return;
    S.scanTries = (S.scanTries || 0) + 1;
    try {
      const btns = Array.prototype.slice.call(document.querySelectorAll('button'));
      let found = 0;
      btns.forEach(function (b) {
        if (found >= 24) return;
        const t = String(b.textContent || '').trim();
        if (!t || t.length > 40) return;
        const lower = t.toLowerCase();
        if (lower === 'download' || lower === 'auto next' || lower === 'episodes' || lower === 'speed' || lower === 'subtitles' || lower === 'fullscreen') return;
        if (t.indexOf('...') < 0 && t.indexOf('|') < 0 && !/\[multi/i.test(t)) return;
        found++;
      });
      if (found > 0) S.chipsFound = true;
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // CACHE UNION (localStorage) — sirf server names + source labels yaad;
  // stream URLs signed/expiring hote hain, unhe kabhi cache nahi karte.
  // ------------------------------------------------------------------
  var CACHE_KEY = 'nxsha:svcache:v1';
  function cacheMap() {
    try {
      const ls = window.localStorage;
      if (!ls || typeof ls.getItem !== 'function') return null;
      const raw = ls.getItem(CACHE_KEY);
      const m = raw ? JSON.parse(raw) : null;
      return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
    } catch (_) { return null; }
  }
  function cacheKey() {
    try {
      const p = String(location.pathname || '');
      if (p && p.length > 1) return 'p:' + p;
    } catch (_) {}
    const t = S.title || {};
    if (t && t.tmdbId) return 't:' + (t.type || '') + ':' + t.tmdbId + ':' + (t.season || '') + ':' + (t.episode || '');
    return '';
  }
  function cacheLoad(key, maxAgeMs) {
    if (!key) return [];
    const m = cacheMap();
    const e = m ? m[key] : null;
    if (!e || !Array.isArray(e.list)) return [];
    if (maxAgeMs && e.t && (Date.now() - e.t > maxAgeMs)) return [];
    return e.list.filter(function (r) { return r && r[0] && r[1]; });
  }
  function cacheSave() {
    const key = cacheKey();
    if (!key || !S.servers.length) return;
    const m = cacheMap();
    if (!m) return;
    const now = Date.now();
    const seen = {};
    const list = [];
    function addRow(id, name, cnt) {
      const k = String(id || '').toLowerCase();
      if (!k || seen[k]) return;
      seen[k] = true;
      list.push([String(id), String(name || id), String(cnt || 0)]);
    }
    S.servers.forEach(function (sv) { addRow(sv.id, sv.name, S.sourceCount[sv.id] || 0); });
    cacheLoad(key, 0).forEach(function (r) { addRow(r[0], r[1], r[2]); });
    cacheLoad('_g', 0).forEach(function (r) { addRow(r[0], r[1], r[2]); });
    if (list.length > 60) list.length = 60;
    m[key] = { t: now, list: list };
    const gm = {};
    cacheLoad('_g', 0).forEach(function (r) { gm[String(r[0]).toLowerCase()] = r; });
    list.forEach(function (r) { if (String(r[0]).indexOf('chip-') !== 0) gm[String(r[0]).toLowerCase()] = r; });
    m._g = { t: now, list: Object.keys(gm).map(function (k) { return gm[k]; }) };
    try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(m)); } catch (_) {}
    S.savedCount = list.length;
  }
  function applyCachedHints() {
    // v1.1: cache ab SIRF HINT — announce NAHI. Hint ka matlab: "is provider
    // ne kabhi sources diye the" -> catch-up usse zyada attempts dega. Server
    // dialog me tabhi dikhega jab is session me VERIFIED media mile.
    if (S.cacheTried) return;
    S.cacheTried = true;
    const DAY = 24 * 3600 * 1000;
    const cached = cacheLoad(cacheKey(), 14 * DAY).concat(cacheLoad('_g', 30 * DAY));
    if (!cached.length) return;
    cached.forEach(function (r) {
      const id = String(r[0]);
      const k = id.toLowerCase();
      const cnt = Number(r[2]) || 0;
      if (cnt > 0) S.hintCnt[id] = cnt;
      if (!S.serversById[k]) {
        S.serversById[k] = true;
        S.servers.push({ id: id, name: String(r[1]), position: 800, quality: '', country: '' });
      }
    });
    S.servers.sort(function (a, b) { return a.position - b.position; });
    cacheSave();
  }

  // ------------------------------------------------------------------
  // ENUMERATION — apne API calls se (page click NAHI). Order: target ->
  // pref -> position. Concurrency 2, per-provider retry catch-up me.
  // ------------------------------------------------------------------
  function mergeNormalizedServers(list) {
    let grew = false;
    list.forEach(function (sv) {
      const k = String(sv.id).toLowerCase();
      if (!k || S.serversById[k]) return;
      S.serversById[k] = true;
      S.servers.push(sv);
      grew = true;
    });
    S.servers.sort(function (a, b) { return a.position - b.position; });
    if (grew && S.savedCount < S.servers.length) cacheSave();
  }
  function enumOrder() {
    const tgt = findTarget();
    const order = S.servers.slice(0);
    order.sort(function (a, b) { return a.position - b.position; });
    if (tgt) {
      const rest = order.filter(function (sv) { return sv !== tgt; });
      order.length = 0;
      order.push(tgt);
      rest.forEach(function (sv) { order.push(sv); });
    } else if (S.prefId) {
      const pref = order.filter(function (sv) { return String(sv.id).toLowerCase() === S.prefId; });
      if (pref.length) {
        const rest = order.filter(function (sv) { return String(sv.id).toLowerCase() !== S.prefId; });
        order.length = 0;
        pref.forEach(function (sv) { order.push(sv); });
        rest.forEach(function (sv) { order.push(sv); });
      }
    }
    return order;
  }
  function drainList(list, limit, worker) {
    // chhoti concurrency (2) — server ko flood nahi karna
    return new Promise(function (resolve) {
      let i = 0;
      let active = 0;
      let done = false;
      function next() {
        if (done) return;
        while (active < limit && i < list.length) {
          const item = list[i++];
          active++;
          Promise.resolve().then(function () { return worker(item); }).catch(function () {}).then(function () {
            active--;
            next();
          });
        }
        if (active === 0 && i >= list.length) { done = true; resolve(); }
      }
      next();
    });
  }
  function fetchProviderSources(sv) {
    const k = String(sv.id).toLowerCase();
    S.triedIds[k] = true;
    S.attempts[k] = (S.attempts[k] || 0) + 1;
    return apiSources(sv.id).then(function (srcs) {
      const idx = S.failedIds.indexOf(sv.id);
      if (idx >= 0) S.failedIds.splice(idx, 1);
      if (!srcs.length) { S.sourceCount[sv.id] = 0; return 0; }   // khali — koi announce nahi
      return verifyProviderSources(sv, srcs);
    }).catch(function () {
      if (S.failedIds.indexOf(sv.id) < 0) S.failedIds.push(sv.id);
      return 0;
    });
  }
  function startEnumeration() {
    if (S.enumFlight || S.enumDone || !S.apiMode || !S.title) return;
    S.enumFlight = true;
    S.enumFlightAt = S.ticks;
    S.enumTries++;
    apiServers().then(function (list) {
      mergeNormalizedServers(list);
      if (!S.servers.length) throw new Error('empty-list');
      const tgt = findTarget();
      if (tgt) {
        // TARGET fast path: target ka verify+report SABSE PEHLE (baaki background)
        return drainList([tgt], 1, fetchProviderSources).then(function () {
          S.targetHit = true;
          S.enumFlight = false;
          S.enumDone = true;
          if (S.foundAnyStream) cacheSave();
          const rest = enumOrder().filter(function (sv) { return sv !== tgt; });
          return drainList(rest, 2, fetchProviderSources).then(function () { cacheSave(); });
        });
      }
      return drainList(enumOrder(), 2, fetchProviderSources).then(function () {
        S.enumFlight = false;
        S.enumDone = true;
        // default selected = position-order me pehla VERIFIED provider
        // (manifest attribution isko override kar deta hai — authoritative)
        if (!S.selectedAnnounced && !S.manifestSelId) {
          const first = S.servers.filter(function (sv) { return (S.verifiedCount[sv.id] || 0) > 0; })[0];
          if (first) announceServer(first.id, first.name, true);
        }
        if (S.foundAnyStream) cacheSave();
      });
    }).catch(function () {
      // TRANSIENT fail — 3 attempts backoff+jitter se, uske baad hints
      S.enumFlight = false;
      S.enumFails++;
      if (S.enumTries < 3) { S.retryAt = S.ticks + 2 + Math.floor(Math.random() * 3); return; }
      S.enumDone = true;
      applyCachedHints();   // hint-only — catch-up in providers ko refetch karega
      cacheSave();
    });
  }
  function hungEnumeration() {
    S.enumFlight = false;
    S.enumFails++;
    if (S.enumTries >= 3) { S.enumDone = true; applyCachedHints(); }
    else S.retryAt = S.ticks + 2;
  }
  function catchUpTick() {
    // UNION+RETRY core: per-provider 4 attempts (cache-hint par 6). nxsha
    // backend per-request variable hai — ek call me 0, agli me sources.
    if (!S.apiMode || !S.enumDone || S.enumFlight || !S.title) return;
    if (S.catchUps >= 4 || S.ticks < S.catchUpAt) return;
    const miss = [];
    S.servers.forEach(function (sv) {
      const k = String(sv.id).toLowerCase();
      const att = S.attempts[k] || 0;
      const cap = (Number(S.hintCnt[sv.id] || 0) > 0) ? 6 : 4;
      const failed = S.triedIds[k] && S.failedIds.indexOf(sv.id) >= 0;
      const verified = (S.verifiedCount[sv.id] || 0) > 0;
      if (verified && !failed) return;   // done — re-verify nahi
      // untried / failed / tried-but-0-sources (backend variable!) — cap tak retry
      if (att < cap) miss.push(sv);
    });
    if (!miss.length) return;
    S.catchUps++;
    S.catchUpAt = S.ticks + 3 + Math.floor(Math.random() * 3);
    S.failedIds = [];
    drainList(miss, 2, fetchProviderSources).then(function () { cacheSave(); });
  }

  // ------------------------------------------------------------------
  // MAIN TICK — Kotlin har ~600ms call karta hai. Idempotent state machine.
  // ------------------------------------------------------------------
  function tick(targetServer) {
    if (typeof targetServer === 'string' && targetServer && !S.target) S.target = targetServer;
    S.ticks++;
    hookNetwork();
    if (!S.prefId) S.prefId = readPref();
    if (!S.title) return;

    // enum hang watchdog — flight 12 tick me na lauta to fail maano
    if (S.enumFlight && S.enumFlightAt && S.ticks - S.enumFlightAt >= 12) hungEnumeration();

    if (!S.enumFlight && !S.enumDone && S.apiMode && S.ticks >= S.retryAt) startEnumeration();

    // enum ke baad mile providers (app ki apni API calls se) ya fail hue — catch-up
    catchUpTick();

    // fallbacks: API mar gaya ya WebCrypto nahi — chips scan (debug-only)
    if (!S.target && (S.apiMode === false || (S.enumDone && (S.enumFails >= 3 || !S.foundAnyStream)))) {
      scanChipNames();
    }
    if (!S.cacheTried && (S.enumDone || (S.apiMode === false && (S.ticks >= 10 || S.chipsFound)))) {
      applyCachedHints();
    }
    if (S.servers.length && S.servers.length > S.savedCount &&
        (S.enumDone || S.chipsFound || S.ticks >= 15)) {
      cacheSave();
    }
    // default selected (enum ke dauran koi target/pref select nahi hua to):
    // position-order me pehla VERIFIED provider
    if (!S.selectedAnnounced && !S.manifestSelId && S.verifiedOrder.length >= 1 &&
        (S.enumDone || S.verifiedOrder.length >= 1)) {
      const first = S.servers.filter(function (sv) { return (S.verifiedCount[sv.id] || 0) > 0; })[0];
      if (first) announceServer(first.id, first.name, true);
    }
  }

  // ------------------------------------------------------------------
  // DEBUG + INIT
  // ------------------------------------------------------------------
  function debugJson() {
    return JSON.stringify({
      v: '1.1-NX', title: S.title, imdb: S.imdbId, target: S.target, targetHit: S.targetHit,
      apiMode: S.apiMode, subtle: subtleSupport(), tries: S.enumTries, fails: S.enumFails,
      enumDone: S.enumDone, catchUps: S.catchUps, cached: S.savedCount, chips: S.chipsFound || false,
      manifest: S.manifestSeen, servers: S.servers.length,
      sources: Object.keys(S.sourceCount).reduce(function (a, k) { return a + (S.sourceCount[k] || 0); }, 0),
      verified: Object.keys(S.verifiedCount).reduce(function (a, k) { return a + (S.verifiedCount[k] || 0); }, 0),
      media: Object.keys(S.sentMedia).length,
      perServer: S.servers.map(function (sv) { return sv.id + ':' + (S.sourceCount[sv.id] || 0) + 'v' + (S.verifiedCount[sv.id] || 0); })
    });
  }
  window.__SiteResolver = { tick: tick };
  window.__NxshaEngine = {
    tick: tick,
    debug: debugJson,
    state: S,
    _md5: md5bytes,
    _evp: evpKey,
    _enc: aesEncryptJson,
    _dec: aesDecryptToken,
    apiServers: apiServers,
    apiSources: apiSources
  };
})();
