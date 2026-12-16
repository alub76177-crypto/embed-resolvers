(function () {
  if (window.__VidsrcLoaded) return;
  window.__VidsrcLoaded = true;

  const seenStreams = new Set();
  const seenServers = new Set();

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    const clean = url.replace(/\\\//g, '/').trim();
    if (/\.(php|html|htm)(\?|$)/i.test(clean)) return;
    const finalUrl = type === 'stream'
      ? clean.replace(/\/(tiles_|video_|track_|audio_)[^/]+\.m3u8/i, '/index.m3u8')
      : clean;
    const key = type + '|' + finalUrl + '|' + (label || '');
    if (seenStreams.has(key)) return;
    seenStreams.add(key);
    try { AndroidBridge.onMedia(finalUrl, type, label || ''); } catch (_) {}
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || clean.length > 40) return;
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel|server|servers)$/i.test(clean)) return;
    const k = clean.toLowerCase();
    if (seenServers.has(k)) return;
    seenServers.add(k);
    try { AndroidBridge.onServer(String(id || clean), clean, Boolean(isSelected)); } catch (_) {}
  }

  function dispatchMobileTap(el) {
    if (!el) return;
    try {
      const rect = el.getBoundingClientRect();
      const x = rect.left + (rect.width / 2 || (window.innerWidth / 2));
      const y = rect.top + (rect.height / 2 || (window.innerHeight / 2));
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(evtType => {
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

  function normalizeUrl(raw) {
    if (!raw) return '';
    const s = raw.trim();
    if (s.startsWith('//')) return location.protocol + s;
    if (s.startsWith('/')) return location.origin + s;
    return s;
  }

  function extractFromText(rawText, label) {
    if (!rawText || typeof rawText !== 'string') return;
    const clean = rawText.replace(/\\\//g, '/');

    const streams = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd|mkv)(?:\?[^\s"'\\<>]*)?/gi);
    if (streams) {
      streams.forEach(u => {
        if (!u.includes('.ts') && !u.includes('.m4s')) {
          pushMedia(u, 'stream', label || '');
        }
      });
    }

    const subs = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
    if (subs) {
      subs.forEach(u => pushMedia(u, 'sub', (label ? label + '|' : '') + 'Subtitle'));
    }

    const b64Matches = clean.match(/aHR0c[A-Za-z0-9+/=]{16,}/g);
    if (b64Matches) {
      b64Matches.forEach(b64 => {
        try {
          const dec = atob(b64);
          if (dec.startsWith('http')) extractFromText(dec, label);
        } catch (_) {}
      });
    }
  }

  function hopNextIframe(targetServer) {
    // Look for player_iframe or rcp/prorcp iframe
    const iframes = Array.from(document.querySelectorAll('iframe'));
    for (const ifr of iframes) {
      const rawSrc = ifr.getAttribute('src') || ifr.getAttribute('data-src') || '';
      if (!rawSrc || rawSrc === 'about:blank') continue;
      const absUrl = normalizeUrl(rawSrc);
      if (!absUrl.startsWith('http')) continue;
      if (/google|doubleclick|adsco|recaptcha|googletagmanager|yandex|histats/i.test(absUrl)) continue;

      try {
        if (typeof AndroidBridge.onIframe === 'function') AndroidBridge.onIframe(absUrl);
      } catch (_) {}

      // Follow rcp / prorcp / cloudnestra / player iframe
      if (!window.__vsHopped && (!targetServer || window.__vsClickedTarget)) {
        window.__vsHopped = true;
        window.location.assign(absUrl);
        return true;
      }
    }
    return false;
  }

  function scanServers(targetServer) {
    if (!window.__vsMenuOpened) {
      const opener = document.querySelector(
        '#servers, .servers-btn, [class*="server" i] button, button[title*="server" i], button[aria-label*="server" i]'
      );
      if (opener) {
        window.__vsMenuOpened = true;
        dispatchMobileTap(opener);
      }
    }

    const items = document.querySelectorAll(
      '.server[data-hash], .server[data-id], [data-hash], [data-server], [class*="server-item" i], [class*="servers" i] li, [class*="servers" i] button'
    );
    items.forEach((el, idx) => {
      const label = (el.getAttribute('data-name') || el.textContent || '').trim();
      const id = el.getAttribute('data-hash') || el.getAttribute('data-id') || String(idx);
      const isSelected = el.classList.contains('active') || el.getAttribute('aria-selected') === 'true';
      pushServer(id, label, isSelected);

      if (targetServer && !window.__vsClickedTarget && label.toLowerCase().includes(targetServer.toLowerCase())) {
        window.__vsClickedTarget = true;
        dispatchMobileTap(el);
      }
    });
  }

  function hookNetwork(targetServer) {
    if (window.__vsNetHooked) return;
    window.__vsNetHooked = true;

    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          res.clone().text().then(txt => extractFromText(txt, targetServer || '')).catch(() => {});
        } catch (_) {}
        return res;
      };
    }

    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') extractFromText(this.responseText, targetServer || '');
        } catch (_) {}
      });
      return origSend.apply(this, arguments);
    };
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      hookNetwork(targetServer);
      scanServers(targetServer);

      // Click play buttons (#pl_but is VidSrc/Cloudnestra play overlay)
      const playSelectors = '#pl_but, #pl_but_background, #play, .play-button, .vjs-big-play-button, [aria-label*="play" i]';
      document.querySelectorAll(playSelectors).forEach(b => dispatchMobileTap(b));

      // Also tap center of screen once on rcp/prorcp pages where play overlay has no id
      if (!window.__vsCenterTapped && (location.href.includes('/rcp') || location.href.includes('/prorcp'))) {
        window.__vsCenterTapped = true;
        const centerEl = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        if (centerEl) dispatchMobileTap(centerEl);
      }

      // Check for nested iframe (vidsrc -> rcp -> prorcp)
      if (hopNextIframe(targetServer)) return;

      if (!window.__vsScriptsScanned) {
        window.__vsScriptsScanned = true;
        document.querySelectorAll('script:not([src])').forEach(s => extractFromText(s.textContent || '', targetServer || ''));
      }

      document.querySelectorAll('video, source').forEach(v => {
        if (v.src) pushMedia(v.src, 'stream', targetServer || '');
      });
      document.querySelectorAll('track').forEach(t => {
        if (t.src) pushMedia(t.src, 'sub', (targetServer ? targetServer + '|' : '') + (t.label || 'Subtitle'));
      });
    }
  };
})();
