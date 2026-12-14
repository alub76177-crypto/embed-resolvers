(function () {
  if (window.__UniversalLoaded) return;
  window.__UniversalLoaded = true;

  function report(u, type) {
    if (!u || u.startsWith('blob:') || u.startsWith('data:')) return;
    if (/\.(php|html|htm)(\?|$)/i.test(u)) return;
    const finalUrl = type === 'stream'
      ? u.replace(/\/(tiles_|video_|track_|audio_)[^/]+\.m3u8/i, '/index.m3u8')
      : u;
    try { AndroidBridge.onMedia(finalUrl, type, ''); } catch (_) {}
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      if (!window.__uniNetHooked && window.fetch) {
        window.__uniNetHooked = true;
        const origFetch = window.fetch;
        window.fetch = async function (...args) {
          const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url);
          if (url && /\.(m3u8|mpd|mp4|mkv)(\?|$)/i.test(url)) report(url, 'stream');
          const res = await origFetch.apply(this, args);
          try {
            res.clone().text().then(txt => {
              const matches = txt.replace(/\\\//g, '/').match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mpd|mp4|mkv)(?:\?[^\s"'\\<>]*)?/gi);
              if (matches) matches.forEach(m => report(m, 'stream'));
            }).catch(() => {});
          } catch (_) {}
          return res;
        };
      }
      document.querySelectorAll('#play-button, .play-button, .vjs-big-play-button, [aria-label*="Play" i]').forEach(b => {
        try { b.click(); } catch (_) {}
      });
      document.querySelectorAll('video, source').forEach(v => { if (v.src) report(v.src, 'stream'); });
      document.querySelectorAll('track').forEach(t => { if (t.src) report(t.src, 'sub'); });
    }
  };
})();
