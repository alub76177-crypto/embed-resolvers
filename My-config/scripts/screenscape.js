/**
 * Screenscape Advanced Resolver v1.1-SS  (providers: web.screenscape.fun, screenscape.me)
 * =======================================================================================
 * vidbolt/vidcore ke Kotlin contract par FULL standalone engine:
 *   Kotlin -> JS : __SiteResolver.tick(targetServer)   (har ~600ms)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, selected)
 *                  AndroidBridge.onMedia(url, type, label [, headersJson])
 *                  AndroidBridge.onStreamHosts(csv)     (v1.1 Kotlin patch; yahan
 *                                                        DECLARATION JAAN-BOOJH KAR
 *                                                        OFF hai — neeche note)
 *   Debug        : __ScreenscapeEngine.debug()
 *
 * File me koi dollar character nahi — Kotlin raw-string template safe.
 *
 * ------------------------------------------------------------------
 * REAL-PAGE EVIDENCE (screenshot, 18 Dec 2026) — EMBED PAGE KE SERVERS
 * MAIN-APP CONFIG SE ALAG HAIN:
 *   Sealx [Multi-Lang], CAT [Hindi], 1xC [Multi-Lang], MSBOX [Multi-Lang],
 *   Pulsar, HBOX [Multi-Lang], Viduki [Multi-Lang], Elite [Hindi], Scape,
 *   Mune [Multi-Lang], FOGS [Hindi], ALS   (12+ rows, "SERVERS" modal)
 * v1.0 ne main-app ke servers.json labels guess kiye the -> L1 endpoint
 * guesses fail hue -> sirf Kotlin sniffer ka "Default" bacha. v1.1 fix:
 *
 *   L1  API fetch — EMBED names se endpoints (/api/servses/<slug>) +
 *       TEMPLATE-LEARNING: page ki APNI api call dekh kar exact URL
 *       template (path + query + method + body) seekhta hai aur har
 *       server ke naam substitute karke replay karta hai.
 *   L2  Passive — saari api responses (koi bhi URL) stream-ish text par
 *       deep-parse; CDN m3u8/mp4 fetches sirf NAMED owner ke saath
 *       (clickOwner/uiName) — generic "Screenscape" report nahi (warna
 *       wahi Default-dup problem).
 *   L5  CLICK-CYCLE (naya, sabse bharosemand) — UI rows text-match se
 *       dhoondo (known labels + generic clickable), har row ke liye:
 *       ANNOUNCE onServer(selected=true) -> CLICK -> 1.9s wait. Kotlin ka
 *       WebView-wide sniffer har server ki stream ko USI announced naam
 *       ke under pakad leta hai (cross-origin iframe players bhi — jaise
 *       nxsha "Scape"). Isliye onStreamHosts declaration OFF hai: agar
 *       host declare karte to sniffer filter un-declared CDN hosts ke
 *       streams DROP kar deta.
 *   L4  Reload catch-up (late injection) — sessionStorage loop-guard.
 *
 * NOTE: engine apne hook se sirf NAMED captures report karta hai. Page ka
 * auto-play stream (pehla server) waise hi Kotlin sniffer me "Default"
 * ke roop me pehle se aata hai — engine use bhi named cycle se cover
 * kar leta hai (pehla row = default selected).
 */
(function () {
  'use strict';
  if (window.__SCREENSCAPE_RESOLVER__) return;
  window.__SCREENSCAPE_RESOLVER__ = true;

  // ORIGINAL JSON.parse — hooks install se PEHLE capture (internal parses
  // hooked parser se na guzren)
  var ORIG_PARSE = JSON.parse;

  var S = {
    ticks: 0,
    target: '',
    targetHit: false,
    selectedAnnounced: false,
    apiKicked: false,
    apiDeadline: 0,
    l1Queue: null,
    l1Cur: null,
    apiObs: [],              // page ki api calls: {path, query, method, body}
    templates: [],           // learned: {pre, post, query, method, body}
    templatesBuilt: false,
    templatesLearning: false,
    templateOk: false,
    cycleStarted: false,
    cycleIdx: 0,
    rows: null,              // [{name, el}]
    toggleTried: 0,
    clickOwner: '',
    uiName: '',
    videoScans: 0,
    captures: {},            // base -> cap
    captureOrder: [],
    reportedBases: {},
    reportedNames: {},       // name-lower -> true
    serverStatus: {},
    ownFetch: false,
    reloadArmed: false,
    reloadDone: false,
    finalAnnounced: false,
    lastError: '',
    ownUrls: {},             // engine ke apne fetch URLs (per-URL guard — global
                             // ownFetch race karta hai: page ke responses jo
                             // L1 chain ke dauran aate hain wo skip ho jate the)
    embedHit: false
  };
  var CAP_MAX = 16;
  var API_BUDGET_MS = 6500;
  var CYCLE_AT_TICK = 9;
  var LEARN_AT_TICK = 4;
  var CLICK_WAIT_MS = 1900;

  // EMBED PAGE ke servers (screenshot se) — label + API slug guess
  var EMBED_SERVERS = [
    { name: 'Sealx',  slug: 'sealx' },
    { name: 'CAT',    slug: 'cat' },
    { name: '1xC',    slug: '1xc' },
    { name: 'MSBOX',  slug: 'msbox' },
    { name: 'Pulsar', slug: 'pulsar' },
    { name: 'HBOX',   slug: 'hbox' },
    { name: 'Viduki', slug: 'viduki' },
    { name: 'Elite',  slug: 'elite' },
    { name: 'Scape',  slug: 'scape' },
    { name: 'Mune',   slug: 'mune' },
    { name: 'FOGS',   slug: 'fogs' },
    { name: 'ALS',    slug: 'als' }
  ];
  // MAIN-APP config (github.com/Anshu78780/json -> servers.json) — secondary
  var CONFIG_SERVERS = [
    { name: 'Strings',      endpoint: '/api/servses/strings' },
    { name: 'Starter',      endpoint: '/api/servses/mirror/nf' },
    { name: 'Starter Plus', endpoint: '/api/servses/mirror/hs' },
    { name: 'Starter Pro',  endpoint: '/api/servses/mirror/pv' },
    { name: 'Vidlink',      endpoint: '/api/servses/flix' },
    { name: 'Prism',        endpoint: '/api/servses/primevids' },
    { name: 'AsiaCloud',    endpoint: '/api/servses/asiacloud' },
    { name: 'Hindicast',    endpoint: '/api/servses/hindicast' }
  ];
  var KNOWN_LOWER = {};
  EMBED_SERVERS.forEach(function (s) { KNOWN_LOWER[s.name.toLowerCase()] = s.name; });
  CONFIG_SERVERS.forEach(function (s) { KNOWN_LOWER[s.name.toLowerCase()] = s.name; });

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
  function uniqueName(nm) {
    if (!S.usedNames) S.usedNames = {};
    if (!S.usedNames[nm]) { S.usedNames[nm] = 1; return nm; }
    var n = S.usedNames[nm] + 1;
    S.usedNames[nm] = n;
    return nm + ' ' + n;
  }
  function slugify(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  // ------------------------------------------------------------------
  // STREAM URL EXTRACTOR — koi JSON shape, koi depth
  // ------------------------------------------------------------------
  function isEmbedPage(u) {
    var s = String(u || '') + '/';
    return /\/embed(\?|\/)|\/player(\?|\/)|\/(watch|play)(\?|\/)|\/e\/[a-z0-9]/i.test(s) &&
      !/\.(m3u8|mp4)(\?|\b)/i.test(u);
  }
  function looksStreamish(u) {
    return /\.m3u8(\?|\b)/i.test(u) || /\.mp4(\?|\b)/i.test(u) || (/m3u8|\.mp4/i.test(u) && /^https?:/i.test(u));
  }
  var KEY_FIELDS = { url: 1, link: 1, src: 1, stream: 1, file: 1, source: 1, playlist: 1, path: 1, play: 1, m3u8: 1, video: 1, href: 1 };
  function walkStreams(node, out, depth) {
    if (out.found >= 8 || depth > 9 || node == null) return;
    if (typeof node === 'string') {
      var s = node.trim();
      if (!s || s.length > 2500) return;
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
        out.list.push({ url: u, mp4: /\.mp4(\?|\b)/i.test(u) });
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
          if (isEmbedPage(v)) continue;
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
    out.list.sort(function (a, b) { return (a.mp4 ? 1 : 0) - (b.mp4 ? 1 : 0); });
    return out.list;
  }

  // ------------------------------------------------------------------
  // CAPTURE + REPORT — named-only
  // ------------------------------------------------------------------
  function collapseWs(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }
  function captureStream(url, ownerName, cfgId) {
    var base = baseOf(url);
    if (!base || !ownerName) return;            // bina naam kuch report nahi
    var cur = S.captures[base];
    if (cur) { cur.ts = Date.now(); return; }
    if (S.captureOrder.length >= CAP_MAX) return;
    var nmLower = String(ownerName).toLowerCase();
    // per-owner: pehla hi hls rakho (variant playlists skip), mp4 alag
    for (var i = 0; i < S.captureOrder.length; i++) {
      var c0 = S.captures[S.captureOrder[i]];
      if (c0 && c0.name.toLowerCase() === nmLower && !c0.mp4 && !/\.mp4(\?|\b)/i.test(url)) return;
    }
    cur = {
      base: base, url: url,
      mp4: /\.mp4(\?|\b)/i.test(url),
      name: uniqueName(String(ownerName)),
      cfgId: cfgId || '',
      ts: Date.now()
    };
    S.captures[base] = cur;
    S.captureOrder.push(base);
    if (!S.reportedNames[cur.name.toLowerCase()]) S.reportedNames[cur.name.toLowerCase()] = true;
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
    try { br.onServer('ss-' + cap.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), cap.name, sel === true); } catch (_) {}
    var hdrs = null;
    try {
      hdrs = JSON.stringify({
        'Referer': String((window.location && window.location.href) || ''),
        'Origin': String((window.location && window.location.origin) || '')
      });
    } catch (_) { hdrs = null; }
    var type = cap.mp4 ? 'mp4' : 'hls';
    var sent = false;
    try { if (hdrs) { br.onMedia(cap.url, type, cap.name, hdrs); sent = true; } } catch (_) { sent = false; }
    if (!sent) { try { br.onMedia(cap.url, type, cap.name); } catch (_) {} }
    if (cap.cfgId) S.serverStatus[cap.cfgId] = 'reported';
  }
  function announceServer(name, selected) {
    var br = bridge();
    if (!br || !name) return;
    if (!S.reportedNames[String(name).toLowerCase()]) S.reportedNames[String(name).toLowerCase()] = true;
    try { br.onServer('ss-' + String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, selected === true); } catch (_) {}
  }
  function isTargetName(nm) {
    if (!S.target) return false;
    var t = String(S.target).toLowerCase();
    var n = String(nm || '').toLowerCase();
    return n === t || n.indexOf(t) === 0 || t.indexOf(n) === 0;
  }

  // ------------------------------------------------------------------
  // HOOKS — page ki saari api calls record + stream-ish bodies parse
  // ------------------------------------------------------------------
  function matchNameInUrl(u) {
    try {
      var segs = String(u).split('?')[0].split('/');
      for (var i = 0; i < segs.length; i++) {
        var seg = decodeURIComponent(segs[i] || '').toLowerCase();
        if (KNOWN_LOWER[seg]) return KNOWN_LOWER[seg];
      }
    } catch (_) {}
    return '';
  }
  function recordApi(urlStr, method, body) {
    try {
      if (S.ownFetch) return;                  // engine ke apne calls skip
      var u = String(urlStr || '');
      if (u.indexOf('/api/') < 0 && u.indexOf('/servses') < 0) return;
      var path = u.split('?')[0];
      // relative banado (warna template pre me origin double ho jata hai)
      try {
        var org = (window.location && window.location.origin) || '';
        if (org && path.indexOf(org) === 0) path = path.slice(org.length) || '/';
      } catch (_) {}
      var query = u.split('?')[1] || '';
      S.apiObs.push({ path: path, query: query, method: (method || 'GET').toUpperCase(), body: body ? String(body).slice(0, 600) : '' });
      if (S.apiObs.length > 14) S.apiObs.shift();
    } catch (_) {}
  }
  function ownerForBody(u) {
    var own = matchNameInUrl(u);
    if (own) return own;
    if (String(u).indexOf('/api/servses/') >= 0) {
      var ep = String(u).split('/api/servses/')[1].split('?')[0];
      if (ep) return ep.charAt(0).toUpperCase() + ep.slice(1);
    }
    return S.clickOwner || S.uiName || '';
  }
  function onResponseBody(u, bodyText) {
    try {
      var su = String(u || '');
      if (S.ownUrls && S.ownUrls[baseOf(su)]) return;   // engine ka apna response
      var head = String(bodyText || '').slice(0, 4000);
      if (head.indexOf('m3u8') < 0 && head.indexOf('.mp4') < 0 && head.indexOf('/api/servses/') < 0) return;
      var data = null;
      try { data = ORIG_PARSE(bodyText); } catch (_) { data = null; }
      if (!data) return;
      var list = extractStreams(data);
      var own = ownerForBody(su);
      if (!own) return;                       // named-only
      for (var i = 0; i < list.length; i++) captureStream(list[i].url, own, null);
    } catch (_) {}
  }
  function onNetUrl(u, fromXhr) {
    try {
      var su = String(u || '');
      if (S.ownFetch) return;                  // engine ke apne calls — capture nahi
      recordApi(su, fromXhr ? 'GET' : 'GET', '');
      if (S.clickOwner && looksStreamish(su) && !isEmbedPage(su) && /^https?:/i.test(su)) {
        captureStream(su, S.clickOwner, null);
      } else if (!S.clickOwner && S.uiName && looksStreamish(su) && !isEmbedPage(su) && /^https?:/i.test(su)) {
        captureStream(su, S.uiName, null);    // DOM-detected current server
      }
    } catch (_) {}
  }
  function installHooks() {
    try {
      var _fetch = window.fetch;
      window.fetch = function (u, o) {
        try {
          var su = String((u && u.url) || u || '');
          if (!S.ownFetch) { recordApi(su, (o && o.method) || 'GET', o && o.body); onNetUrl(su, false); }
        } catch (_) {}
        var p = _fetch.apply(this, arguments);
        try {
          // HAMESHA attach — engine ke apne URLs onResponseBody ke andar
          // per-URL filter hote hain (global ownFetch guard page ke
          // responses ko L1-chain race me drop kar deta tha)
          var su2 = String((u && u.url) || u || '');
          p.then(function (r) {
            try {
              var tp = null;
              try { tp = r.clone().text(); } catch (_) { tp = null; }
              if (!tp) tp = r.text();
              tp.then(function (t) { onResponseBody(su2, t); }).catch(function () {});
            } catch (_) {}
          }).catch(function () {});
        } catch (_) {}
        return p;
      };
      var _open = XMLHttpRequest.prototype.open;
      var _send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (m, u) {
        try { this.__ssU = String(u || ''); this.__ssM = m; if (!S.ownFetch) { recordApi(String(u || ''), m); onNetUrl(String(u || ''), true); } } catch (_) {}
        return _open.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function (body) {
        var x = this;
        try {
          if (body && String(this.__ssU || '').indexOf('/api/') >= 0) recordApi(this.__ssU, this.__ssM, body);
        } catch (_) {}
        x.addEventListener('load', function () {
          try {
            var su = String(x.__ssU || '');
            if (su && !(S.ownUrls && S.ownUrls[baseOf(su)])) onResponseBody(su, x.responseText);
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
          if (!S.ownFetch && typeof text === 'string' && text.length < 150000) {
            if (text.indexOf('m3u8') >= 0 || text.indexOf('.mp4') >= 0) {
              if (out && typeof out === 'object') {
                var list = extractStreams(out);
                var own = S.clickOwner || S.uiName || '';
                if (own) for (var i = 0; i < list.length; i++) captureStream(list[i].url, own, null);
              }
            }
          }
        } catch (_) {}
        return out;
      };
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // TEMPLATE LEARNING — page ki apni api call se exact pattern
  // ------------------------------------------------------------------
  function buildTemplates() {
    if (S.templatesBuilt) return;
    S.templatesBuilt = true;
    for (var i = 0; i < S.apiObs.length && S.templates.length < 3; i++) {
      var ob = S.apiObs[i];
      var segs = ob.path.split('/');
      for (var j = 0; j < segs.length; j++) {
        var segL = decodeURIComponent(segs[j] || '').toLowerCase();
        if (KNOWN_LOWER[segL]) {
          S.templates.push({
            pre: segs.slice(0, j).join('/'),
            post: segs.slice(j + 1).join('/'),
            query: ob.query,
            method: ob.method,
            body: ob.body
          });
          break;
        }
      }
    }
  }
  function templateUrls(t, server) {
    var origin = (window.location && window.location.origin) || '';
    var mid = t.pre ? t.pre + '/' : '';
    var tail = t.post ? '/' + t.post : '';
    var urls = [];
    var cands = [server.slug || slugify(server.name), server.name, String(server.name).toLowerCase()];
    for (var i = 0; i < cands.length; i++) {
      if (!cands[i]) continue;
      var u = origin + mid + encodeURIComponent(cands[i]) + tail + (t.query ? '?' + t.query : '');
      if (urls.indexOf(u) < 0) urls.push(u);
    }
    return urls;
  }

  // ------------------------------------------------------------------
  // L1 — API fetch (templates first, phir standard endpoints), budget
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
  function fetchText(url, opts, cb) {
    S.ownFetch = true;
    try { if (S.ownUrls) S.ownUrls[baseOf(url)] = true; } catch (_) {}
    var done = false;
    var fin = function (txt) {
      S.ownFetch = false;
      try { if (S.ownUrls) delete S.ownUrls[baseOf(url)]; } catch (_) {}
      if (!done) { done = true; cb(txt); }
    };
    try {
      window.fetch(url, {
        method: (opts && opts.method) || 'GET',
        credentials: 'include',
        headers: { 'Accept': 'application/json, text/plain, */*' },
        body: (opts && opts.body) || undefined
      }).then(function (r) {
        if (!r || !r.ok) { fin(null); return; }
        return r.text().then(function (t) { fin(t); }).catch(function () { fin(null); });
      }).catch(function () { fin(null); });
    } catch (_) {
      S.ownFetch = false;
      try {
        var x = new XMLHttpRequest();
        x.open((opts && opts.method) || 'GET', url, true);
        x.withCredentials = true;
        x.timeout = 6000;
        x.onload = function () { fin(x.status >= 200 && x.status < 300 ? x.responseText : null); };
        x.onerror = function () { fin(null); };
        x.ontimeout = function () { fin(null); };
        x.send((opts && opts.body) || null);
      } catch (e2) { fin(null); }
    }
    setTimeout(function () { fin(null); }, 6000);
  }
  function handleApiBody(t, cfg, reqUrl, method, body) {
    var data = null;
    try { data = ORIG_PARSE(t); } catch (_) { data = null; }
    if (!data) {
      var head = String(t || '').slice(0, 400);
      if (head.indexOf('#EXTM3U') >= 0 || /\.m3u8/i.test(head)) {
        var u = reqUrl || '';
        if (/^https?:/i.test(u)) captureStream(u, cfg.name, cfg.id);
        return true;
      }
      return false;
    }
    var list = extractStreams(data);
    if (!list.length) return false;
    captureStream(list[0].url, cfg.name, cfg.id);
    return true;
  }
  function allServers() {
    var out = [];
    EMBED_SERVERS.forEach(function (s) { out.push({ id: 'e-' + slugify(s.name), name: s.name, slug: s.slug, endpoint: '/api/servses/' + s.slug }); });
    CONFIG_SERVERS.forEach(function (s) { out.push({ id: 'c-' + slugify(s.name), name: s.name, slug: slugify(s.name), endpoint: s.endpoint }); });
    return out;
  }
  function buildL1Queue() {
    S.apiDeadline = Date.now() + API_BUDGET_MS;
    var queue = [];
    var servers = allServers();
    // 1) learned templates (agar page ki call pehle se dikhi hai)
    if (S.templates.length) {
      var tItems = templateQueueItems(servers);
      for (var qi = 0; qi < tItems.length; qi++) queue.push(tItems[qi]);
    }
    // 2) standard endpoint guesses — EMBED names pehle
    var vars = paramVariants();
    for (var i = 0; i < servers.length; i++) {
      var c = servers[i];
      if (S.serverStatus[c.id]) continue;
      var nVar = isTv() ? 2 : 1;
      for (var v = 0; v < nVar; v++) {
        queue.push({ cfg: c, url: window.location.origin + c.endpoint + '?' + vars[v], method: 'GET', body: '', kind: 'std' });
      }
    }
    S.l1Queue = queue;
    processQueue();
  }
  function templateQueueItems(servers) {
    var items = [];
    for (var ti = 0; ti < S.templates.length; ti++) {
      var t = S.templates[ti];
      for (var si = 0; si < servers.length; si++) {
        var sv = servers[si];
        if (S.serverStatus[sv.id]) continue;
        var urls = templateUrls(t, sv);
        if (urls.length) items.push({ cfg: sv, url: urls[0], method: t.method, body: t.body, kind: 'tpl' });
      }
    }
    return items;
  }
  function processQueue() {
    if (!S.l1Queue) return;
    for (;;) {
      var item = S.l1Queue.shift();
      if (!item) { S.l1Queue = null; S.l1Cur = null; return; }
      if (S.serverStatus[item.cfg.id]) continue;              // already reported
      if (S.embedHit && String(item.cfg.id).charAt(0) === 'c') continue;  // embed chal gaya -> config endpoints bekaar
      if (Date.now() > S.apiDeadline) { S.l1Queue = null; S.l1Cur = null; return; }  // budget out
      S.l1Cur = item;
      var it = item;
      fetchText(item.url, { method: item.method, body: item.body }, function (t) {
        if (it) {
          if (t && handleApiBody(t, it.cfg, it.url, it.method, it.body)) {
            S.serverStatus[it.cfg.id] = 'reported';
            if (String(it.cfg.id).charAt(0) === 'e') S.embedHit = true;
          }
        }
        processQueue();
      });
      return;   // async — callback me next
    }
  }

  // ------------------------------------------------------------------
  // L5 — CLICK-CYCLE: rows dhoondo, ANNOUNCE(selected) -> CLICK -> wait
  // ------------------------------------------------------------------
  var STOP_WORDS = { play: 1, pause: 1, servers: 1, server: 1, close: 1, hd: 1, cc: 1, ep: 1, eps: 1, next: 1, prev: 1, more: 1, menu: 1, settings: 1, download: 1, share: 1, home: 1, search: 1, filter: 1, sort: 1, all: 1 };
  // "Sealx [Multi-Lang]" / "CAT [Hindi]" / "Pulsar" -> "Sealx" / "CAT" / "Pulsar"
  function parseRowText(t) {
    t = collapseWs(t);
    if (t.length < 2 || t.length > 40) return '';
    var badge = t.match(/\[[^\]]{2,14}\]/);
    var namePart = t;
    if (badge) {
      var idx = t.indexOf(badge[0]);
      namePart = collapseWs(t.slice(0, idx) + ' ' + t.slice(idx + badge[0].length));
      if (namePart.length < 2) return '';
    }
    if (namePart.length > 12) return '';
    if (/[^A-Za-z0-9x .-]/.test(namePart)) return '';   // har char allowed class me ho
    return namePart;
  }
  function knownRowName(txt) {
    var nm = parseRowText(txt);
    if (!nm) return '';
    var lower = nm.toLowerCase();
    if (KNOWN_LOWER[lower]) return KNOWN_LOWER[lower];
    return '';
  }
  function genericRowName(txt) {
    var nm = parseRowText(txt);
    if (!nm) return '';
    var t = nm.replace(/[ .-]/g, '');
    if (t.length < 2 || t.length > 12) return '';
    if (STOP_WORDS[String(nm).toLowerCase()]) return '';
    if (!/[A-Z]/.test(t) && !/[0-9]/.test(t)) return '';   // sab-lowercase words skip
    return nm;
  }
  function findRows() {
    var out = [];
    var seen = {};
    try {
      var doc = window.document;
      if (!doc || !doc.querySelectorAll) return out;
      var els = doc.querySelectorAll('button, [role="button"], [role="option"], [role="menuitem"], [role="tab"], li, a, div, span, p');
      for (var i = 0; i < els.length && out.length < 16; i++) {
        var el = els[i];
        var txt = collapseWs(el.textContent);
        if (!txt || txt.length > 40) continue;
        var nm = knownRowName(txt) || genericRowName(txt);
        if (!nm) continue;
        var key = nm.toLowerCase();
        if (seen[key]) continue;
        var target = el;
        try {
          var cl = el.closest ? el.closest('button,[role="button"],[role="option"],[role="menuitem"],[role="tab"],li,a') : null;
          if (cl) target = cl;
        } catch (_) {}
        seen[key] = true;
        out.push({ name: nm, el: target });
      }
    } catch (_) {}
    return out;
  }
  function tryToggleServersPanel() {
    try {
      var doc = window.document;
      if (!doc || !doc.querySelectorAll) return false;
      var els = doc.querySelectorAll('button, [role="button"], [class*="server" i], [aria-label*="server" i], [title*="server" i]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var txt = collapseWs(el.textContent || '');
        var lab = collapseWs((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || '');
        var cls = String(el.className || '');
        var core = txt.toLowerCase().replace(/\(\d+\)/g, '').trim();
        if (core === 'servers' || core === 'server' || /server/i.test(lab) || (/server/i.test(cls) && txt.length < 20)) {
          try { el.click(); } catch (_) {}
          return true;
        }
      }
    } catch (_) {}
    return false;
  }
  function detectUiSelected() {
    try {
      var doc = window.document;
      if (!doc || !doc.querySelectorAll) return '';
      var els = doc.querySelectorAll('[class*="active" i], [class*="selected" i], [class*="current" i], [aria-selected="true"]');
      for (var i = 0; i < els.length; i++) {
        var nm = knownRowName(els[i].textContent);
        if (nm) return nm;
      }
    } catch (_) {}
    return '';
  }
  function scanVideos() {
    try {
      var doc = window.document;
      if (!doc || !doc.querySelectorAll) return;
      var els = doc.querySelectorAll('video,source');
      var own = S.clickOwner || S.uiName || '';
      if (!own) return;
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var u = '';
        try { u = el.currentSrc || el.src || el.getAttribute('src') || ''; } catch (_) { u = ''; }
        if (u && looksStreamish(u) && !isEmbedPage(u)) captureStream(u, own, null);
      }
    } catch (_) {}
  }
  function kickCycle() {
    if (S.cycleStarted) return;
    S.rows = findRows();
    if (!S.rows.length && S.toggleTried < 2) {
      S.toggleTried++;
      tryToggleServersPanel();
      return;                                // agle tick par dobara
    }
    if (!S.rows.length) { S.cycleStarted = true; finalizeCycle(); return; }
    S.cycleStarted = true;
    // target pehle, phir baaki
    var rows = S.rows.slice();
    if (S.target) {
      rows.sort(function (a, b) {
        return (isTargetName(a.name) ? 0 : 1) - (isTargetName(b.name) ? 0 : 1);
      });
    }
    S.rows = rows;
    S.cycleIdx = 0;
    clickStep();
  }
  function clickStep() {
    if (S.cycleIdx >= S.rows.length) { finalizeCycle(); return; }
    var row = S.rows[S.cycleIdx++];
    var lower = row.name.toLowerCase();
    if (S.reportedNames[lower] && S.serverStatus['e-' + slugify(row.name)] === 'reported') {
      clickStep();                            // L1 ne de diya — click ki zaroorat nahi
      return;
    }
    // ANNOUNCE pehle (Kotlin activeServer isi naam par switch) — sniffer
    // ka catch isi naam ke under jayega
    announceServer(row.name, true);
    if (isTargetName(row.name)) S.targetHit = true;
    S.clickOwner = row.name;
    try { row.el.click(); } catch (_) {}
    setTimeout(function () {
      if (S.clickOwner === row.name) S.clickOwner = '';
      clickStep();
    }, CLICK_WAIT_MS);
  }
  function finalizeCycle() {
    if (S.finalAnnounced) return;
    S.finalAnnounced = true;
    S.clickOwner = '';
    // dialog ko pehle reported (stream mila) server par wapas le aao —
    // bina stream ke row announce NAHI (Kotlin dialog me tap->broken)
    var first = '';
    for (var i = 0; i < S.captureOrder.length; i++) {
      var c = S.captures[S.captureOrder[i]];
      if (c) { first = c.name; break; }
    }
    if (first) announceServer(first, true);
  }

  // ------------------------------------------------------------------
  // L4 — RELOAD CATCH-UP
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
            if (n.indexOf('/api/servses/') >= 0 || (n.indexOf('/api/') >= 0 && /server|source|stream|play/i.test(n))) { seen = true; break; }
          }
        } catch (_) {}
        if (!seen) return;
        var mark = null;
        try { mark = window.sessionStorage.getItem('screenscape:reloaded:v1'); } catch (_) {}
        if (mark === '1') { S.reloadDone = true; return; }
        try { window.sessionStorage.setItem('screenscape:reloaded:v1', '1'); } catch (_) {}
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
    if (!S.apiKicked && S.ticks >= 2) { S.apiKicked = true; buildL1Queue(); }
    // LATE template learning: page ki api call aksar tick 2 ke baad dikhti hai
    if (S.ticks >= LEARN_AT_TICK && S.apiObs.length && S.templates.length === 0 && !S.templatesLearning) {
      S.templatesLearning = true;
      buildTemplates();
      if (S.templates.length) {
        var servers = allServers();
        var items = templateQueueItems(servers);
        if (items.length) {
          if (S.l1Queue) S.l1Queue = items.concat(S.l1Queue);
          else if (!S.l1Cur) { S.l1Queue = items; processQueue(); }
        }
      }
    }
    // UI-selected detect + video src scan
    if (S.ticks % 3 === 0 && !S.uiName) S.uiName = detectUiSelected();
    if (S.ticks % 2 === 0) scanVideos();
    // click-cycle
    if (!S.cycleStarted && S.ticks >= CYCLE_AT_TICK) kickCycle();
    // panel baad me khula ho to ek retry
    if (S.cycleStarted && (!S.rows || !S.rows.length) && S.toggleTried < 3 && S.ticks % 4 === 0) {
      S.toggleTried = 3;
      var again = findRows();
      if (again.length) {
        S.rows = again;
        S.cycleIdx = 0;
        S.finalAnnounced = false;
        clickStep();
      }
    }
  }

  function debugJson() {
    var st = {};
    for (var k in S.serverStatus) st[k] = S.serverStatus[k];
    return JSON.stringify({
      v: '1.1-SS',
      href: String((window.location && window.location.href) || '').slice(0, 80),
      target: S.target, targetHit: S.targetHit,
      ticks: S.ticks,
      apiObs: S.apiObs.slice(-4).map(function (o) { return (o.method + ' ' + o.path + (o.query ? '?' + o.query.slice(0, 40) : '')).slice(0, 90); }),
      templates: S.templates.length,
      status: st,
      rows: (S.rows || []).map(function (r) { return r.name; }),
      cycleIdx: S.cycleIdx,
      uiName: S.uiName,
      reloadDone: S.reloadDone,
      captured: S.captureOrder.length,
      reported: (function () { var n = 0; for (var k in S.reportedBases) n++; return n; })(),
      list: S.captureOrder.map(function (b) {
        var c = S.captures[b];
        return c ? c.name : b;
      })
    });
  }

  window.__SiteResolver = { tick: tick };
  window.__ScreenscapeEngine = {
    tick: tick,
    debug: debugJson,
    state: S,
    _extract: extractStreams,
    _capture: captureStream,
    _findRows: findRows,
    _handleApiBody: handleApiBody
  };
})();
