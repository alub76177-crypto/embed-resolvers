(function () {
  if (window.__VidriftLoaded) return;
  window.__VidriftLoaded = true;

  const seenStreams = new Set();
  const seenServers = new Set();
  let initialMasterUrl = '';

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    const key = type + '|' + url + '|' + (label || '');
    if (seenStreams.has(key)) return;
    seenStreams.add(key);
    try { AndroidBridge.onMedia(url, type, label || ''); } catch (_) {}
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || clean.length > 35) return;
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel)$/i.test(clean)) return;
    const k = clean.toLowerCase();
    if (seenServers.has(k)) return;
    seenServers.add(k);
    try { AndroidBridge.onServer(String(id || clean), clean, Boolean(isSelected)); } catch (_) {}
  }

  function scanEmbedMeta(targetServer) {
    const meta = window.embedMeta;
    if (!meta || typeof meta !== 'object') return;

    if (meta.bigbangUrl) initialMasterUrl = meta.bigbangUrl;

    const tgt = (targetServer || '').toLowerCase();

    // Always register server names for the dropdown
    if (meta.bigbangUrl) pushServer('bigbang', 'BigBang', !tgt);
    if (meta.evionUrl) pushServer('evion', 'Evion', false);
    if (meta.vexonUrl) pushServer('vexon', 'Vexon', false);
    if (Array.isArray(meta.orionStreams)) {
      meta.orionStreams.forEach((s, i) => {
        const label = (s && (s.name || s.label || s.server)) || ('Orion ' + (i + 1));
        pushServer('orion_' + i, label, false);
      });
    }

    // Only emit media matching targetServer (or BigBang on initial load)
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
    if (!window.__vrMenuOpened) {
      const btn = document.querySelector(
        'button[aria-label*="server" i], button[title*="server" i], button[aria-label*="source" i], [class*="server" i] button, button:has(svg)'
      );
      if (btn) {
        const txt = (btn.textContent || btn.getAttribute('aria-label') || '').toLowerCase();
        if (txt.includes('server') || txt.includes('source') || txt.includes('bigbang') || txt.includes('provider')) {
          window.__vrMenuOpened = true;
          try { btn.click(); } catch (_) {}
        }
      }
    }

    const candidates = document.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="source" i] button'
    );
    candidates.forEach((el, idx) => {
      const label = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
      const selected = el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        /active|selected|current/i.test(el.className || '');
      pushServer(el.getAttribute('data-id') || idx, label, selected);

      if (targetServer && label.toLowerCase().includes(targetServer.toLowerCase()) && !window.__vrClickedTarget) {
        window.__vrClickedTarget = true;
        window.__vrClickTime = Date.now();
        try { el.click(); } catch (_) {}
      }
    });
  }

  function hookNetwork(targetServer) {
    if (window.__vrNetHooked) return;
    window.__vrNetHooked = true;

    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
          if (reqUrl.includes('/api/')) {
            res.clone().json().then(data => {
              if (!data || typeof data !== 'object') return;
              const srv = targetServer || data.server || data.provider || data.name || '';
              const list = Array.isArray(data) ? data : (data.sources || data.servers || data.providers || data.streams || []);
              if (Array.isArray(list)) {
                list.forEach((item, i) => {
                  if (!item || typeof item !== 'object') return;
                  const sName = item.name || item.label || item.server || item.provider || item.title;
                  const sUrl = item.url || item.file || item.src || item.streamUrl;
                  if (sName) pushServer(item.id || i, sName, Boolean(item.selected || item.active));
                  if (sUrl && (!targetServer || (sName && sName.toLowerCase().includes(targetServer.toLowerCase())))) {
                    pushMedia(sUrl, 'stream', sName || srv);
                  }
                });
              }
              const directStream = data.url || data.streamUrl || data.file;
              if (directStream && typeof directStream === 'string' && directStream.includes('.m3u8')) {
                if (!targetServer || window.__vrClickedTarget) {
                  pushMedia(directStream, 'stream', srv);
                }
              }
              const subs = data.subtitles || data.tracks || [];
              if (Array.isArray(subs)) {
                subs.forEach(sub => {
                  const subUrl = sub && (sub.url || sub.file || sub.src);
                  if (subUrl) pushMedia(subUrl, 'sub', (srv ? srv + '|' : '') + (sub.label || sub.lang || ''));
                });
              }
            }).catch(() => {});
          }
        } catch (_) {}
        return res;
      };
    }
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      hookNetwork(targetServer);
      scanEmbedMeta(targetServer);
      scanDomServers(targetServer);

      // If switching servers, wait at least 1200ms after clicking so we don't grab the old BigBang <video> src
      if (targetServer && (!window.__vrClickedTarget || (Date.now() - (window.__vrClickTime || 0)) < 1200)) {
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
