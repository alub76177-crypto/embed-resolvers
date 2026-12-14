(function () {
  if (window.__VidboltLoaded) return;
  window.__VidboltLoaded = true;

  function promoteMaster(u) {
    return u.replace(/\/(tiles_|video_|track_|audio_)[^/]+\.m3u8/i, '/index.m3u8');
  }

  window.__SiteResolver = {
    prepareUrl(rawUrl) {
      const u = new URL(rawUrl);
      u.searchParams.set('autoPlay', 'true');
      u.searchParams.set('mobileSheets', 'true');
      return u.toString();
    },
    tick(targetServer) {
      if (!window.__vbHooked) {
        window.__vbHooked = true;
        window.addEventListener('message', (ev) => {
          const d = ev.data;
          if (!d || typeof d !== 'object') return;
          if (d.type === 'ready') {
            const ifr = document.getElementById('player-frame');
            if (ifr && ifr.contentWindow) ifr.contentWindow.postMessage({ type: 'play' }, '*');
          }
          if (d.type === 'mobile-panel' && Array.isArray(d.options)) {
            const servers = d.options.filter(r => r && r.option === 'server');
            servers.forEach(s => {
              try { AndroidBridge.onServer(String(s.value), String(s.label), Boolean(s.selected)); } catch (_) {}
            });
            if (targetServer && !window.__vbSwitched) {
              const m = servers.find(s => String(s.label).toLowerCase().includes(targetServer.toLowerCase()));
              if (m) {
                window.__vbSwitched = true;
                const ifr = document.getElementById('player-frame');
                if (ifr && ifr.contentWindow) {
                  ifr.contentWindow.postMessage({ type: 'mobile-option', option: 'server', value: m.value }, '*');
                }
              }
            }
          }
        });
      }
      document.querySelectorAll('video, source').forEach(v => {
        if (v.src && !v.src.startsWith('blob:')) {
          try { AndroidBridge.onMedia(promoteMaster(v.src), 'stream', ''); } catch (_) {}
        }
      });
    }
  };
})();
