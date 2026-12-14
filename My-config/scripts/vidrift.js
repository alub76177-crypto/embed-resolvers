(function () {
  if (window.__VidriftLoaded) return;
  window.__VidriftLoaded = true;

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    try { AndroidBridge.onMedia(url, type, label || ''); } catch (_) {}
  }

  function scanEmbedMeta() {
    const meta = window.embedMeta;
    if (!meta || typeof meta !== 'object') return false;

    let found = false;
    if (meta.bigbangUrl) {
      pushMedia(meta.bigbangUrl, 'stream', 'BigBang');
      found = true;
    }
    if (meta.bigbangFallback) {
      pushMedia(meta.bigbangFallback, 'stream', 'BigBang Fallback');
      found = true;
    }
    if (meta.evionUrl) {
      pushMedia(meta.evionUrl, 'stream', 'Evion');
      found = true;
    }
    if (meta.vexonUrl) {
      pushMedia(meta.vexonUrl, 'stream', 'Vexon');
      found = true;
    }
    if (Array.isArray(meta.bigbangSubtitles)) {
      meta.bigbangSubtitles.forEach(s => {
        if (s && s.url) pushMedia(s.url, 'sub', s.label || s.lang || '');
      });
    }
    return found;
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      // 1. Direct window.embedMeta extraction (0ms wait)
      scanEmbedMeta();

      // 2. Fallback: scan inline script text if window.embedMeta isn't attached yet
      if (!window.__vrInlineScanned) {
        const scripts = document.querySelectorAll('script:not([src])');
        for (const s of scripts) {
          const txt = s.textContent || '';
          if (txt.includes('bigbangUrl') || txt.includes('.m3u8')) {
            window.__vrInlineScanned = true;
            const m3u8Matches = txt.replace(/\\\//g, '/').match(/https?:\/\/[^\s"'\\<>]+\.m3u8(?:\?[^\s"'\\<>]*)?/gi);
            if (m3u8Matches) {
              m3u8Matches.forEach((u, idx) => pushMedia(u, 'stream', idx === 0 ? 'BigBang' : 'Backup ' + idx));
            }
            const vttMatches = txt.replace(/\\\//g, '/').match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
            if (vttMatches) {
              vttMatches.forEach(u => pushMedia(u, 'sub', ''));
            }
          }
        }
      }

      // 3. Hook fetch/XHR for API responses (/api/source/)
      if (!window.__vrNetHooked && window.fetch) {
        window.__vrNetHooked = true;
        const origFetch = window.fetch;
        window.fetch = async function (...args) {
          const res = await origFetch.apply(this, args);
          try {
            res.clone().text().then(txt => {
              const clean = txt.replace(/\\\//g, '/');
              const streams = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'\\<>]*)?/gi);
              if (streams) streams.forEach(u => pushMedia(u, 'stream', 'Vidrift API'));
            }).catch(() => {});
          } catch (_) {}
          return res;
        };
      }

      // 4. DOM video/source fallback
      document.querySelectorAll('video, source').forEach(v => {
        if (v.src) pushMedia(v.src, 'stream', 'Default');
      });
    }
  };
})();
