(function () {
  'use strict';
  // No platform URL: no SDK download, requests, listeners or authentication changes.
  var params = new URLSearchParams(location.search);
  // The event page is a same-origin child of the authenticated lobby.
  if (location.pathname === "/joker.html" && window !== parent) {
    try {
      if (parent.KillexPlatformSession && parent.JokerTransition?.ownsFrame(window)) {
        window.KillexPlatformSession = parent.KillexPlatformSession;
        window.fetch = parent.fetch.bind(parent);
        return;
      }
    } catch (_) { /* A platform iframe can have a cross-origin parent. */ }
  }
  if (!params.has('vk_app_id') && !params.has('sign') && !params.has('vk_client') && !params.has('social_launch')) return;
  var nativeFetch = window.fetch.bind(window), ticket = null, platform = null;
  var loginFailure = null;
  var launch = location.search, storageKey = 'heroether.social-session.v1';
  function bounded(promise, milliseconds) {
    return new Promise(function (resolve,reject) {
      var timer=setTimeout(function(){reject(Error('Открой игру заново из социальной сети.'));},milliseconds);
      promise.then(function(value){clearTimeout(timer);resolve(value);},function(error){clearTimeout(timer);reject(error);});
    });
  }
  function sdk() {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      var timeout = setTimeout(function () { reject(Error('Не удалось связаться с площадкой. Открой игру заново.')); }, 15000);
      script.src = '/vendor/vk-bridge/browser.min.js';
      script.onload = function () { clearTimeout(timeout); resolve(window.vkBridge); };
      script.onerror = function () { clearTimeout(timeout); reject(Error('Не удалось загрузить игру. Попробуй ещё раз.')); };
      document.head.appendChild(script);
    });
  }
  var viewHidden = false;
  function onViewEvent(event) {
    var type = event.detail?.type;
    if (type !== 'VKWebAppViewHide' && type !== 'VKWebAppViewRestore') return;
    var hidden = type === 'VKWebAppViewHide';
    if (viewHidden === hidden) return;
    viewHidden = hidden;
    document.dispatchEvent(new Event('killex:platform-visibility'));
    for (var frame of document.querySelectorAll('iframe')) {
      if (window.JokerTransition?.ownsFrame(frame.contentWindow))
        frame.contentDocument?.dispatchEvent(new Event('killex:platform-visibility'));
    }
  }
  var maintenancePage = document.documentElement.dataset.maintenance === 'true';
  var ready = sdk().then(function (bridge) {
    if (!bridge || !bridge.send) throw Error('Открой игру заново из социальной сети.');
    if (!maintenancePage) bridge.subscribe?.(onViewEvent);
    return bounded(bridge.send('VKWebAppInit', {}),15000).then(function () {
      // Release the host splash even while profile creation and login are closed.
      if (maintenancePage) return null;
      if (params.has('social_launch') && !params.has('sign')) {
        var saved; try {saved=JSON.parse(sessionStorage.getItem(storageKey));} catch (_) {}
        if (!saved || !/^[a-f0-9]{64}$/.test(saved.ticket || '') || !Number.isFinite(saved.expiresAt) || saved.expiresAt<=Date.now()) {
          loginFailure = 'expired';
          throw Error('Открой игру заново из приложения, в котором ты её запустил.');
        }
        ticket=saved.ticket;platform=saved.network;launch=null;
        return null;
      }
      return bounded(nativeFetch('/api/platform/session', { method:'POST', credentials:'omit', cache:'no-store',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({launch:launch}) }),15000);
    });
  }).then(function (response) {
    if (!response) return;
    if (response.status === 401) loginFailure = 'rejected';
    return response.json().then(function (data) {
      if (!response.ok || !/^[a-f0-9]{64}$/.test(data.ticket || '')) throw Error(data.error || 'Не удалось войти в игру.');
      ticket = data.ticket; platform = data.network; launch = null;
      // Signed launch values must not leak via links, referrers or copied URLs.
      try {
        sessionStorage.setItem(storageKey,JSON.stringify({ticket:ticket,network:platform,expiresAt:data.expiresAt}));
        history.replaceState(null, '', location.pathname + '?social_launch=1' + location.hash);
      } catch (_) { /* Cookie/storage-blocking browsers still work until the page closes. */ }
    });
  });
  ready.catch(function () { if (!loginFailure) loginFailure = 'unavailable'; });
  if (maintenancePage) return;
  window.KillexPlatformSession = Object.freeze({ ready:ready,
    loginFailure:function () {return loginFailure;},
    viewHidden:function () {return viewHidden;},
    network:function () {return platform;},
    async portrait(userId) {
      const id = Number(userId);
      if (platform !== "vk" || !Number.isSafeInteger(id) || id <= 0 || String(id) !== userId) return;
      try {
        const info = await bounded(window.vkBridge.send("VKWebAppGetUserInfo", { user_id: id }), 5000);
        if (info?.id !== id || info.deactivated || (info.is_closed && !info.can_access_closed)) return;
        const url = new URL(info.photo_200 || info.photo_100);
        if (url.protocol !== "https:" || url.port || url.username || url.password ||
            !/(^|\.)(userapi\.com|vkuserphoto\.(ru|net)|vkusercdn\.(ru|net)|vk\.ru|vk\.com)$/.test(url.hostname) ||
            /\/(camera|deactivated)([_-]\d+)?\.[a-z]+$/i.test(url.pathname)) return;
        return url.href;
      } catch { /* An unavailable VK photo leaves the equipped portrait in place. */ }
    },
    socketProtocols:function () { return ticket ? ['killex-session.' + ticket] : []; }
  });
  window.fetch = function (input, options) {
    var url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/api/admin/') || url.pathname === '/api/service-status') return nativeFetch(input, options);
    return ready.then(function () {
      var headers = new Headers(options && options.headers || (input instanceof Request ? input.headers : undefined));
      headers.set('Authorization', 'Bearer ' + ticket);
      const request = nativeFetch(input, Object.assign({}, options, {headers:headers, credentials:'omit'}));
      if (url.pathname !== '/api/profile') return request;
      return request.then(function (response) {
        if (response.status === 401) loginFailure = 'expired';
        if (response.ok) loginFailure = null;
        return response;
      });
    });
  };
})();
