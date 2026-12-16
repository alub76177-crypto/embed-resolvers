(function () {
  if (window.__VidboltLoaded) return;
  window.__VidboltLoaded = true;

  const seenStreams = new Set();
  const seenServers = new Set();

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    const clean = url.replace(/\\\//g, '/').trim();
    if (/\.(php|html|htm)(\?|$)/i.test(clean)) return;
    const key = type + '|' + clean + '|' + (label || '');
    if (seenStreams.has(key)) return;
    seenStreams.add(key);
    try { AndroidBridge.onMedia(clean, type, label || ''); } catch (_) {}
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || clean.length > 40) return;
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel|server|servers|source|sources)$/i.test(clean)) return;
    const k = clean.toLowerCase();
    if (seenServers.has(k)) return;
    seenServers.add(k);
    try { AndroidBridge.onServer(String(id || clean), clean, Boolean(isSelected)); } catch (_) {}
  }

  function dispatchRealClick(el, win) {
    if (!el) return;
    const view = win || window;
    try {
      const rect = el.getBoundingClientRect();
      const x = rect.left + (rect.width / 2 || 8);
      const y = rect.top + (rect.height / 2 || 8);
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(evtType => {
        el.dispatchEvent(new view.MouseEvent(evtType, {
          bubbles: true,
          cancelable: true,
          view: view,
          clientX: x,
          clientY: y
        }));
      });
      if (typeof el.click === 'function') el.click();
    } catch (_) {}
  }

  function hookFrameNetwork(win, targetServer) {
    if (!win || win.__vbNetHooked) return;
    win.__vbNetHooked = true;

    if (win.fetch) {
      const origFetch = win.fetch;
      win.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          res.clone().text().then(txt => {
            const clean = txt.replace(/\\\//g, '/');
            const m = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'\\<>]*)?/gi);
            if (m) m.forEach(u => pushMedia(u, 'stream', targetServer || ''));
            const subs = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
            if (subs) subs.forEach(u => pushMedia(u, 'sub', (targetServer ? targetServer + '|' : '') + 'Subtitle'));
          }).catch(() => {});
        } catch (_) {}
        return res;
      };
    }

    if (win.XMLHttpRequest) {
      const origSend = win.XMLHttpRequest.prototype.send;
      win.XMLHttpRequest.prototype.send = function () {
        this.addEventListener('load', function () {
          try {
            if (typeof this.responseText === 'string') {
              const clean = this.responseText.replace(/\\\//g, '/');
              const m = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'\\<>]*)?/gi);
              if (m) m.forEach(u => pushMedia(u, 'stream', targetServer || ''));
            }
          } catch (_) {}
        });
        return origSend.apply(this, arguments);
      };
    }
  }

  function scanDocument(doc, win, targetServer) {
    if (!doc) return;
    hookFrameNetwork(win, targetServer);

    // 1. Open server/source drawer inside VidBolt player
    const allButtons = Array.from(doc.querySelectorAll('button, [role="button"]'));
    if (!win.__vbMenuOpened) {
      const opener = allButtons.find(b => {
        const t = (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
        return t.includes('server') || t.includes('source') || t.includes('provider') || t.includes('cloud');
      });
      if (opener) {
        win.__vbMenuOpened = true;
        dispatchRealClick(opener, win);
      }
    }

    // 2. Read all server items from VidBolt UI
    const items = doc.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="source" i] button, [class*="sheet" i] button'
    );
    items.forEach((el, idx) => {
      const label = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
      const selected = el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        /active|selected|current/i.test(el.className || '');
      pushServer(el.getAttribute('data-id') || idx, label, selected);

      if (targetServer && !win.__vbClickedTarget && label.toLowerCase().includes(targetServer.toLowerCase())) {
        win.__vbClickedTarget = true;
        dispatchRealClick(el, win);
      }
    });

    // 3. Fallback search across all buttons if targetServer wasn't in class-matched list
    if (targetServer && !win.__vbClickedTarget) {
      const matchBtn = allButtons.find(b => {
        const t = (b.textContent || '').trim().toLowerCase();
        return t === targetServer.toLowerCase() || t.includes(targetServer.toLowerCase());
      });
      if (matchBtn) {
        win.__vbClickedTarget = true;
        dispatchRealClick(matchBtn, win);
      }
    }

    // 4. Media tags
    doc.querySelectorAll('video, source').forEach(v => {
      if (v.src) pushMedia(v.src, 'stream', targetServer || '');
    });
    doc.querySelectorAll('track').forEach(t => {
      if (t.src) pushMedia(t.src, 'sub', (targetServer ? targetServer + '|' : '') + (t.label || 'Subtitle'));
    });
  }

  window.__SiteResolver = {
    prepareUrl: (rawUrl) => {
      try {
        const u = new URL(rawUrl);
        if (!u.searchParams.has('autoPlay')) u.searchParams.set('autoPlay', 'true');
        if (!u.searchParams.has('mobileSheets')) u.searchParams.set('mobileSheets', 'true');
        return u.toString();
      } catch (_) {
        return rawUrl;
      }
    },
    tick(targetServer) {
      // Scan top document
      scanDocument(document, window, targetServer);

      // Dive directly into #vidbolt-player iframe (now same-origin!)
      const ifr = document.getElementById('vidbolt-player') || document.querySelector('iframe');
      if (ifr) {
        try {
          const iDoc = ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document);
          if (iDoc) scanDocument(iDoc, ifr.contentWindow, targetServer);
        } catch (_) {}
      }
    }
  };
})();
