/**
 * VidBolt Advanced Resolver v3.0  (provider: vidbolt.xyz)
 * ---------------------------------------------------------
 * Kotlin bridge contract (DynamicJsResolver / MultiResolverManager):
 *   AndroidBridge.onServer(id, name, isSelected)
 *   AndroidBridge.onMedia(url, type, serverLabel)   type: 'stream' | 'sub'
 *   __SiteResolver.tick(targetServer)               Kotlin 600ms poller se call hota hai
 *   __SiteResolver.prepareUrl(rawUrl)               optional
 *
 * FIXED BUGS vs purana JS:
 *   1. "Server switch kaam nahi karta"      -> purana JS player ke DOM buttons click
 *      karta tha, lekin vidbolt mobileSheets mode me buttons draw hi nahi karta
 *      (options postMessage 'mobile-panel' se bhejta hai). Ab hum OFFICIAL
 *      protocol + /api/resolve?...&prefer=<server> use karte hain.
 *   2. "Ek stream doosre par overwrite"     -> Kotlin putIfAbsent = pehli URL jeet
 *      jaati hai. Isliye JS pehle ACTIVELY-PLAYING server ko exact label ke saath
 *      announce karta hai (onServer selected=true), uske baad hi stream bhejta
 *      hai, aur har URL globally dedupe hota hai (kabhi 2 servers ko same URL
 *      nahi jaati — duplicate rows ban-na band).
 *   3. "Fail hona / random clicking"        -> koi random DOM clicking nahi.
 *      Chain: API enumeration -> player ka apna resolve hook -> __vbStream
 *      promise -> mobile-panel rows -> sirf tab (last resort) gear tap.
 *   4. Extensionless HLS (dracula proxy)    -> kind==='hls' par URL me ?vb=hls.m3u8
 *      append hota hai taki Kotlin ka .m3u8 filter + MIME HLS classify ho jaye.
 *   5. Wrong-server attribution             -> intercept race jeetne ke liye
 *      pehla onMedia hamesha sahi server ke naam se jaata hai; target-mode me
 *      target pehle resolve hota hai (default baad me, aur Kotlin use drop karta hai).
 *
 * Design notes:
 *   - Koi internal timer/polling NAHI — sirf Kotlin ka tick() loop state machine
 *     chalata hai (WebView destroy hone par koi pending timer nahi bachta).
 *   - Har bridge call try/catch me (bridge ho na ho crash nahi).
 *   - tick() idempotent hai — jitni baar bhi call ho, double-report nahi hoga.
 */
(function () {
  if (window.__VidboltLoaded) return;
  window.__VidboltLoaded = true;

  // ------------------------------------------------------------------
  // Bridge helpers — every call guarded, Kotlin side kabhi exception nahi dekhna chahiye
  // ------------------------------------------------------------------
  (function () {
  if (window.__VidboltLoaded) return;
  window.__VidboltLoaded = true;

  // ------------------------------------------------------------------
  // Bridge helpers — every call guarded, Kotlin side kabhi exception nahi dekhna chahiye
  // ------------------------------------------------------------------
  function bridge() {
    try { return (typeof AndroidBridge !== 'undefined') ? AndroidBridge : null; } catch (_) { return null; }
  }
  function sendServer(id, name, selected) {
    const b = bridge();
    if (!b || !id || !name) return;
    try { b.onServer(String(id), String(name), !!selected); } catch (_) {}
  }
  function sendMedia(url, type, label) {
    const b = bridge();
    if (!b || !url) return;
    try { b.onMedia(String(url), String(type || 'stream'), String(label || '')); } catch (_) {}
  }

  // ------------------------------------------------------------------
  // State (per WebView run — fresh window = fresh state)
  // ------------------------------------------------------------------
  const S = {
    ticks: 0,
    target: '',
    targetHit: false,
    baseUrl: (function () { try { return location.origin || ''; } catch (_) { return ''; } })(),
    servers: [],            // [{id, name, flag}]
    serversById: {},
    reportedServers: {},    // id -> true (onServer sirf ek baar)
    streamsSent: {},        // promoted url -> true (global stream dedupe)
    subsSent: {},           // sub url -> true
    title: null,            // __VB__.title
    tok: '',                // __vbTok
    hevc: -1,               // 1 capable / 0 not
    prefId: '',             // localStorage vb:prefs.server — player isi ko play karega
    activeId: '',
    activeName: '',
    activeAnnounced: false,
    enumStarted: false,
    enumDone: false,
    apiMode: true,
    hookedWins: [],
    msgListener: false,
    playerStreamTapped: false,
    panelRows: null,        // mobile-panel ke options (last received)
    panelTapAt: 0,
    switchTried: false,
    switchRetried: false,
    foundAnyStream: false
  };

  // ------------------------------------------------------------------
  // Frame access — same-origin (Kotlin wrapper vidbolt origin par base karta hai)
  // ------------------------------------------------------------------
  function getFrame() {
    try { return document.getElementById('vidbolt-player') || document.querySelector('iframe'); } catch (_) { return null; }
  }
  function getFrameWin() {
    const f = getFrame();
    try { return (f && f.contentWindow) || null; } catch (_) { return null; }
  }
  function getFrameDoc() {
    const f = getFrame();
    try { return (f && (f.contentDocument || (f.contentWindow && f.contentWindow.document))) || null; } catch (_) { return null; }
  }

  // ------------------------------------------------------------------
  // URL helpers
  // ------------------------------------------------------------------
  function promoteHls(url, kind) {
    let u = String(url || '');
    // vidbolt CDN: sub-variant playlist -> master
    if (/\/video\/\d+p\/index\.m3u8/i.test(u)) {
      u = u.replace(/\/video\/\d+p\/index\.m3u8/i, '/master.m3u8');
    } else if (/\/(tiles_|video_|track_)[^/]+\.m3u8/i.test(u)) {
      u = u.replace(/\/(tiles_|video_|track_)[^/]+\.m3u8/i, '/index.m3u8');
    }
    // Extensionless HLS (proxy.vidbolt.xyz/m/<token>): Kotlin ka filter + isHls
    // dono '.m3u8' string dhoondte hain — marker query param se classify ho jata hai.
    if (kind === 'hls' && !/\.(m3u8|mp4|mkv)(\?|$)/i.test(u)) {
      u += (u.indexOf('?') >= 0 ? '&' : '?') + 'vb=hls.m3u8';
    }
    return u;
  }
  function isNoiseUrl(u) {
    return !u || /^(blob:|data:|about:)/i.test(u) || /\/thumbs?\//i.test(u);
  }

  // ------------------------------------------------------------------
  // Server name/id helpers
  // ------------------------------------------------------------------
  function nameOf(id) {
    const s = S.serversById[String(id).toLowerCase()];
    if (s && s.name) return s.name;
    const t = String(id || '');
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
  }
  function matchesTarget(name, id) {
    if (!S.target) return false;
    const t = S.target.toLowerCase();
    const n = String(name || '').toLowerCase();
    const i = String(id || '').toLowerCase();
    return n === t || i === t || (t.length >= 4 && (n.indexOf(t) >= 0 || t.indexOf(n) >= 0 && n.length >= 4));
  }
  function findTargetServer() {
    for (let k = 0; k < S.servers.length; k++) {
      const sv = S.servers[k];
      if (matchesTarget(sv.name, sv.id)) return sv;
    }
    return null;
  }
  function mergeServer(id, name, flag) {
    const key = String(id || name).toLowerCase();
    if (!key || S.serversById[key]) return;
    const sv = { id: String(id || key).toLowerCase(), name: String(name || id), flag: flag || '' };
    S.serversById[key] = sv;
    S.servers.push(sv);
  }

  // ------------------------------------------------------------------
  // Quality / source selection
  // ------------------------------------------------------------------
  function normQ(q) { return String(q == null ? '' : q).toLowerCase().replace(/p$/, ''); }
  function pickPrimary(srcs, st) {
    const hls = srcs.filter(function (s) { return s.kind === 'hls'; });
    const pool = hls.length ? hls : srcs;
    const m = pool.filter(function (s) { return s.master; })[0];
    if (m) return m;
    const sq = st && st.startQuality != null ? normQ(st.startQuality) : '';
    if (sq) {
      const q = pool.filter(function (s) { return normQ(s.quality) === sq; })[0];
      if (q) return q;
    }
    return pool[0];
  }

  // ------------------------------------------------------------------
  // Reporting — ORDER IS EVERYTHING:
  //   onServer(selected=true)  -> Kotlin activeServer = yahi naam (intercept sahi jayega)
  //   onMedia(stream)          -> putIfAbsent is naam par sahi URL save karega
  // Rule: sirf EK selected announce — wo bhi PLAYER ke asli server ka (pref),
  //       warna intercept us stream ko galat naam par chipka dega.
  // ------------------------------------------------------------------
  function announceServer(id, name, selected) {
    const key = String(id || name).toLowerCase();
    if (!key) return;
    if (selected) {
      if (S.activeAnnounced) return;          // sirf pehla announce jeetta hai
      S.activeAnnounced = true;
      S.reportedServers[key] = true;
      sendServer(id, name, true);
      return;
    }
    if (!S.reportedServers[key]) {
      S.reportedServers[key] = true;
      sendServer(id, name, false);
    }
  }

  function reportStream(st, requestedId, preferred) {
    if (!st || typeof st !== 'object') return;
    const srcs = (Array.isArray(st.sources) ? st.sources : []).filter(function (s) { return s && s.url && !isNoiseUrl(s.url); });

    const actualId = st.server || requestedId || '';
    const actualName = nameOf(actualId) || requestedId || 'Server';
    if (matchesTarget(actualName, actualId)) S.targetHit = true;

    // 1) servers announce (selected sirf player-ke-barabar server ke liye;
    //    target mode me selected sirf TARGET khud ho to)
    announceServer(actualId, actualName, preferred ? (!S.target || matchesTarget(actualName, actualId)) : false);
    // 1b) fallback server (comet -> orion jaisa): requested ka naam bhi register karo
    if (requestedId && requestedId !== actualId) {
      announceServer(requestedId, nameOf(requestedId) || requestedId, false);
    }
    if (!srcs.length) return;                 // naam register ho gaya, stream nahi

    const primary = pickPrimary(srcs, st);
    let primaryUrl = promoteHls(primary.url, primary.kind);
    if (st.noReferrer) {
      primaryUrl += (primaryUrl.indexOf('?') >= 0 ? '&' : '?') + 'vb_nr=1';
    }

    // 2) primary stream — globally dedupe (same URL doosre server ko nahi jayegi).
    //    TARGET mode: non-target streams suppress (Kotlin bhi drop karta hai,
    //    aur intercept-poisoning ka risk bhi kam hota hai)
    const suppressMedia = S.target && !S.targetHit && !matchesTarget(actualName, actualId);
    if (!S.streamsSent[primaryUrl] && !suppressMedia) {
      S.streamsSent[primaryUrl] = true;
      S.foundAnyStream = true;
      sendMedia(primaryUrl, 'stream', actualName);
    }

    // 3) language variants (MP4 servers jaise Atlas: English/Hindi/Portuguese...)
    //    sirf DIFFERENT languages; har language ki BEST quality — cap 4
    if (srcs.length > 1 && !S.target) {
      const primaryLang = (primary.language || '').trim();
      const byLang = {};
      srcs.forEach(function (s) {
        const lang = (s.language || '').trim();
        if (!lang || lang === primaryLang) return;
        if (!byLang[lang]) byLang[lang] = [];
        byLang[lang].push(s);
      });
      const sq = st.startQuality != null ? normQ(st.startQuality) : '';
      let extras = 0;
      Object.keys(byLang).forEach(function (lang) {
        if (extras >= 4) return;
        const best = byLang[lang].filter(function (s) { return sq && normQ(s.quality) === sq; })[0] || byLang[lang][0];
        let u2 = promoteHls(best.url, best.kind);
        if (st.noReferrer) {
          u2 += (u2.indexOf('?') >= 0 ? '&' : '?') + 'vb_nr=1';
        }
        if (S.streamsSent[u2]) return;
        S.streamsSent[u2] = true;
        sendMedia(u2, 'stream', actualName + ' (' + lang + ')');
        extras++;
      });
    }

    // 4) subtitles (signed .srt/.vtt)
    (Array.isArray(st.subtitles) ? st.subtitles : []).forEach(function (sb) {
      if (!sb || !sb.url || isNoiseUrl(sb.url) || S.subsSent[sb.url]) return;
      S.subsSent[sb.url] = true;
      sendMedia(sb.url, 'sub', actualName + '|' + (sb.label || sb.lang || 'Subtitle'));
    });
  }

  // ------------------------------------------------------------------
  // API enumeration — /api/resolve?type=..&id=..[&season=..&episode=..]&prefer=<id>
  // Response: { stream: { server, sources[{url,kind,quality,language,master}],
  //                       subtitles[{url,label,lang}], noReferrer, startQuality, freshUntil } }
  // ------------------------------------------------------------------
  function detectHevc() {
    try {
      const M = window.ManagedMediaSource || window.MediaSource;
      const v = document.createElement('video');
      const ok = function (t) {
        const c = 'video/mp4; codecs="' + t + '.1.6.L120.90"';
        return (M && M.isTypeSupported) ? M.isTypeSupported(c) : v.canPlayType(c) !== '';
      };
      return (ok('hvc1') && ok('hev1')) ? 1 : 0;
    } catch (_) { return 1; }
  }
  function buildQuery(title) {
    const p = [];
    const order = ['type', 'id', 'idType', 'season', 'episode'];
    order.forEach(function (k) {
      const v = title && title[k];
      if (v !== undefined && v !== null && v !== '') p.push(k + '=' + encodeURIComponent(String(v)));
    });
    if (S.hevc === 0) p.push('hevc=0');
    return p.join('&');
  }
  function apiResolve(q) {
    const headers = { 'Accept': 'application/json' };
    if (S.tok) headers['x-vb-token'] = S.tok;
    return fetch(S.baseUrl + '/api/resolve?' + q, { headers: headers, credentials: 'include' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
  }

  function startEnumeration() {
    if (S.enumStarted || !S.title || !S.apiMode) return;
    S.enumStarted = true;
    const q = buildQuery(S.title);

    // TARGET MODE: target ko pehle resolve karo — uska onMedia sabse pehle
    // jaata hai aur Kotlin ke putIfAbsent race ko jeet jaata hai.
    // DISCOVERY: localStorage pref resolve karo — player bhi ISI ko play karta
    // hai (uska apna query me prefer=pref hota hai), isliye "active" wahi hai.
    const targetSv = findTargetServer();
    const prefId = targetSv ? targetSv.id : S.prefId;
    const firstQ = prefId ? (q + '&prefer=' + encodeURIComponent(prefId)) : q;

    apiResolve(firstQ).then(function (res) {
      const st = res && res.stream;
      if (st && st.server) {
        S.activeId = st.server;
        S.activeName = nameOf(st.server);
      }
      // preferred=true => Kotlin activeServer isi naam par set hoga
      reportStream(st, prefId, true);

      if (S.target) {
        // target mil gaya -> fast path (Kotlin target ke alawa sab drop karta hai)
        // nahi mila -> baaki servers ke NAAM register karo (dialog me dikhen)
        if (S.targetHit) { S.enumDone = true; return; }
      }

      Promise.all(S.servers.map(function (sv) {
        if (sv.id === S.activeId) return Promise.resolve();
        return apiResolve(q + '&prefer=' + encodeURIComponent(sv.id))
          .then(function (r2) { reportStream(r2 && r2.stream, sv.id, false); })
          .catch(function () { announceServer(sv.id, sv.name, false); });
      })).then(function () { S.enumDone = true; })
        .catch(function () { S.enumDone = true; });
    }).catch(function () {
      // API wrapper se fail (403/CF) — jo server names __VB__ se pata hain unhe
      // announce kar do (dialog me dikhen; stream on-demand resolve hoga),
      // phir hooks + mobile-panel fallback dekhte hain
      S.apiMode = false;
      S.servers.forEach(function (sv) { announceServer(sv.id, sv.name, false); });
      S.enumDone = true;
    });
  }

  // ------------------------------------------------------------------
  // Player's own data taps (same-origin): __VB__ / __vbTok / __vbStream / prefs
  // ------------------------------------------------------------------
  function readVbConfig(iw) {
    try {
      const vb = (iw && iw.__VB__) || (!getFrame() && window.__VB__) || null;
      if (vb) {
        if (vb.title && !S.title) S.title = vb.title;
        (Array.isArray(vb.servers) ? vb.servers : []).forEach(function (sv) {
          if (sv && sv.id) mergeServer(sv.id, sv.name || sv.id, sv.flag);
        });
        const o = vb.options || {};
        if (o.hevc === 0) S.hevc = 0;
      }
    } catch (_) {}
    if (!S.title && !getFrame()) {
      try { if (window.__VB__ && window.__VB__.title) S.title = window.__VB__.title; } catch (_) {}
    }
    try { if (iw && typeof iw.__vbTok === 'string' && iw.__vbTok) S.tok = iw.__vbTok; } catch (_) {}
    try { if (iw && typeof iw.__vbHevc === 'number') S.hevc = iw.__vbHevc; } catch (_) {}
    if (S.hevc === -1) S.hevc = detectHevc();
    try {
      if (iw && iw.localStorage && !S.prefId) {
        const prefs = JSON.parse(iw.localStorage.getItem('vb:prefs') || '{}');
        if (prefs && prefs.server) S.prefId = String(prefs.server);
      }
    } catch (_) {}
    // Pref announce: player apne query me prefer=<pref> bhejta hai, matlab YEHI
    // play karega — pehle active announce karo taki intercept isi naam par jaye.
    if (S.prefId && !S.target && !S.activeAnnounced) {
      announceServer(S.prefId, nameOf(S.prefId), true);
    }
    // config aane ke baad unknown target bhi servers me merge ho jaye
    if (S.target && !findTargetServer()) {
      mergeServer(S.target, S.target.charAt(0).toUpperCase() + S.target.slice(1), '');
    }
  }

  function ensurePlayerStreamTap(iw) {
    if (!iw || S.playerStreamTapped) return;
    try {
      // Player ka apna resolve promise — enumeration ke result jaisa hi hota hai.
      // Enumeration ke pehle report karne se ordering bigad jaati hai, isliye
      // ye SIRF LAST RESORT hai (API mode fail ho jaye tab).
      if (iw.__vbStream && typeof iw.__vbStream.then === 'function') {
        S.playerStreamTapped = true;
        iw.__vbStream.then(function (st) {
          if (!st) return;
          if (S.apiMode && !S.enumDone) return;   // enumeration already covered it
          reportStream(st, st && st.server, !S.target);
        }, function () {});
      }
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // Frame network hooks — player ka /api/resolve + hls.js XHR manifests + subs
  // ------------------------------------------------------------------
  function onFrameText(url, txt) {
    if (!txt || typeof txt !== 'string') return;
    // 1) resolve API JSON (player ka apna call — most authoritative)
    if ((/api\/resolve/.test(url) || txt.charAt(0) === '{') && txt.indexOf('"stream"') >= 0 && txt.indexOf('"sources"') >= 0) {
      try {
        const j = JSON.parse(txt);
        if (j && j.stream) {
          const st = j.stream;
          if (st.server) { S.activeId = st.server; S.activeName = nameOf(st.server); }
          reportStream(st, st.server, true);
          return;
        }
      } catch (_) {}
    }
    // 2) manifest / media — URL par khud, ya content #EXTM3U (extensionless proxy)
    if (url && !/api\/resolve/.test(url)) {
      const looksStream = /\.(m3u8|mp4|mkv)(\?|$)/i.test(url) || /^#EXTM3U/.test(txt);
      if (looksStream) {
        const kind = /\.mp4|\.mkv/i.test(url) ? 'mp4' : 'hls';
        const pu = promoteHls(url, kind);
        if (!S.streamsSent[pu]) {
          S.streamsSent[pu] = true;
          S.foundAnyStream = true;
          sendMedia(pu, 'stream', S.target || S.activeName || '');
        }
        return; // manifest content me relative URIs hote hain — URL hi kaafi hai
      }
      // 3) JSON/text me absolute stream URLs (kisi aur API ka response ho sakta hai)
      const urls = txt.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mkv)(?:\?[^\s"'\\<>]*)?/gi);
      if (urls && urls.length) {
        const label = S.target || S.activeName || '';
        urls.forEach(function (u) {
          const kind = /\.mp4|\.mkv/i.test(u) ? 'mp4' : 'hls';
          const pu = promoteHls(u, kind);
          if (!S.streamsSent[pu]) {
            S.streamsSent[pu] = true;
            S.foundAnyStream = true;
            sendMedia(pu, 'stream', label);
          }
        });
      }
    }
    // 4) subtitle files (thumbnails vtt ko chhod do)
    if (/\.(vtt|srt)(\?|$)/i.test(url) && !/thumbs?/i.test(url)) {
      if (!S.subsSent[url]) {
        S.subsSent[url] = true;
        sendMedia(url, 'sub', (S.target || S.activeName || 'Player') + '|Subtitle');
      }
    }
  }

  function hookFrame(iw) {
    if (!iw || S.hookedWins.indexOf(iw) >= 0) return;
    try { iw.__vbHooked; } catch (_) { return; }
    S.hookedWins.push(iw);
    try {
      const of = iw.fetch;
      if (typeof of === 'function') {
        iw.fetch = function () {
          const args = arguments;
          const p = of.apply(this, args);
          try {
            const u = typeof args[0] === 'string' ? args[0] : ((args[0] && args[0].url) || '');
            p.then(function (r) {
              try { r.clone().text().then(function (t) { onFrameText(u, t); }).catch(function () {}); } catch (_) {}
            }).catch(function () {});
          } catch (_) {}
          return p;
        };
      }
    } catch (_) {}
    try {
      const XO = iw.XMLHttpRequest;
      if (XO && XO.prototype && XO.prototype.open && XO.prototype.send) {
        const oOpen = XO.prototype.open, oSend = XO.prototype.send;
        XO.prototype.open = function (m, u) {
          try { this.__vbU = String(u || ''); } catch (_) {}
          return oOpen.apply(this, arguments);
        };
        XO.prototype.send = function () {
          try {
            this.addEventListener('load', function () {
              try {
                const rt = this.responseType;
                if (!rt || rt === 'text') onFrameText(this.__vbU || '', this.responseText || '');
                else if (rt === 'json' && this.response) onFrameText(this.__vbU || '', JSON.stringify(this.response));
              } catch (_) {}
            });
          } catch (_) {}
          return oSend.apply(this, arguments);
        };
      }
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // Official mobile-panel protocol (mobileSheets=true) — player options bhejta hai
  // ------------------------------------------------------------------
  function handleMobilePanel(d) {
    const rows = Array.isArray(d && d.options) ? d.options : [];
    if (!rows.length) return;
    S.panelRows = rows;
    rows.forEach(function (row) {
      if (!row || row.option !== 'server' || !row.value) return;
      mergeServer(row.value, row.label || row.value, '');
      announceServer(row.value, row.label || row.value, !!row.selected);
      if (row.selected) { S.activeId = row.value; S.activeName = row.label || row.value; }
    });
    // Agar API mode dead tha aur rows mil gayi — server names ab Kotlin ke paas hain
  }

  function ensureMessageListener() {
    if (S.msgListener) return;
    S.msgListener = true;
    window.addEventListener('message', function (ev) {
      const d = ev.data;
      if (typeof d === 'string') { onFrameText('', d); return; }
      if (!d || typeof d !== 'object') return;
      try {
        const okOrigin = !S.baseUrl || ev.origin === S.baseUrl || /vidbolt/.test(ev.origin);
        if (!okOrigin) return;
      } catch (_) { return; }
      if (d.type === 'mobile-panel') { handleMobilePanel(d); return; }
      if (d.type === 'ready') { ensurePlayerStreamTap(getFrameWin()); return; }
      // baaki events (play/pause/timeupdate) — ignore
    });
  }

  // ------------------------------------------------------------------
  // TARGET in-page switch (sirf fallback: API fail + hook fail) — OFFICIAL command
  // ------------------------------------------------------------------
  function findTargetRow() {
    if (!S.panelRows) return null;
    const t = S.target.toLowerCase();
    return S.panelRows.filter(function (r) {
      if (!r || r.option !== 'server') return false;
      const l = String(r.label || r.value || '').toLowerCase();
      return l === t || (t.length >= 4 && l.indexOf(t) >= 0);
    })[0] || null;
  }
  function tapGearInPlayer() {
    const iw = getFrameWin(), idoc = getFrameDoc();
    if (!iw || !idoc) return;
    const btns = Array.prototype.slice.call(idoc.querySelectorAll('button, [role="button"]'));
    const cand = btns.filter(function (b) {
      try {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top > (iw.innerHeight || 640) * 0.55 && r.left > (iw.innerWidth || 360) * 0.5;
      } catch (_) { return false; }
    });
    const el = cand.length ? cand[cand.length - 1] : btns[btns.length - 1];
    if (!el) return;
    ['pointerdown', 'pointerup', 'click'].forEach(function (t) {
      try { el.dispatchEvent(new iw.MouseEvent(t, { bubbles: true, cancelable: true, view: iw })); } catch (_) {}
    });
    try { el.click(); } catch (_) {}
    S.panelTapAt = Date.now();
  }
  function tryInPageSwitch() {
    if (!S.target || S.targetHit) return;
    const row = findTargetRow();
    if (!row) {
      if (!S.switchTried) { S.switchTried = true; tapGearInPlayer(); return; }  // panel aane par agla tick retry karega
      if (S.switchTried && !S.switchRetried && S.panelRows) { S.switchRetried = true; }
      return;
    }
    const iw = getFrameWin();
    if (!iw) return;
    // Kotlin ko PEHLE batao target click ho raha hai (targetClickedInJs gating)
    sendServer(row.value, row.label || row.value, true);
    try { iw.postMessage({ type: 'mobile-option', option: 'server', value: row.value }, S.baseUrl); } catch (_) {}
    S.activeId = row.value;
    S.activeName = row.label || row.value;
    S.targetHit = true; // command chala — ab intercept/manifest hook is naam se label karega
  }

  // ------------------------------------------------------------------
  // Passive DOM scan (video/source/track) — cheap, no clicking
  // ------------------------------------------------------------------
  function passiveDomScan() {
    ['self', 'frame'].forEach(function (which) {
      let doc;
      try { doc = which === 'self' ? document : getFrameDoc(); } catch (_) { doc = null; }
      if (!doc || !doc.querySelectorAll) return;
      try {
        doc.querySelectorAll('video, source').forEach(function (v) {
          if (!v.src || isNoiseUrl(v.src)) return;
          const kind = /\.mp4|\.mkv/i.test(v.src) ? 'mp4' : 'hls';
          const pu = promoteHls(v.src, kind);
          if (!S.streamsSent[pu]) {
            S.streamsSent[pu] = true;
            S.foundAnyStream = true;
            sendMedia(pu, 'stream', S.target || S.activeName || '');
          }
        });
        doc.querySelectorAll('track').forEach(function (t) {
          if (t.src && !isNoiseUrl(t.src) && !S.subsSent[t.src]) {
            S.subsSent[t.src] = true;
            sendMedia(t.src, 'sub', (S.target || S.activeName || '') + '|' + (t.label || 'Subtitle'));
          }
        });
      } catch (_) {}
    });
  }

  // ------------------------------------------------------------------
  // Main tick — Kotlin har 600ms call karta hai. Idempotent state machine.
  // ------------------------------------------------------------------
  function tick(targetServer) {
    S.ticks++;
    if (targetServer && !S.target) {
      S.target = String(targetServer).trim();
      // NOTE: target ko yahan servers me force-merge NAHI karte — real ids
      // readVbConfig (__VB__) se aate hain; warna 'Atlas' jaisa capitalized id
      // prefer param ko kharab karta. Unknown target readVbConfig me merge hota hai.
    }
    ensureMessageListener();

    const iw = getFrameWin();
    if (iw) {
      hookFrame(iw);
      readVbConfig(iw);
      ensurePlayerStreamTap(iw);
    } else {
      readVbConfig(null); // direct page load (no wrapper) — window.__VB__ padho
    }

    if (S.title && !S.enumStarted) startEnumeration();

    passiveDomScan();

    // fallback switch ~6s baad (10 ticks), sirf target mode me
    if (S.target && !S.targetHit && S.ticks >= 10 && !S.enumDone) tryInPageSwitch();
    if (S.target && !S.targetHit && S.panelRows && S.switchTried) tryInPageSwitch();
  }

  // ------------------------------------------------------------------
  // Public API (Kotlin contract + backward compat)
  // ------------------------------------------------------------------
  window.__SiteResolver = {
    version: '3.0',
    prepareUrl: function (rawUrl) {
      try {
        const u = new URL(rawUrl);
        if (!u.searchParams.has('autoPlay')) u.searchParams.set('autoPlay', 'true');
        if (!u.searchParams.has('mobileSheets')) u.searchParams.set('mobileSheets', 'true');
        return u.toString();
      } catch (_) { return rawUrl; }
    },
    tick: function (targetServer) { tick(targetServer || ''); },
    // Diagnostics: evaluateJavascript se state dekhne ke liye
    debug: function () {
      return JSON.stringify({
        target: S.target, targetHit: S.targetHit, apiMode: S.apiMode,
        servers: S.servers.map(function (s) { return s.id + ':' + s.name; }),
        active: S.activeId, enumDone: S.enumDone,
        streams: Object.keys(S.streamsSent).length, subs: Object.keys(S.subsSent).length
      });
    }
  };
  // Purana universal.js contract bhi support karo (agar manifest me kahin reference ho)
  window.__ResolveEngine = {
    tick: function (rawUrl, targetServer) { tick(targetServer || ''); }
  };
})();