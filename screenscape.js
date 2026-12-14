(function () {
  if (window.__ScreenscapeLoaded) return;
  window.__ScreenscapeLoaded = true;

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => rawUrl,
    tick(targetServer) {
      const toggle = document.querySelector('button[title*="server" i], button[aria-label*="server" i], button svg[class*="server" i]');
      if (toggle && !window.__ssOpened) {
        window.__ssOpened = true;
        (toggle.closest('button') || toggle).click();
      }
      document.querySelectorAll('[data-server], [data-id], [class*="grid"] > div, [class*="grid"] > button').forEach(el => {
        const name = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (name.length >= 2 && name.length <= 35 && !/^(play|pause|settings|quality|subtitles|cc|audio)$/i.test(name)) {
          try { AndroidBridge.onServer(el.getAttribute('data-id') || name, name, false); } catch (_) {}
          if (targetServer && name.toLowerCase().includes(targetServer.toLowerCase()) && !window.__ssClicked) {
            window.__ssClicked = true;
            el.click();
          }
        }
      });
    }
  };
})();
