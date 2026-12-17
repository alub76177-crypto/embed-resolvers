(function () {
  if (window.__VidriftLoaded) return;
  window.__VidriftLoaded = true;

  const S = {
    seenStreams: new Set(),
    seenServers: new Set(),
    seenSubs: new Set(),
    activeName: '',
    activeAnnounced: false,
    metaDone: false,
    harvestQueue: [],
    harvestIndex: 0,
    lastClickTime: 0,
    target: '',
    targetClicked: false
  };

  function bridge() {
    try { return typeof AndroidBridge !== 'undefined' ? AndroidBridge : null; } catch (_) { return null; }
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || clean.length > 35) return;
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel|server|servers|source|sources)$/i.test(clean)) return;
    const k = clean.toLowerCase();
    if (isSelected && !S.activeAnnounced) {
      S.activeAnnounced = true;
      S.activeName = clean;
      S.seenServers.add(k);
      try { bridge()?.onServer(String(id || clean), clean, true); } catch (_) {}
      return;
    }
    if (S.seenServers.has(k)) return;
    S.seenServers.add(k);
    try { bridge()?.onServer(String(id || clean), clean, Boolean(isSelected)); } catch (_) {}
  }

  function pushMedia(url, type, label, noReferrer) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    let clean = url.replace(/\\\//g, '/').trim();
    if (/\.(ts|m4s|png|jpg|jpeg|webp)(\?|$)/i.test(clean)) return;

    if (type === 'sub') {
      if (S.seenSubs.has(clean)) return;
      S.seenSubs.add(clean);
      try { bridge()?.onMedia(clean, 'sub', label || 'Subtitle'); } catch (_) {}
      return;
    }

    if (noReferrer) {
      clean += (clean.indexOf('?') >= 0 ? '&' : '?') + 'vb_nr=1';
    }

    // Global URL deduplication: same stream URL kabhi 2 alag servers par nahi jayega
    if (S.seenStreams.has(clean)) return;
    S.seenStreams.add(clean);
    try { bridge()?.onMedia(clean, 'stream', label || S.activeName || ''); } catch (_) {}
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

  function scanEmbedMeta() {
    if (S.metaDone) return;
    const meta = window.embedMeta;
    if (!meta || typeof meta !== 'object') return;
    S.metaDone = true;

    const tgt = (S.target || '').toLowerCase();

    // 1. Register all known servers from embedMeta
    if (meta.bigbangUrl) pushServer('bigbang', 'BigBang', !tgt || tgt.includes('bigbang'));
    if (meta.evionUrl) pushServer('evion', 'Evion', tgt.includes('evion'));
    if (meta.vexonUrl) pushServer('vexon', 'Vexon', tgt.includes('vexon'));
    if (Array.isArray(meta.orionStreams)) {
      meta.orionStreams.forEach((s, i) => {
        const label = (s && (s.name || s.label || s.server)) || ('Orion ' + (i + 1));
        pushServer('orion_' + i, label, tgt && label.toLowerCase().includes(tgt));
      });
    }

    // 2. Push EVERY distinct direct stream URL immediately (in-memory cache ready!)
    if (meta.bigbangUrl) {
      pushMedia(meta.bigbangUrl, 'stream', 'BigBang', Boolean(meta.noReferrer));
      if (Array.isArray(meta.bigbangSubtitles)) {
        meta.bigbangSubtitles.forEach(s => {
          if (s && s.url) pushMedia(s.url, 'sub', 'BigBang|' + (s.label || s.lang || 'Subtitle'));
        });
      }
    }
    if (meta.evionUrl) {
      pushMedia(meta.evionUrl, 'stream', 'Evion', Boolean(meta.evionNoReferrer || meta.noReferrer));
    }
    if (meta.vexonUrl) {
      pushMedia(meta.vexonUrl, 'stream', 'Vexon', Boolean(meta.vexonNoReferrer || meta.noReferrer));
    }
    if (Array.isArray(meta.orionStreams)) {
      meta.orionStreams.forEach((s, i) => {
        const label = (s && (s.name || s.label || s.server)) || ('Orion ' + (i + 1));
        if (s && s.url) {
          pushMedia(s.url, 'stream', label, Boolean(s.noReferrer));
        }
      });
    }
  }

  function extractUrlsFromText(rawText, label) {
    if (!rawText || typeof rawText !== 'string') return;
    const clean = rawText.replace(/\\\//g, '/');
    const streams = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd|mkv)(?:\?[^\s"'\\<>]*)?/gi);
    if (streams) {
      streams.forEach(u => pushMedia(u, 'stream', label || S.activeName || '', false));
    }
    const subs = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
    if (subs) {
      subs.forEach(u => pushMedia(u, 'sub', (label || S.activeName || 'Player') + '|Subtitle'));
    }
  }

  function hookNetwork() {
    if (window.__vrNetHooked) return;
    window.__vrNetHooked = true;

    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
          if (reqUrl.includes('/api/') || reqUrl.includes('source') || reqUrl.includes('embed')) {
            res.clone().text().then(txt => {
              extractUrlsFromText(txt, S.target || S.activeName);
              try {
                const data = JSON.parse(txt);
                const list = Array.isArray(data) ? data : (data.sources || data.servers || data.providers || data.streams || []);
                if (Array.isArray(list)) {
                  list.forEach((item, i) => {
                    if (!item || typeof item !== 'object') return;
                    const sName = item.name || item.label || item.server || item.provider || item.title;
                    const sUrl = item.url || item.file || item.src || item.streamUrl;
                    if (sName) pushServer(item.id || i, sName, Boolean(item.selected || item.active));
                    if (sUrl) pushMedia(sUrl, 'stream', sName || S.target || S.activeName, Boolean(item.noReferrer));
                  });
                }
              } catch (_) {}
            }).catch(() => {});
          }
        } catch (_) {}
        return res;
      };
    }

    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') {
            extractUrlsFromText(this.responseText, S.target || S.activeName);
          }
        } catch (_) {}
      });
      return origSend.apply(this, arguments);
    };
  }

  function scanDomServers() {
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

    const items = document.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="source" i] button, [class*="provider" i] button'
    );
    items.forEach((el, idx) => {
      const label = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
      const selected = el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        /active|selected|current/i.test(el.className || '');
      pushServer(el.getAttribute('data-id') || idx, label, selected);

      if (S.target && !S.targetClicked && label.toLowerCase().includes(S.target.toLowerCase())) {
        S.targetClicked = true;
        S.lastClickTime = Date.now();
        S.activeName = label;
        pushServer(el.getAttribute('data-id') || idx, label, true);
        dispatchRealClick(el);
      }
    });
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      if (targetServer && !S.target) S.target = String(targetServer).trim();
      hookNetwork();
      scanEmbedMeta();
      scanDomServers();

      if (S.target && (!S.targetClicked || (Date.now() - S.lastClickTime) < 1200)) return;

      document.querySelectorAll('video, source').forEach(v => {
        if (v.src) pushMedia(v.src, 'stream', S.target || S.activeName || '', false);
      });
    }
  };
})();
