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
    if (/^(play|pause|settings|quality|subtitles|cc|audio|auto|1080p|720p|480p|360p|close|cancel|server|servers)$/i.test(clean)) return;
    const k = clean.toLowerCase();
    if (seenServers.has(k)) return;
    seenServers.add(k);
    try { AndroidBridge.onServer(String(id || clean), clean, Boolean(isSelected)); } catch (_) {}
  }

  function parsePayloadForServersAndMedia(payload, targetServer) {
    if (!payload) return;
    let obj = payload;
    if (typeof payload === 'string') {
      if (payload.includes('.m3u8') || payload.includes('.mp4')) {
        const m = payload.replace(/\\\//g, '/').match(/https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'\\<>]*)?/gi);
        if (m) m.forEach(u => pushMedia(u, 'stream', targetServer || ''));
      }
      try { obj = JSON.parse(payload); } catch (_) { return; }
    }
    if (!obj || typeof obj !== 'object') return;

    // Extract server arrays from postMessage or API JSON
    const candidates = [
      obj.servers, obj.providers, obj.sources, obj.list,
      obj.data && obj.data.servers, obj.data && obj.data.providers, obj.data && obj.data.sources
    ];
    candidates.forEach(arr => {
      if (!Array.isArray(arr)) return;
      arr.forEach((item, idx) => {
        if (typeof item === 'string') {
          pushServer(idx, item, false);
        } else if (item && typeof item === 'object') {
          const sId = item.id || item.serverId || item.key || item.slug || idx;
          const sName = item.name || item.label || item.title || item.server || item.provider;
          const isSel = Boolean(item.active || item.selected || item.current);
          if (sName) pushServer(sId, sName, isSel);
          const sUrl = item.url || item.file || item.src || item.streamUrl;
          if (sUrl && (!targetServer || (sName && sName.toLowerCase().includes(targetServer.toLowerCase())))) {
            pushMedia(sUrl, 'stream', sName || targetServer || '');
          }
        }
      });
    });

    // Direct stream / subtitle fields
    const streamUrl = obj.streamUrl || obj.url || obj.file || obj.src || (obj.data && obj.data.url);
    if (typeof streamUrl === 'string' && /\.(m3u8|mp4|mpd)/i.test(streamUrl)) {
      pushMedia(streamUrl, 'stream', obj.server || obj.provider || targetServer || '');
    }

    const subs = obj.subtitles || obj.tracks || (obj.data && obj.data.subtitles);
    if (Array.isArray(subs)) {
      subs.forEach(s => {
        const u = s && (s.url || s.file || s.src);
        if (u) pushMedia(u, 'sub', (targetServer ? targetServer + '|' : '') + (s.label || s.lang || 'Subtitle'));
      });
    }
  }

  function setupMessageBridge() {
    if (window.__vbMsgHooked) return;
    window.__vbMsgHooked = true;

    window.addEventListener('message', function (ev) {
      parsePayloadForServersAndMedia(ev.data, window.__vbTargetServer || '');
    });
  }

  function queryPlayerIframe(targetServer) {
    const ifr = document.querySelector('iframe');
    if (!ifr || !ifr.contentWindow) return;

    // Ask VidBolt iframe for its server list via standard player postMessage events
    if (!window.__vbAskedServers) {
      window.__vbAskedServers = true;
      const probes = [
        { type: 'getServers' },
        { type: 'get-servers' },
        { type: 'mobile-panel', open: true },
        { event: 'getServers' },
        { action: 'getServers' }
      ];
      probes.forEach(msg => {
        try { ifr.contentWindow.postMessage(msg, '*'); } catch (_) {}
      });
    }

    // If switching server, notify iframe via postMessage
    if (targetServer && !window.__vbSentSwitch) {
      window.__vbSentSwitch = true;
      const switchMsgs = [
        { type: 'selectServer', server: targetServer, name: targetServer },
        { type: 'switch-server', server: targetServer, name: targetServer },
        { type: 'changeServer', server: targetServer, name: targetServer },
        { action: 'selectServer', server: targetServer }
      ];
      switchMsgs.forEach(msg => {
        try { ifr.contentWindow.postMessage(msg, '*'); } catch (_) {}
      });
    }
  }

  function hookNetwork(targetServer) {
    if (window.__vbNetHooked) return;
    window.__vbNetHooked = true;

    if (window.fetch) {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          res.clone().text().then(txt => parsePayloadForServersAndMedia(txt, targetServer || '')).catch(() => {});
        } catch (_) {}
        return res;
      };
    }

    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') {
            parsePayloadForServersAndMedia(this.responseText, targetServer || '');
          }
        } catch (_) {}
      });
      return origSend.apply(this, arguments);
    };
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
      window.__vbTargetServer = targetServer || '';
      setupMessageBridge();
      hookNetwork(targetServer);
      queryPlayerIframe(targetServer);

      // Direct DOM scan (works if script also runs inside same-origin frame)
      document.querySelectorAll('[data-server], [data-provider], [class*="server" i] button').forEach((el, idx) => {
        const label = (el.getAttribute('data-server') || el.textContent || '').trim();
        pushServer(el.getAttribute('data-id') || idx, label, el.classList.contains('active'));
        if (targetServer && label.toLowerCase().includes(targetServer.toLowerCase())) {
          try { el.click(); } catch (_) {}
        }
      });

      document.querySelectorAll('video, source').forEach(v => {
        if (v.src) pushMedia(v.src, 'stream', targetServer || '');
      });
    }
  };
})();
