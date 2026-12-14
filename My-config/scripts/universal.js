(function () {
  if (window.__UniversalLoaded) return;
  window.__UniversalLoaded = true;

  function report(u, type, label) {
    if (!u || typeof u !== 'string') return;
    if (u.startsWith('blob:') || u.startsWith('data:')) return;
    if (/\.(php|html|htm)(\?|$)/i.test(u)) return;
    const finalUrl = type === 'stream'
      ? u.replace(/\/(tiles_|video_|track_|audio_)[^/]+\.m3u8/i, '/index.m3u8')
      : u;
    try { AndroidBridge.onMedia(finalUrl, type, label || ''); } catch (_) {}
  }

  function scanGlobalsAndScripts() {
    // 1. Direct embedMeta support (Vidrift & similar players)
    const meta = window.embedMeta;
    if (meta && typeof meta === 'object') {
      if (meta.bigbangUrl) report(meta.bigbangUrl, 'stream', 'BigBang');
      if (meta.bigbangFallback) report(meta.bigbangFallback, 'stream', 'BigBang Fallback');
      if (meta.evionUrl) report(meta.evionUrl, 'stream', 'Evion');
      if (meta.vexonUrl) report(meta.vexonUrl, 'stream', 'Vexon');
      if (Array.isArray(meta.bigbangSubtitles)) {
        meta.bigbangSubtitles.forEach(s => { if (s && s.url) report(s.url, 'sub', s.label || ''); });
      }
    }

    // 2. Inline <script> regex scan for embedded .m3u8 / .vtt URLs
    if (!window.__uniInlineDone) {
      const scripts = document.querySelectorAll('script:not([src])');
      for (const s of scripts) {
        const txt = s.textContent || '';
        if (txt.includes('.m3u8') || txt.includes('bigbangUrl')) {
          window.__uniInlineDone = true;
          const clean = txt.replace(/\\\//g, '/');
          const m3u8s = clean.match(/https?:\/\/[^\s"'\\<>]+\.m3u8(?:\?[^\s"'\\<>]*)?/gi);
          if (m3u8s) m3u8s.forEach((u, i) => report(u, 'stream', i === 0 ? 'Primary' : 'Server ' + (i + 1)));
          const subs = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
          if (subs) subs.forEach(u => report(u, 'sub', ''));
        }
      }
    }
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      scanGlobalsAndScripts();

      if (!window.__uniNetHooked && window.fetch) {
        window.__uniNetHooked = true;
        const origFetch = window.fetch;
        window.fetch = async function (...args) {
          const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url);
          if (url && /\.(m3u8|mpd|mp4|mkv)(\?|$)/i.test(url)) report(url, 'stream', '');
          const res = await origFetch.apply(this, args);
          try {
            res.clone().text().then(txt => {
              const matches = txt.replace(/\\\//g, '/').match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mpd|mp4|mkv)(?:\?[^\s"'\\<>]*)?/gi);
              if (matches) matches.forEach(m => report(m, 'stream', ''));
            }).catch(() => {});
          } catch (_) {}
          return res;
        };
      }
      document.querySelectorAll('#play-button, .play-button, .vjs-big-play-button, [aria-label*="Play" i]').forEach(b => {
        try { b.click(); } catch (_) {}
      });
      document.querySelectorAll('video, source').forEach(v => { if (v.src) report(v.src, 'stream', ''); });
      document.querySelectorAll('track').forEach(t => { if (t.src) report(t.src, 'sub', ''); });
    }
  };
})();
