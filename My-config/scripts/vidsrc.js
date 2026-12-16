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

  function dispatchRealClick(el) {
    if (!el) return;
    try {
      const rect = el.getBoundingClientRect();
      const x = rect.left + (rect.width / 2 || 5);
      const y = rect.top + (rect.height / 2 || 5);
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
  }

  function scanServersAndIframes(targetServer) {
    // 1. Open server list dropdown if present (VidSrc uses .servers, #servers, .server-list, [data-hash])
    if (!window.__vsMenuOpened) {
      const opener = document.querySelector(
        '#servers, .servers-btn, [class*="server" i] button, button[title*="server" i], button[aria-label*="server" i]'
      );
      if (opener) {
        window.__vsMenuOpened = true;
        dispatchRealClick(opener);
      }
    }

    // 2. Collect server items (VidSrc typically renders .server[data-hash] or [data-id])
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
        window.__vsClickTime = Date.now();
        dispatchRealClick(el);
      }
    });

    // 3. Follow inner iframe (e.g. cloudnestra / rcp / prorcp) by navigating top frame if cross-origin
    const iframes = Array.from(document.querySelectorAll('iframe[src]'));
    for (const ifr of iframes) {
      const src = ifr.getAttribute('src') || '';
      if (!src || src === 'about:blank') continue;
      const absUrl = src.startsWith('//') ? (location.protocol + src) : src;
      if (absUrl.startsWith('http') && !/google|doubleclick|adsco|recaptcha/i.test(absUrl)) {
        try {
          if (typeof AndroidBridge.onIframe === 'function') AndroidBridge.onIframe(absUrl);
        } catch (_) {}
        // If inner iframe is cross-origin and hasn't been entered yet, navigate into it so our JS & network hooks run inside it
        if (!window.__vsEnteredIframe && (!targetServer || window.__vsClickedTarget)) {
          window.__vsEnteredIframe = true;
          window.location.href = absUrl;
          return;
        }
      }
    }
  }

  function hookNetwork(targetServer) {
    if (window.__vsNetHooked) return;
    window.__vsNetHooked = true;

    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          res.clone().text().then(txt => {
            extractFromText(txt, targetServer || '');
          }).catch(() => {});
        } catch (_) {}
        return res;
      };
    }

    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') {
            extractFromText(this.responseText, targetServer || '');
          }
        } catch (_) {}
      });
      return origSend.apply(this, arguments);
    };
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      hookNetwork(targetServer);
      scanServersAndIframes(targetServer);

      // Scan inline scripts for obfuscated/escaped .m3u8 or iframe URLs
      if (!window.__vsScriptsScanned) {
        window.__vsScriptsScanned = true;
        document.querySelectorAll('script:not([src])').forEach(s => {
          extractFromText(s.textContent || '', targetServer || '');
        });
      }

      // Click play buttons to trigger lazy stream loading
      document.querySelectorAll('#play, #pl_but, .play-button, .vjs-big-play-button, [aria-label*="play" i]').forEach(b => {
        dispatchRealClick(b);
      });

      document.querySelectorAll('video, source').forEach(v => {
        if (v.src) pushMedia(v.src, 'stream', targetServer || '');
      });
      document.querySelectorAll('track').forEach(t => {
        if (t.src) pushMedia(t.src, 'sub', (targetServer ? targetServer + '|' : '') + (t.label || 'Subtitle'));
      });
    }
  };
})();