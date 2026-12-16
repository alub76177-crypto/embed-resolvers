(function () {
  if (window.__VidboltLoaded) return;
  window.__VidboltLoaded = true;

  const seenStreams = new Set();
  const seenServers = new Set();
  let initialStreamUrl = '';
  let probedBtnIndex = 0;

  const KNOWN_SERVERS = ['orion', 'celero', 'nova', 'comet', 'callisto', 'quantum', 'vega', 'dracula', 'stray', 'titan', 'atlas', 'apollo', 'zeus', 'phoenix'];
  const LANG_WORDS = /\b(english|hindi|spanish|español|french|français|german|deutsch|arabic|portuguese|português|russian|japanese|korean|chinese|mandarin|cantonese|italian|italiano|turkish|indonesian|vietnamese|thai|polish|dutch|swedish|norwegian|danish|finnish|greek|hebrew|czech|hungarian|romanian|ukrainian|malay|tamil|telugu|bengali|marathi|urdu|punjabi|gujarati|original|dub|dubbed|sub|subtitles?|captions?|audio|track|stereo|surround|5\.1|aac|cc|sdh|forced)\b/i;

  function isNoiseLabel(text) {
    const t = (text || '').trim();
    if (!t || t.length < 2 || t.length > 26) return true;
    if (/^\d+(\.\d+)?x$/i.test(t)) return true;
    if (/^(normal|fit|fill|stretch|zoom|off|on|auto|none|default|play|pause|settings|quality|close|cancel|server|servers|source|sources|back|next|prev|previous|episodes|seasons|speed|aspect|ratio|1080p|720p|480p|360p|240p|4k|hd|sd)$/i.test(t)) return true;
    if (/^(season|episode|ep|s|e)\s*\d+$/i.test(t)) return true;
    if (/^\d{1,4}$/.test(t)) return true;
    if (LANG_WORDS.test(t)) return true;
    if (/[()\[\]]/.test(t)) return true;
    return false;
  }

  function promoteToMasterHls(url) {
    // vidbolt.cymru uses master.m3u8 at the /v/main/ level, while sub-variants use /video/720p/index.m3u8
    if (/\/video\/\d+p\/index\.m3u8/i.test(url)) {
      return url.replace(/\/video\/\d+p\/index\.m3u8/i, '/master.m3u8');
    }
    return url.replace(/\/(tiles_|video_|track_|audio_)[^/]+\.m3u8/i, '/index.m3u8');
  }

  function isSubPlaylistOnly(url) {
    return /\/(video|audio)\/\d+p\/index\.m3u8/i.test(url) || /\/(audio|seg|chunk|frag)-/i.test(url);
  }

  function pushMedia(url, type, label) {
    if (!url || typeof url !== 'string') return;
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    let clean = url.replace(/\\\//g, '/').trim();
    if (/\.(php|html|htm)(\?|$)/i.test(clean)) return;

    if (type === 'stream') {
      clean = promoteToMasterHls(clean);
      if (isSubPlaylistOnly(clean)) return;
    }

    const key = type + '|' + clean + '|' + (label || '');
    if (seenStreams.has(key)) return;
    seenStreams.add(key);
    try { AndroidBridge.onMedia(clean, type, label || ''); } catch (_) {}
  }

  function pushServer(id, name, isSelected) {
    const clean = (name || '').trim().replace(/\s+/g, ' ');
    if (isNoiseLabel(clean)) return;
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
      const x = rect.left + (rect.width / 2 || 10);
      const y = rect.top + (rect.height / 2 || 10);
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

  function parseAnyJson(raw, targetServer) {
    if (!raw || typeof raw !== 'string') return;
    const clean = raw.replace(/\\\//g, '/');

    if (targetServer && !window.__vbClickedTarget) return;

    const m3u8s = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'\\<>]*)?/gi);
    if (m3u8s) {
      m3u8s.forEach(u => {
        const master = promoteToMasterHls(u);
        if (!targetServer && !initialStreamUrl) initialStreamUrl = master;
        if (!targetServer || master !== initialStreamUrl) {
          pushMedia(master, 'stream', targetServer || '');
        }
      });
    }

    const subs = clean.match(/https?:\/\/[^\s"'\\<>]+\.(?:vtt|srt)(?:\?[^\s"'\\<>]*)?/gi);
    if (subs) {
      subs.forEach(u => pushMedia(u, 'sub', (targetServer ? targetServer + '|' : '') + 'Subtitle'));
    }

    try {
      const obj = JSON.parse(clean);
      const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach((item, idx) => {
            if (item && typeof item === 'object') {
              const sName = item.name || item.label || item.title || item.server || item.provider || item.source;
              const sId = item.id || item.serverId || item.key || item.slug || idx;
              const sUrl = item.url || item.file || item.src || item.streamUrl || item.link;
              if (sName && typeof sName === 'string') {
                pushServer(sId, sName, Boolean(item.active || item.selected));
              }
              if (sUrl && typeof sUrl === 'string' && /\.(m3u8|mp4|mpd)/i.test(sUrl)) {
                if (!targetServer || (sName && sName.toLowerCase().includes(targetServer.toLowerCase()))) {
                  pushMedia(sUrl, 'stream', sName || targetServer || '');
                }
              }
            }
            walk(item);
          });
        } else {
          Object.values(node).forEach(walk);
        }
      };
      walk(obj);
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
          res.clone().text().then(txt => parseAnyJson(txt, targetServer || '')).catch(() => {});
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
              parseAnyJson(this.responseText, targetServer || '');
            }
          } catch (_) {}
        });
        return origSend.apply(this, arguments);
      };
    }
  }

  function scanDocument(doc, win, targetServer) {
    if (!doc || !doc.body) return;
    hookFrameNetwork(win, targetServer);

    const vid = doc.querySelector('video');
    if (vid && !win.__vbClickedTarget) {
      dispatchRealClick(vid, win);
    }

    const buttons = Array.from(doc.querySelectorAll('button, [role="button"]'));

    const sheetItems = Array.from(doc.querySelectorAll(
      '[data-server], [data-provider], [data-source], [role="menuitem"], [role="option"], [class*="server" i] button, [class*="server" i] [role="button"], [class*="source" i] button, [class*="sheet" i] button, [class*="drawer" i] button'
    ));

    const validServerItems = sheetItems.filter(el => {
      const lbl = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
      return !isNoiseLabel(lbl);
    });

    const hasServerSheetOpen = validServerItems.some(el => {
      const lbl = (el.getAttribute('data-server') || el.textContent || '').trim().toLowerCase();
      return el.hasAttribute('data-server') || KNOWN_SERVERS.some(k => lbl.includes(k));
    });

    if (!hasServerSheetOpen && buttons.length > 0 && !win.__vbClickedTarget) {
      const namedOpener = buttons.find(btn => {
        const txt = (btn.textContent || btn.getAttribute('aria-label') || btn.getAttribute('title') || '').toLowerCase();
        return txt.includes('server') || txt.includes('source') || txt.includes('provider') || txt.includes('orion');
      });
      if (namedOpener) {
        dispatchRealClick(namedOpener, win);
      } else {
        const topIconButtons = buttons.filter(btn => {
          const rect = btn.getBoundingClientRect();
          const txt = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
          return !txt && rect.width > 0 && rect.top >= 0 && rect.top < 150;
        });
        if (topIconButtons.length > 0) {
          const btnToTry = topIconButtons[probedBtnIndex % topIconButtons.length];
          probedBtnIndex++;
          dispatchRealClick(btnToTry, win);
        }
      }
    }

        if (hasServerSheetOpen) {
      let anySelected = false;
      validServerItems.forEach((el, idx) => {
        const label = (el.getAttribute('data-server') || el.getAttribute('data-provider') || el.textContent || '').trim();
        const selected = el.getAttribute('aria-selected') === 'true' ||
          el.getAttribute('aria-checked') === 'true' ||
          /active|selected|current|bg-primary|border-primary/i.test(el.className || '');
        if (selected) anySelected = true;
        pushServer(el.getAttribute('data-id') || idx, label, selected || (!anySelected && idx === 0));

        if (targetServer && !win.__vbClickedTarget && label.toLowerCase().includes(targetServer.toLowerCase())) {
          win.__vbClickedTarget = true;
          win.__vbClickTime = Date.now();
          try { AndroidBridge.onServer(el.getAttribute('data-id') || String(idx), label, true); } catch (_) {}
          dispatchRealClick(el, win);
        }
      });
    }


    if (targetServer && !win.__vbClickedTarget) {
      const matchBtn = buttons.find(b => {
        const t = (b.textContent || '').trim().toLowerCase();
        return !isNoiseLabel(t) && (t === targetServer.toLowerCase() || t.includes(targetServer.toLowerCase()));
      });
      if (matchBtn) {
        win.__vbClickedTarget = true;
        win.__vbClickTime = Date.now();
        dispatchRealClick(matchBtn, win);
      }
    }

    if (targetServer && (!win.__vbClickedTarget || (Date.now() - (win.__vbClickTime || 0)) < 1200)) {
      return;
    }

    doc.querySelectorAll('video, source').forEach(v => {
      if (v.src) {
        const master = promoteToMasterHls(v.src);
        if (!targetServer || master !== initialStreamUrl) {
          pushMedia(master, 'stream', targetServer || '');
        }
      }
    });
    doc.querySelectorAll('track').forEach(t => {
      if (t.src) pushMedia(t.src, 'sub', (targetServer ? targetServer + '|' : '') + (t.label || 'Subtitle'));
    });
  }

  function attachIframeEarly(targetServer) {
    const ifr = document.getElementById('vidbolt-player') || document.querySelector('iframe');
    if (!ifr) return;
    try {
      if (ifr.contentWindow) hookFrameNetwork(ifr.contentWindow, targetServer);
      if (!ifr.__vbLoadHooked) {
        ifr.__vbLoadHooked = true;
        ifr.addEventListener('load', () => {
          try {
            if (ifr.contentWindow) {
              hookFrameNetwork(ifr.contentWindow, targetServer);
              const d = ifr.contentDocument || ifr.contentWindow.document;
              if (d) scanDocument(d, ifr.contentWindow, targetServer);
            }
          } catch (_) {}
        });
      }
    } catch (_) {}
  }

  window.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') parseAnyJson(ev.data, window.__vbTarget || '');
    else if (ev.data && typeof ev.data === 'object') parseAnyJson(JSON.stringify(ev.data), window.__vbTarget || '');
  });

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
      window.__vbTarget = targetServer || '';
      attachIframeEarly(targetServer);
      scanDocument(document, window, targetServer);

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
