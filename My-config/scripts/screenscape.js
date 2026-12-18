/**
 * ScreenScape Resolver v1.1-SS (screenscape.me / screenscape.fun / web.screenscape.fun)
 * Contract:
 *   Kotlin -> JS : window.__SiteResolver.tick(targetServer)
 *   JS -> Kotlin : AndroidBridge.onServer(id, name, isSelected)
 *                  AndroidBridge.onMedia(url, type, serverLabel)
 */
(function () {
  'use strict';
  if (window.__ScreenScapeLoaded) return;
  window.__ScreenScapeLoaded = true;

  var S = {
    seenStreams: new Set(),
    seenServers: new Set(),
    seenSubs: new Set(),
    activeName: 'ScreenScape',
    activeAnnounced: false,
    target: '',
    targetClicked: false,
    lastClickTime: 0,
    menuOpenTries: 0,
    netHooked: false,
    parseHooked: false,
    ticks: 0
  };

  function bridge() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.onMedia === 'function') {
        return window.AndroidBridge;
      }
    } catch (_) {}
    return null;
  }

  function cleanLabel(name) {
    return String(name || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isGarbageLabel(text) {
    if (!text || text.length < 2 || text.length > 40) return true;
    return /^(play|pause|mute|unmute|fullscreen|exit|settings|quality|auto|subtitles|subtitle|cc|audio|speed|close|cancel|back|next|prev|server|servers|source|sources|download|share|1080p|720p|480p|360p|4k|hd|sd|loading|buffering)$/i.test(text);
  }

  function matchesTarget(label) {
    if (!S.target) return true;
    var a = cleanLabel(label).toLowerCase();
    var b = S.target.toLowerCase();
    return a === b || a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
  }

  function pushServer(id, name, isSelected) {
    var nm = cleanLabel(name);
    if (isGarbageLabel(nm)) return;
    var key = nm.toLowerCase();
    var br = bridge();
    if (!br) return;

    if (isSelected && !S.activeAnnounced) {
      S.activeAnnounced = true;
      S.activeName = nm;
      S.seenServers.add(key);
      try { br.onServer(String(id || key), nm, true); } catch (_) {}
      return;
    }

    if (S.seenServers.has(key)) return;
    S.seenServers.add(key);
    try { br.onServer(String(id || key), nm, Boolean(isSelected)); } catch (_) {}
  }

  function pushMedia(url, type, label, noReferrer) {
    if (!url || typeof url !== 'string') return;
    var clean = url.replace(/\\\//g, '/').trim();
    if (!/^https?:\/\//i.test(clean)) return;
    if (clean.indexOf('blob:') === 0 || clean.indexOf('data:') === 0) return;

    var br = bridge();
    if (!br) return;

    if (type === 'sub') {
      if (/\.(vtt|srt)(\?|$)/i.test(clean)) {
        if (S.seenSubs.has(clean)) return;
        S.seenSubs.add(clean);
        var subLabel = (label || S.activeName || 'ScreenScape') + '|Subtitle';
        try { br.onMedia(clean, 'sub', subLabel); } catch (_) {}
      }
      return;
    }

    if (/\.(ts|m4s|png|jpg|jpeg|webp|gif|svg|woff2?|css|js)(\?|$)/i.test(clean)) return;
    if (!/\.(m3u8|mp4|mpd|mkv)(\?|$)/i.test(clean) && !/\/(master|playlist|manifest|index)(\?|$)/i.test(clean)) {
      return;
    }

    // Target switch mode: click hone se pehle default stream ko target par report na karein
    if (S.target && !S.targetClicked) {
      return;
    }

    if (noReferrer) {
      clean += (clean.indexOf('?') >= 0 ? '&' : '?') + 'vb_nr=1';
    }

    if (S.seenStreams.has(clean)) return;
    S.seenStreams.add(clean);

    var srvLabel = cleanLabel(S.target || label || S.activeName || 'ScreenScape');
    if (S.activeName === 'ScreenScape' && !S.activeAnnounced) {
      pushServer('screenscape', srvLabel, true);
    }
    var mediaType = /\.mp4(\?|$)/i.test(clean) ? 'mp4' : 'hls';
    try { br.onMedia(clean, mediaType, srvLabel); } catch (_) {}
  }

  function dispatchRealClick(el) {
    if (!el) return;
    try {
      var rect = el.getBoundingClientRect();
      var x = rect.left + (rect.width / 2 || 5);
      var y = rect.top + (rect.height / 2 || 5);
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (evtType) {
        el.dispatchEvent(new MouseEvent(evtType, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: x,
          clientY: y
        }));
      });
      if (typeof el.click === 'function') el.click();
    } catch (_) {}
  }

  function extractFromObject(obj, fallbackLabel) {
    if (!obj || typeof obj !== 'object') return;
    var visited = new Set();

    function walk(node, hintName, depth) {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) {
          walk(node[i], hintName, depth + 1);
        }
        return;
      }

      var sName = node.name || node.label || node.server || node.provider || node.title || hintName || fallbackLabel || '';
      var sUrl = node.url || node.file || node.src || node.streamUrl || node.stream || '';
      var noRef = Boolean(node.noReferrer || node.no_referrer);

      if (typeof sName === 'string' && !isGarbageLabel(cleanLabel(sName))) {
        if (sUrl || node.id || node.server || node.provider) {
          pushServer(node.id || sName, sName, Boolean(node.selected || node.active));
        }
      }

      if (typeof sUrl === 'string' && /^https?:\/\//i.test(sUrl)) {
        if (/\.(vtt|srt)(\?|$)/i.test(sUrl)) {
          pushMedia(sUrl, 'sub', sName || fallbackLabel, false);
        } else {
          if (!S.target || matchesTarget(sName || fallbackLabel) || S.targetClicked) {
            pushMedia(sUrl, 'stream', sName || fallbackLabel, noRef);
          }
        }
      }

      if (Array.isArray(node.tracks || node.subtitles)) {
        var subs = node.tracks || node.subtitles;
        for (var j = 0; j < subs.length; j++) {
          var sub = subs[j];
          var subUrl = sub && (sub.file || sub.url || sub.src);
          if (typeof subUrl === 'string') {
            pushMedia(subUrl, 'sub', sName || fallbackLabel, false);
          }
        }
      }

      var keys = Object.keys(node);
      for (var k = 0; k < keys.length; k++) {
        var val = node[keys[k]];
        if (val && typeof val === 'object') {
          walk(val, sName, depth + 1);
        }
      }
    }

    walk(obj, fallbackLabel || '', 0);
  }

  function extractUrlsFromText(rawText, label) {
    if (!rawText || typeof rawText !== 'string') return;
    var clean = rawText.replace(/\\\//g, '/');

    var streamMatches = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd|mkv)(?:\?[^\s"'\\<>]*)?/gi);
    if (streamMatches) {
      for (var i = 0; i < streamMatches.length; i++) {
        pushMedia(streamMatches[i], 'stream', label || S.activeName, false);
      }
    }

    var subMatches = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
    if (subMatches) {
      for (var j = 0; j < subMatches.length; j++) {
        pushMedia(subMatches[j], 'sub', label || S.activeName, false);
      }
    }
  }

  function hookJsonParse() {
    if (S.parseHooked) return;
    S.parseHooked = true;
    try {
      var origParse = JSON.parse;
      JSON.parse = function () {
        var out = origParse.apply(this, arguments);
        try {
          if (out && typeof out === 'object') {
            extractFromObject(out, S.target || S.activeName);
          }
        } catch (_) {}
        return out;
      };
    } catch (_) {}
  }

  function hookNetwork() {
    if (S.netHooked) return;
    S.netHooked = true;

    if (window.fetch) {
      var origFetch = window.fetch;
      window.fetch = function () {
        var p = origFetch.apply(this, arguments);
        try {
          var req = arguments[0];
          var reqUrl = typeof req === 'string' ? req : (req && req.url) || '';
          if (p && typeof p.then === 'function') {
            p.then(function (res) {
              try {
                if (!res || typeof res.clone !== 'function') return;
                if (/\.(ts|m4s|png|jpg|jpeg|webp|css|woff2?)(\?|$)/i.test(reqUrl)) return;
                res.clone().text().then(function (txt) {
                  if (!txt || txt.length > 2000000) return;
                  var lbl = S.target || S.activeName;
                  extractUrlsFromText(txt, lbl);
                  if (txt.charAt(0) === '{' || txt.charAt(0) === '[') {
                    try { extractFromObject(JSON.parse(txt), lbl); } catch (_) {}
                  }
                }).catch(function () {});
              } catch (_) {}
            }).catch(function () {});
          }
        } catch (_) {}
        return p;
      };
    }

    try {
      var origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function () {
        this.addEventListener('load', function () {
          try {
            var txt = this.responseText;
            if (typeof txt === 'string' && txt.length < 2000000) {
              var lbl = S.target || S.activeName;
              extractUrlsFromText(txt, lbl);
              if (txt.charAt(0) === '{' || txt.charAt(0) === '[') {
                try { extractFromObject(JSON.parse(txt), lbl); } catch (_) {}
              }
            }
          } catch (_) {}
        });
        return origSend.apply(this, arguments);
      };
    } catch (_) {}
  }

  function scanDomServers() {
    var allButtons = Array.prototype.slice.call(
      document.querySelectorAll('button, [role="button"], [role="tab"]')
    );

    var items = document.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="server" i] li, [class*="source" i] button, [class*="provider" i] button'
    );

    // Jab tak server items na dikhein, max 4 baar menu opener button click try karein
    if (items.length < 2 && S.menuOpenTries < 4) {
      for (var i = 0; i < allButtons.length; i++) {
        var b = allButtons[i];
        var t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
        if (t.indexOf('server') >= 0 || t.indexOf('source') >= 0 || t.indexOf('provider') >= 0) {
          S.menuOpenTries++;
          dispatchRealClick(b);
          break;
        }
      }
    }

    for (var j = 0; j < items.length; j++) {
      var el = items[j];
      var label = cleanLabel(el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '');
      if (isGarbageLabel(label)) continue;
      var selected = el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        /active|selected|current/i.test(String(el.className || ''));
      pushServer(el.getAttribute('data-id') || ('ss_' + j), label, selected);

      if (S.target && !S.targetClicked && matchesTarget(label)) {
        S.targetClicked = true;
        S.lastClickTime = Date.now();
        S.activeName = label;
        pushServer(el.getAttribute('data-id') || ('ss_' + j), label, true);
        dispatchRealClick(el);
      }
    }

    // Fallback: agar class match na ho to saare buttons me target dhoondhein
    if (S.target && !S.targetClicked) {
      for (var k = 0; k < allButtons.length; k++) {
        var btn = allButtons[k];
        var lbl = cleanLabel(btn.textContent || '');
        if (!isGarbageLabel(lbl) && matchesTarget(lbl)) {
          S.targetClicked = true;
          S.lastClickTime = Date.now();
          S.activeName = lbl;
          pushServer('ss_btn_' + k, lbl, true);
          dispatchRealClick(btn);
          break;
        }
      }
    }
  }

  function scanMediaElements() {
    if (S.target && (!S.targetClicked || (Date.now() - S.lastClickTime) < 1500)) return;
    var els = document.querySelectorAll('video, source');
    for (var i = 0; i < els.length; i++) {
      var src = els[i].currentSrc || els[i].src || '';
      if (src) {
        pushMedia(src, 'stream', S.target || S.activeName, false);
      }
    }
  }

  window.__SiteResolver = {
    prepareUrl: function (rawUrl) { return rawUrl; },
    tick: function (targetServer) {
      if (typeof targetServer === 'string' && targetServer && !S.target) {
        S.target = cleanLabel(targetServer);
      }
      S.ticks++;
      hookJsonParse();
      hookNetwork();
      scanDomServers();
      scanMediaElements();
    }
  };
})();
