/**
 * Screenscape Advanced Resolver v1.0-SS  (providers: web.screenscape.fun, screenscape.me)
 * =======================================================================================
 * vidbolt/vidcore ke Kotlin contract par FULL standalone engine:
 *   Kotlin -> JS : __SiteResolver.tick(targetServer)   (har ~600ms)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, selected)
 *                  AndroidBridge.onMedia(url, type, label [, headersJson])
 *                  AndroidBridge.onStreamHosts(csv)     (optional, v1.1 Kotlin patch)
 *   Debug        : __ScreenscapeEngine.debug()
 *
 * File me koi dollar character nahi — Kotlin raw-string template safe.
 *
 * ---------------------------------------------------------------
 * SCREENSCAPE KA MECHANISM (reverse-engineered, 18 Dec 2026):
 * ---------------------------------------------------------------
 *  1. ScreenScape ek multi-provider aggregator hai. Official config repo
 *     (github.com/Anshu78780/json -> servers.json) me SERVER LIST hai:
 *       loki        "Strings"      /api/servses/strings     (needsProxy)
 *       Scape       "Scape"        (embed: nxsha.screenscape.me/embed — iframe)
 *       mirror-nf   "Starter"      /api/servses/mirror/nf
 *       mirror-hs   "Starter Plus" /api/servses/mirror/hs
 *       mirror-pv   "Starter Pro"  /api/servses/mirror/pv
 *       flix        "Vidlink"      /api/servses/flix
 *       primevids   "Prism"        /api/servses/primevids
 *       asiacloud   "AsiaCloud"    /api/servses/asiacloud
 *       hindicast   "Hindicast"    /api/servses/hindicast
 *  2. Embed page (web.screenscape.fun/embed?tmdb=X&type=tv&s=S&e=E) ka SPA
 *     player SAME-ORIGIN /api/servses/<name> endpoints call karta hai aur
 *     response me direct stream links (m3u8/mp4) aate hain.
 *  3. SITE Cloudflare ke peeche hai — par ENGINE WebView ke ANDER chalta
 *     hai jahan challenge already pass ho chuka hota hai (page load ho
 *     chuka) — same-origin fetch credentials:'include' ke saath clearance
 *     cookies inherit karta hai. Isliye engine khud hi API call kar sakta
 *     hai; sandbox/curl se nahi hota (403), par app me hota hai.
 *  4. Response ka EXACT shape public nahi hai — isliye ye engine
 *     FORMAT-AGNOSTIC hai: JSON tree me kahin bhi m3u8/mp4 URL dhundta
 *     hai (nested, double-encoded JSON strings sab).
 *  5. Query params ke naam bhi verified nahi — engine 3 variants try karta
 *     hai (tmdb/type/s/e, tmdb/type/season/episode, id/type/s/e) + SELF-
 *     LEARNING: page ki APNI /api/servses/* call dekh kar exact params
 *     seekh leta hai aur unse dobara try karta hai.
 *  6. FALLBACK LAYER: agar API layer se < 2 server mile to page ke server
 *     selector buttons UI-click karta hai — page ka player stream CDN
 *     request karta hai, engine ka fetch/XHR hook wo m3u8/mp4 pakad leta
 *     hai (cross-origin CDN fetch bhi top-document ke hook se dikhta hai).
 *
 * LAYERS:
 *   L1  API fetch  (8 server endpoints, 3 param variants + learned params)
 *   L2  Passive    (JSON.parse + fetch/XHR hooks — page ki apni calls)
 *   L3  UI-click   (buttons cycle + hook capture)  [sirf L1+L2 < 2 ho to]
 *   L4  Reload     (late injection: page ka servses call ho chuka par
 *                   capture 0 -> ek reload, sessionStorage guard)
 *
 * NOTE: Scape server (nxsha.screenscape.me iframe) CROSS-ORIGIN hai — uske
 * inner streams top-document se NAHI dikhte; wo Kotlin ke WebView-wide
 * request-sniffer ko sniffer level par milte hain. Engine usko skip karta
 * hai (report karne par ExoPlayer embed page play nahi kar pata).
 */
(function () {
  'use strict';
  if (window.__SCREENSCAPE_RESOLVER__) return;
  window.__SCREENSCAPE_RESOLVER__ = true;

  // ORIGINAL JSON.parse — hooks install hone se PEHLE capture (engine ke
  // internal parses hooked parser se na guzren, warna passive-capture
  // generic naam se pehle ghus jata hai aur dedupe owner-name ko rok deta)
  var ORIG_PARSE = JSON.parse;

  var S = {
    ticks: 0,
    target: '',
    targetHit: false,
    selectedAnnounced: false,
    apiKicked: false,
    apiDone: false,
    learnDone: false,
    clickKicked: false,
    clicksLeft: 0,
    clickOwner: '',
    captures: {},            // base -> cap
    captureOrder: [],
    reportedBases: {},
    serverConfigs: [],       // {id, name, endpoint} (config se)
    serverStatus: {},        // id -> done/failed
    ownFetch: false,         // engine ke apne fetch chal rahe hain
    seenServses: null,       // {path, query, method, body} page ki apni call se
    reloadArmed: false,
    reloadDone: false,
    declaredHosts: {},
    lastError: ''
  };
  var CAP_MAX = 14;
  var SERVERS_FALLBACK = [
    { id: 'loki',      name: 'Strings',      endpoint: '/api/servses/strings' },
    { id: 'mirror-nf', name: 'Starter',      endpoint: '/api/servses/mirror/nf' },
    { id: 'mirror-hs', name: 'Starter Plus', endpoint: '/api/servses/mirror/hs' },
    { id: 'mirror-pv', name: 'Starter Pro',  endpoint: '/api/servses/mirror/pv' },
    { id: 'flix',      name: 'Vidlink',      endpoint: '/api/servses/flix' },
    { id: 'primevids', name: 'Prism',        endpoint: '/api/servses/primevids' },
    { id: 'asiacloud', name: 'AsiaCloud',    endpoint: '/api/servses/asiacloud' },
    { id: 'hindicast', name: 'Hindicast',    endpoint: '/api/servses/hindicast' }
  ];
  var CONFIG_URL = 'https://raw.githubusercontent.com/Anshu78780/json/main/servers.json';
  var CONFIG_CACHE_KEY = 'screenscape:config:v1';
  var RELOAD_MARK = 'screenscape:reloaded:v1';
  var CLICK_AT_TICK = 12;     // L1+L2 kam nikle to L3 start
  var LEARN_AT_TICK = 7;      // learned params se retry

  function bridge() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.onMedia === 'function') return window.AndroidBridge;
      if (window.__ResolveBridge && typeof window.__ResolveBridge.onMedia === 'function') return window.__ResolveBridge;
    } catch (_) {}
    return null;
  }
  function hostOf(u) {
    try { return String(u).split('/')[2] || ''; } catch (_) { return ''; }
  }
  function baseOf(u) {
    try { return String(u).split('?')[0]; } catch (_) { return String(u); }
  }
  function absUrl(u) {
    var s = String(u || '').trim();
    if (/^https?:/i.test(s)) return s;
    if (s.indexOf('//') === 0) return 'https:' + s;
    try {
      if (window.location && window.location.origin && s.charAt(0) === '/') return window.location.origin + s;
    } catch (_) {}
    return '';
  }
  function q(name) {
    try {
      var m = String(window.location.search || '').match(new RegExp('[?&]' + name + '=([^&]+)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (_) { return ''; }
  }
  function isTv() {
    var t = (q('type') || q('mediaType') || 'tv').toLowerCase();
    return t.indexOf('tv') >= 0 || t.indexOf('serie') >= 0;
  }

  // ------------------------------------------------------------------
  // UNIQUE NAMES + SERVER ID
  // ------------------------------------------------------------------
  function uniqueName(nm) {
    if (!S.usedNames) S.usedNames = {};
    if (!S.usedNames[nm]) { S.usedNames[nm] = 1; return nm; }
    var n = S.usedNames[nm] + 1;
    S.usedNames[nm] = n;
    return nm + ' ' + n;
  }
  function serverIdFor(cfg) {
    return 'ss-' + String(cfg.id || cfg.name || 'srv').toLowerCase().replace(/[^a-z0-9-]/g, '');
  }

  // ------------------------------------------------------------------
  // STREAM HOST DECLARATION — Kotlin intercept filter (optional)
  // ------------------------------------------------------------------
  function declareHost(host) {
    if (!host) return;
    var reg = host.split('.').slice(-2).join('.');
    if (!S.declaredHosts[reg]) {
      S.declaredHosts[reg] = true;
      pushStreamHosts();
    }
  }
  function pushStreamHosts() {
    var br = bridge();
    if (!br || typeof br.onStreamHosts !== 'function') return;
    var arr = [];
    for (var k in S.declaredHosts) arr.push(k);
    if (arr.length) { try { br.onStreamHosts(arr.join(',')); } catch (_) {} }
  }

  // ------------------------------------------------------------------
  // UNIVERSAL STREAM EXTRACTOR — koi bhi JSON shape, koi bhi depth.
  // Strings me m3u8/mp4 (direct ya relative) + double-encoded JSON.
  // Embed/player PAGE urls skip (ExoPlayer unhe play nahi kar sakta).
  // ------------------------------------------------------------------
  function isEmbedPage(u) {
    var s = String(u || '') + '/';   // trailing slash -> dollar-anchor ki zaroorat nahi
    return /\/embed(\?|\/)|\/player(\?|\/)|\/(watch|play)(\?|\/)|\/e\/[a-z0-9]/i.test(s) &&
      !/\.(m3u8|mp4)(\?|\b)/i.test(u);
  }
  function looksStreamish(u) {
    return /\.m3u8(\?|\b)/i.test(u) || /\.mp4(\?|\b)/i.test(u) || /m3u8|\.mp4/i.test(u) && /^https?:/i.test(u);
  }
  var KEY_FIELDS = { url: 1, link: 1, src: 1, stream: 1, file: 1, source: 1, playlist: 1, path: 1, play: 1, m3u8: 1, video: 1, href: 1 };
  function walkStreams(node, out, depth) {
    if (out.found >= 8 || depth > 9 || node == null) return;
    if (typeof node === 'string') {
      var s = node.trim();
      if (!s || s.length > 2500) return;
      // Double-encoded JSON string? Ek level aur kholo
      if (s.charAt(0) === '{' || s.charAt(0) === '[') {
        try {
          var inner = ORIG_PARSE(s);
          walkStreams(inner, out, depth + 1);
          return;
        } catch (_) {}
      }
      var u = absUrl(s);
      if (!u) return;
      if (looksStreamish(u) && !isEmbedPage(u)) {
        var isMp4 = /\.mp4(\?|\b)/i.test(u);
        out.list.push({ url: u, mp4: isMp4 });
        out.found++;
      }
      return;
    }
    if (typeof node === 'object') {
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walkStreams(node[i], out, depth + 1);
        return;
      }
      for (var k in node) {
        if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
        var v = node[k];
        if (typeof v === 'string') {
          var kl = k.toLowerCase();
          if (KEY_FIELDS[kl] || (looksStreamish(v) && !isEmbedPage(v))) {
            walkStreams(v, out, depth + 1);
            continue;
          }
          if (isEmbedPage(v)) continue;         // embed page url — skip
          // nested string with url-like content? cheap check
          if (v.indexOf('m3u8') >= 0 || v.indexOf('.mp4') >= 0) walkStreams(v, out, depth + 1);
        } else {
          walkStreams(v, out, depth + 1);
        }
      }
    }
  }
  function extractStreams(data) {
    var out = { list: [], found: 0 };
    try { walkStreams(data, out, 0); } catch (_) {}
    // m3u8 pehle, phir mp4 (master/media priority)
    out.list.sort(function (a, b) { return (a.mp4 ? 1 : 0) - (b.mp4 ? 1 : 0); });
    return out.list;
  }

  // ------------------------------------------------------------------
  // CAPTURE + REPORT (vidcore v1.1 contract — immediate, named)
  // ------------------------------------------------------------------
  function captureStream(url, ownerName, ownerCfg) {
    var base = baseOf(url);
    if (!base) return;
    var cur = S.captures[base];
    if (cur) {
      cur.latest = url;
      cur.ts = Date.now();
      return;
    }
    if (S.captureOrder.length >= CAP_MAX) return;
    cur = {
      base: base, url: url, latest: url,
      mp4: /\.mp4(\?|\b)/i.test(url),
      name: ownerName ? uniqueName(String(ownerName)) : uniqueName('Screenscape'),
      cfgId: ownerCfg ? ownerCfg.id : '',
      ts: Date.now()
    };
    S.captures[base] = cur;
    S.captureOrder.push(base);
    declareHost(hostOf(base));
    reportCap(cur);
  }
  function reportCap(cap) {
    var br = bridge();
    if (!br || S.reportedBases[cap.base]) return;
    S.reportedBases[cap.base] = true;
    var isTgt = S.target && isTargetName(cap.name);
    var sel = !S.selectedAnnounced && (!S.target || isTgt);
    if (sel) {
      S.selectedAnnounced = true;
      if (isTgt) S.targetHit = true;
    }
    var id = 'ss-' + cap.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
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
      if (hdrs) { br.onMedia(cap.url, type, cap.name, hdrs); sent = true; }
    } catch (_) { sent = false; }
    if (!sent) {
      try { br.onMedia(cap.url, type, cap.name); } catch (_) {}
    }
    if (cap.cfgId) S.serverStatus[cap.cfgId] = 'reported';
  }
  function isTargetName(nm) {
    if (!S.target) return false;
    var t = String(S.target).toLowerCase();
    var n = String(nm || '').toLowerCase();
    return n === t || n.indexOf(t) === 0 || t.indexOf(n) === 0;
  }

  // ------------------------------------------------------------------
  // HOOKS — fetch/XHR/JSON.parse (L2 passive + self-learning + L3 capture)
  // ------------------------------------------------------------------
  function recordServses(urlStr, method, body) {
    try {
      if (S.ownFetch) return false;              // engine ke apne calls skip
      var u = String(urlStr || '');
      if (u.indexOf('/api/servses/') < 0) return false;
      var ep = u.split('/api/servses/')[1].split('?')[0];
      S.seenServses = {
        endpoint: '/api/servses/' + ep,
        query: u.split('?')[1] || '',
        method: (method || 'GET').toUpperCase(),
        body: body ? String(body).slice(0, 800) : '',
        ts: Date.now()
      };
      return true;
    } catch (_) { return false; }
  }
  function onResponseBody(u, bodyText) {
    try {
      if (S.ownFetch) return;                          // apne calls skip
      var su = String(u || '');
      if (su.indexOf('/api/servses/') < 0) return;
      var owner = servsesOwner(su);
      var data = null;
      try { data = ORIG_PARSE(bodyText); } catch (_) { data = null; }
      if (!data) return;
      var list = extractStreams(data);
      for (var i = 0; i < list.length; i++) {
        captureStream(list[i].url, owner ? owner.name : null, owner);
      }
    } catch (_) {}
  }
  function servsesOwner(u) {
    var ep = String(u).split('/api/servses/')[1] || '';
    ep = ep.split('?')[0];
    var cfgs = S.serverConfigs.length ? S.serverConfigs : SERVERS_FALLBACK;
    for (var i = 0; i < cfgs.length; i++) {
      var c = cfgs[i];
      var cep = String(c.endpoint || '').split('/api/servses/')[1];
      if (cep === ep) return c;
    }
    return { id: ep, name: ep ? ep.charAt(0).toUpperCase() + ep.slice(1) : 'Screenscape', endpoint: '/api/servses/' + ep };
  }
  function onNetUrl(u, isXhr) {
    try {
      var su = String(u || '');
      if (recordServses(su, isXhr ? 'GET' : 'GET')) S.netSeen = true;
      // L3: button-click ke baad page ka CDN fetch pakdo
      if (S.clickOwner && looksStreamish(su) && !isEmbedPage(su) && /^https?:/i.test(su)) {
        var u2 = absUrl(su);
        if (u2) captureStream(u2, S.clickOwner, null);
      }
    } catch (_) {}
  }
  function installHooks() {
    try {
      var _fetch = window.fetch;
      window.fetch = function (u, o) {
        try {
          var su = String((u && u.url) || u || '');
          recordServses(su, (o && o.method) || 'GET', o && o.body);
          if (!S.ownFetch) onNetUrl(su, false);
        } catch (_) {}
        var p = _fetch.apply(this, arguments);
        try {
          if (!S.ownFetch) {
            var su2 = String((u && u.url) || u || '');
            if (su2.indexOf('/api/servses/') >= 0) {
              p.then(function (r) {
                try {
                  var tp = null;
                  try { tp = r.clone().text(); } catch (_) { tp = null; }   // clone fail -> direct text
                  if (!tp) tp = r.text();
                  tp.then(function (t) { onResponseBody(su2, t); }).catch(function () {});
                } catch (_) {}
              }).catch(function () {});
            }
          }
        } catch (_) {}
        return p;
      };
      var _open = XMLHttpRequest.prototype.open;
      var _send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (m, u) {
        try { this.__ssU = String(u || ''); this.__ssM = m; recordServses(String(u || ''), m); if (!S.ownFetch) onNetUrl(String(u || ''), true); } catch (_) {}
        return _open.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function (body) {
        var x = this;
        try {
          if (body && String(this.__ssU || '').indexOf('/api/servses/') >= 0) recordServses(this.__ssU, this.__ssM, body);
        } catch (_) {}
        x.addEventListener('load', function () {
          try {
            var su = String(x.__ssU || '');
            if (su.indexOf('/api/servses/') >= 0 && !S.ownFetch) onResponseBody(su, x.responseText);
          } catch (_) {}
        });
        return _send.apply(this, arguments);
      };
    } catch (_) {}
    try {
      var _parse = JSON.parse;
      JSON.parse = function (text) {
        var out = _parse.apply(this, arguments);
        try {
          if (!S.ownFetch && typeof text === 'string' && text.length < 120000) {
            // page ki apni stream-info parses (kisi bhi JSON me m3u8 ho)
            if (text.indexOf('m3u8') >= 0 || text.indexOf('.mp4') >= 0 || text.indexOf('/api/servses/') >= 0) {
              if (out && typeof out === 'object') {
                var list = extractStreams(out);
                for (var i = 0; i < list.length; i++) {
                  var own = null;
                  try {
                    if (list[i].url.indexOf('/api/') < 0) own = S.pageServerName || null;
                  } catch (_) {}
                  captureStream(list[i].url, own, null);
                }
              }
            }
          }
        } catch (_) {}
        return out;
      };
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // L1 — API FETCH: har server endpoint, 3 param variants
  // ------------------------------------------------------------------
  function paramVariants() {
    var tmdb = q('tmdb') || q('id') || q('idtmdb');
    var type = isTv() ? 'tv' : 'movie';
    var s = q('s') || q('season') || '1';
    var e = q('e') || q('episode') || '1';
    var out = [];
    if (isTv()) {
      out.push('tmdb=' + encodeURIComponent(tmdb) + '&type=' + type + '&s=' + encodeURIComponent(s) + '&e=' + encodeURIComponent(e));
      out.push('tmdb=' + encodeURIComponent(tmdb) + '&type=' + type + '&season=' + encodeURIComponent(s) + '&episode=' + encodeURIComponent(e));
    } else {
      out.push('tmdb=' + encodeURIComponent(tmdb) + '&type=' + type);
    }
    out.push('id=' + encodeURIComponent(tmdb) + '&type=' + type + (isTv() ? '&s=' + encodeURIComponent(s) + '&e=' + encodeURIComponent(e) : ''));
    return out;
  }
  function fetchText(url, cb) {
    S.ownFetch = true;
    var done = false;
    var fin = function (txt) {
      S.ownFetch = false;
      if (!done) { done = true; cb(txt); }
    };
    try {
      window.fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: { 'Accept': 'application/json, text/plain, */*' }
      }).then(function (r) {
        if (!r || !r.ok) { fin(null); return; }
        return r.text().then(function (t) { fin(t); }).catch(function () { fin(null); });
      }).catch(function () { fin(null); });
    } catch (_) {
      S.ownFetch = false;
      try {
        var x = new XMLHttpRequest();
        x.open('GET', url, true);
        x.withCredentials = true;
        x.timeout = 6000;
        x.onload = function () { fin(x.status >= 200 && x.status < 300 ? x.responseText : null); };
        x.onerror = function () { fin(null); };
        x.ontimeout = function () { fin(null); };
        x.send();
      } catch (e2) { fin(null); }
    }
    // 7s safety timeout
    setTimeout(function () { fin(null); }, 7000);
  }
  function tryServer(cfg, qi, attempts) {
    if (S.serverStatus[cfg.id] === 'reported' || S.serverStatus[cfg.id] === 'failed') return;
    var vars = paramVariants();
    if (qi >= vars.length) {
      // sab variants fail -> learned params se ek aur try
      if (S.seenServses && S.seenServses.query && !cfg.learnTried) {
        cfg.learnTried = true;
        var u2 = window.location.origin + cfg.endpoint + '?' + S.seenServses.query;
        fetchText(u2, function (t2) {
          if (t2 && handleApiBody(t2, cfg, u2)) { S.serverStatus[cfg.id] = 'reported'; }
          else { S.serverStatus[cfg.id] = 'failed'; }
          kickNext();
        });
        return;
      }
      S.serverStatus[cfg.id] = 'failed';
      kickNext();
      return;
    }
    var url = window.location.origin + cfg.endpoint + '?' + vars[qi];
    fetchText(url, function (t) {
      if (t && handleApiBody(t, cfg, url)) {
        S.serverStatus[cfg.id] = 'reported';
        kickNext();
      } else {
        tryServer(cfg, qi + 1, attempts);
      }
    });
  }
  function handleApiBody(t, cfg, reqUrl) {
    var data = null;
    try { data = ORIG_PARSE(t); } catch (_) { data = null; }
    if (!data) {
      // plain m3u8 text? -> khud ka requested URL hi stream hai
      var head = String(t || '').slice(0, 400);
      if (head.indexOf('#EXTM3U') >= 0 || /\.m3u8/i.test(head)) {
        var u = reqUrl || String(t).trim().split('\n')[0].trim();
        if (/^https?:/i.test(u)) captureStream(u, cfg.name, cfg);
        return true;
      }
      return false;
    }
    var list = extractStreams(data);
    if (!list.length) return false;
    captureStream(list[0].url, cfg.name, cfg);
    return true;
  }
  function kickNext() {
    var cfgs = S.serverConfigs.length ? S.serverConfigs : SERVERS_FALLBACK;
    for (var i = 0; i < cfgs.length; i++) {
      var st = S.serverStatus[cfgs[i].id];
      if (!st) { tryServer(cfgs[i], 0, 0); return; }
    }
    S.apiDone = true;
  }
  function kickApi() {
    if (S.apiKicked) return;
    S.apiKicked = true;
    // config refresh (24h cache) -> fail hone par hardcoded list
    try {
      var ls = window.localStorage;
      var cached = ls ? ls.getItem(CONFIG_CACHE_KEY) : null;
      if (cached) {
        var arr = null;
        try { arr = ORIG_PARSE(cached); } catch (_) { arr = null; }
        if (arr && arr.ts && Date.now() - arr.ts < 86400000 && arr.servers && arr.servers.length) {
          S.serverConfigs = arr.servers;
        }
      }
    } catch (_) {}
    fetchText(CONFIG_URL, function (t) {
      try {
        if (t) {
          var d = ORIG_PARSE(t);
          if (d && d.length) {
            S.serverConfigs = [];
            for (var i = 0; i < d.length; i++) {
              var s = d[i];
              if (!s || !s.endpoint || !s.name) continue;   // Scape (embed-only) skip
              if (String(s.endpoint).indexOf('/api/servses/') !== 0) continue;
              S.serverConfigs.push({ id: String(s.name || s.id || i).toLowerCase(), name: String(s.label || s.name), endpoint: String(s.endpoint) });
            }
            if (S.serverConfigs.length) {
              try {
                var ls2 = window.localStorage;
                if (ls2) ls2.setItem(CONFIG_CACHE_KEY, JSON.stringify({ ts: Date.now(), servers: S.serverConfigs }));
              } catch (_) {}
            }
          }
        }
      } catch (_) {}
      kickNext();
    });
  }

  // ------------------------------------------------------------------
  // L3 — UI-CLICK FALLBACK: server buttons cycle + hook capture
  // ------------------------------------------------------------------
  var STOP_WORDS = { play: 1, pause: 1, settings: 1, quality: 1, subtitles: 1, cc: 1, audio: 1, speed: 1, episode: 1, episodes: 1, season: 1, seasons: 1, close: 1, download: 1, share: 1, login: 1, search: 1 };
  function findServerButtons() {
    var out = [];
    try {
      var doc = window.document;
      if (!doc || !doc.querySelectorAll) return out;
      var sel = doc.querySelectorAll('[data-server], [data-id], [class*="server" i] button, [class*="server" i] [role="button"], button[class*="server" i], [class*="grid" i] > button, [class*="grid" i] > div, [class*="grid" i] > [role="button"]');
      for (var i = 0; i < sel.length && out.length < 12; i++) {
        var el = sel[i];
        var txt = String(el.textContent || '').trim().replace(/\s+/g, ' ');
        if (txt.length < 2 || txt.length > 35) continue;
        if (STOP_WORDS[txt.toLowerCase()]) continue;
        out.push({ el: el, name: txt });
      }
    } catch (_) {}
    return out;
  }
  function kickClicks() {
    if (S.clickKicked) return;
    S.clickKicked = true;
    var btns = findServerButtons();
    S.clicksLeft = btns;
    clickNext();
  }
  function clickNext() {
    if (!S.clicksLeft || !S.clicksLeft.length) { S.clickOwner = ''; return; }
    var b = S.clicksLeft.shift();
    S.clickOwner = b.name;
    try { b.el.click(); } catch (_) {}
    setTimeout(function () {
      if (S.clickOwner === b.name) S.clickOwner = '';
      clickNext();
    }, 1300);
  }

  // ------------------------------------------------------------------
  // L4 — RELOAD CATCH-UP (late injection)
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
            if ((ents[i].name || '').indexOf('/api/servses/') >= 0) { seen = true; break; }
          }
        } catch (_) {}
        if (!seen) return;
        var mark = null;
        try { mark = window.sessionStorage.getItem(RELOAD_MARK); } catch (_) {}
        if (mark === '1') { S.reloadDone = true; return; }
        try { window.sessionStorage.setItem(RELOAD_MARK, '1'); } catch (_) {}
        S.reloadDone = true;
        window.location.reload();
      } catch (_) {}
    }, 2600);
  }

  // ------------------------------------------------------------------
  // MAIN TICK
  // ------------------------------------------------------------------
  function tick(targetServer) {
    if (typeof targetServer === 'string' && targetServer && !S.target) S.target = targetServer;
    S.ticks++;
    if (S.ticks === 1) { installHooks(); armReload(); }
    if (!S.apiKicked && S.ticks >= 2) kickApi();
    // self-learn retry: page ki apni call se exact params
    if (!S.learnDone && S.ticks >= LEARN_AT_TICK && S.seenServses && S.seenServses.query) {
      S.learnDone = true;
      var cfgs = S.serverConfigs.length ? S.serverConfigs : SERVERS_FALLBACK;
      var anyFailed = false;
      for (var i = 0; i < cfgs.length; i++) {
        if (S.serverStatus[cfgs[i].id] === 'failed') { anyFailed = true; break; }
      }
      if (anyFailed) {
        for (var j = 0; j < cfgs.length; j++) {
          var c = cfgs[j];
          if (S.serverStatus[c.id] === 'failed' && !c.learnTried) {
            c.learnTried = true;
            (function (cc) {
              var u = window.location.origin + cc.endpoint + '?' + S.seenServses.query;
              fetchText(u, function (t) {
                if (t && handleApiBody(t, cc, u)) S.serverStatus[cc.id] = 'reported';
              });
            })(c);
          }
        }
      }
    }
    // L3 fallback
    if (!S.clickKicked && S.ticks >= CLICK_AT_TICK && reportedCount() < 2) kickClicks();
  }
  function reportedCount() {
    var n = 0;
    for (var k in S.reportedBases) n++;
    return n;
  }

  function debugJson() {
    var st = {};
    for (var k in S.serverStatus) st[k] = S.serverStatus[k];
    return JSON.stringify({
      v: '1.0-SS',
      href: String((window.location && window.location.href) || '').slice(0, 80),
      target: S.target, targetHit: S.targetHit,
      ticks: S.ticks, apiKicked: S.apiKicked, apiDone: S.apiDone,
      learned: S.seenServses ? (S.seenServses.endpoint + '?' + String(S.seenServses.query).slice(0, 60)) : null,
      servers: S.serverConfigs.length || SERVERS_FALLBACK.length,
      status: st,
      clicksKicked: S.clickKicked,
      reloadDone: S.reloadDone,
      captured: S.captureOrder.length,
      reported: reportedCount(),
      hosts: (function () { var a = []; for (var k in S.declaredHosts) a.push(k); return a; })(),
      list: S.captureOrder.map(function (b) {
        var c = S.captures[b];
        return c ? c.name + (S.reportedBases[b] ? 'r' : '') : b;
      })
    });
  }

  window.__SiteResolver = { tick: tick };
  window.__ScreenscapeEngine = {
    tick: tick,
    debug: debugJson,
    state: S,
    _extract: extractStreams,      // testing hooks
    _capture: captureStream,
    _handleApiBody: handleApiBody
  };
})();