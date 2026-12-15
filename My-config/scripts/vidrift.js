(function () {
  if (window.__VidriftLoaded) return;
  window.__VidriftLoaded = true;

  const seenStreams = new Set();
  const seenServers = new Set();
  let initialMasterUrl = '';

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    const clean = url.replace(/\\\//g, '/').trim();
    const key = type + '|' + clean + '|' + (label || '');
    if (seenStreams.has(key)) return;
    seenStreams.add(key);
    try { AndroidBridge.onMedia(clean, type, label || ''); } catch (_) {}
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || clean.length > 35) return;
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel|server|servers|source|sources)$/i.test(clean)) return;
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

  function extractUrlsFromText(rawText, label) {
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

  function scanEmbedMeta(targetServer) {
    const meta = window.embedMeta;
    if (!meta || typeof meta !== 'object') return;

    if (meta.bigbangUrl) initialMasterUrl = meta.bigbangUrl;
    const tgt = (targetServer || '').toLowerCase();

    if (meta.bigbangUrl) pushServer('bigbang', 'BigBang', !tgt);
    if (meta.evionUrl) pushServer('evion', 'Evion', false);
    if (meta.vexonUrl) pushServer('vexon', 'Vexon', false);
    if (Array.isArray(meta.orionStreams)) {
      meta.orionStreams.forEach((s, i) => {
        const label = (s && (s.name || s.label || s.server)) || ('Orion ' + (i + 1));
        pushServer('orion_' + i, label, false);
      });
    }

    if (!tgt || tgt.includes('bigbang')) {
      if (meta.bigbangUrl) pushMedia(meta.bigbangUrl, 'stream', 'BigBang');
      if (Array.isArray(meta.bigbangSubtitles)) {
        meta.bigbangSubtitles.forEach(s => {
          if (s && s.url) pushMedia(s.url, 'sub', 'BigBang|' + (s.label || s.lang || ''));
        });
      }
    }
    if (meta.evionUrl && (!tgt || tgt.includes('evion'))) {
      pushMedia(meta.evionUrl, 'stream', 'Evion');
    }
    if (meta.vexonUrl && (!tgt || tgt.includes('vexon'))) {
      pushMedia(meta.vexonUrl, 'stream', 'Vexon');
    }
    if (Array.isArray(meta.orionStreams)) {
      meta.orionStreams.forEach((s, i) => {
        const label = (s && (s.name || s.label || s.server)) || ('Orion ' + (i + 1));
        if (s && s.url && (!tgt || label.toLowerCase().includes(tgt))) {
          pushMedia(s.url, 'stream', label);
        }
      });
    }
  }

  function scanDomServers(targetServer) {
    // 1. Keep trying to open server drawer until server items appear
    const allButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
    if (!window.__vrMenuOpened) {
      const opener = allButtons.find(b => {
        const t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
        return t.includes('server') || t.includes('source') || t.includes('provider') || t.includes('bigbang');
      });
      if (opener) {
        window.__vrMenuOpened = true;
        dispatchRealClick(opener);
      }
    }

    // 2. Scan all clickable server items in DOM
    const items = document.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="source" i] button, [class*="provider" i] button'
    );
    items.forEach((el, idx) => {
      const label = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
      const selected = el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        /active|selected|current/i.test(el.className || '');
      pushServer(el.getAttribute('data-id') || idx, label, selected);

      if (targetServer && !window.__vrClickedTarget && label.toLowerCase().includes(targetServer.toLowerCase())) {
        window.__vrClickedTarget = true;
        window.__vrClickTime = Date.now();
        dispatchRealClick(el);
      }
    });

    // 3. Fallback search across all buttons if custom class wasn't matched
    if (targetServer && !window.__vrClickedTarget) {
      const matchBtn = allButtons.find(b => {
        const t = (b.textContent || '').trim().toLowerCase();
        return t === targetServer.toLowerCase() || t.includes(targetServer.toLowerCase());
      });
      if (matchBtn) {
        window.__vrClickedTarget = true;
        window.__vrClickTime = Date.now();
        dispatchRealClick(matchBtn);
      }
    }
  }

  function hookNetwork(targetServer) {
    if (window.__vrNetHooked) return;
    window.__vrNetHooked = true;

    // Hook Fetch
    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
          if (reqUrl.includes('/api/') || reqUrl.includes('source') || reqUrl.includes('embed')) {
            res.clone().text().then(txt => {
              const activeLabel = targetServer || '';
              if (!targetServer || window.__vrClickedTarget) {
                extractUrlsFromText(txt, activeLabel);
              }
              try {
                const data = JSON.parse(txt);
                const list = Array.isArray(data) ? data : (data.sources || data.servers || data.providers || data.streams || []);
                if (Array.isArray(list)) {
                  list.forEach((item, i) => {
                    if (!item || typeof item !== 'object') return;
                    const sName = item.name || item.label || item.server || item.provider || item.title;
                    const sUrl = item.url || item.file || item.src || item.streamUrl;
                    if (sName) pushServer(item.id || i, sName, Boolean(item.selected || item.active));
                    if (sUrl && (!targetServer || (sName && sName.toLowerCase().includes(targetServer.toLowerCase())))) {
                      pushMedia(sUrl, 'stream', sName || activeLabel);
                    }
                  });
                }
              } catch (_) {}
            }).catch(() => {});
          }
        } catch (_) {}
        return res;
      };
    }

    // Hook XMLHttpRequest (XHR)
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__reqUrl = url || '';
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string' && (!targetServer || window.__vrClickedTarget)) {
            extractUrlsFromText(this.responseText, targetServer || '');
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
      scanEmbedMeta(targetServer);
      scanDomServers(targetServer);

      // Click play button if player is paused after switching server
      if (targetServer && window.__vrClickedTarget) {
        document.querySelectorAll('button[aria-label*="play" i], .vjs-big-play-button, [class*="play" i] button').forEach(b => {
          try { b.click(); } catch (_) {}
        });
      }

      if (targetServer && (!window.__vrClickedTarget || (Date.now() - (window.__vrClickTime || 0)) < 1000)) {
        return;
      }

      document.querySelectorAll('video, source').forEach(v => {
        if (v.src && (!targetServer || v.src !== initialMasterUrl)) {
          pushMedia(v.src, 'stream', targetServer || '');
        }
      });
    }
  };
})();
