// 页面和模块按这一修订号整批更新。
const REVISION = '2.0.1';
const CACHE_NAME = `web-clipboard-v${REVISION}`;
const APP_SHELL = `/app-shell/${REVISION}`;
const ASSETS = [
  '/',
  '/index.html',
  '/share.html',
  '/style.css',
  '/theme.js',
  '/utils.js',
  `${APP_SHELL}/utils.js`,
  '/cache.js',
  `${APP_SHELL}/style.css`,
  `${APP_SHELL}/app.js`,
  `${APP_SHELL}/share.js`,
  '/manifest.json',
  '/heic2any.min.js',
  '/favicon.svg',
  '/socket.io/socket.io.js',
  `${APP_SHELL}/js/config.js`,
  `${APP_SHELL}/js/state.js`,
  `${APP_SHELL}/js/client.js`,
  `${APP_SHELL}/js/api.js`,
  `${APP_SHELL}/js/socket.js`,
  `${APP_SHELL}/js/selection.js`,
  `${APP_SHELL}/js/batch-actions.js`,
  `${APP_SHELL}/js/plugin-manager.js`,
  `${APP_SHELL}/js/plugins/image-stitch/index.js`,
  `${APP_SHELL}/js/plugins/image-stitch/stitch.js`,
  `${APP_SHELL}/js/media/image-process.js`,
  `${APP_SHELL}/js/media/clipboard.js`,
  `${APP_SHELL}/js/components/action-menu.js`,
  `${APP_SHELL}/js/components/display-name.js`,
  `${APP_SHELL}/js/components/message-item.js`,
  `${APP_SHELL}/js/components/groups.js`,
  `${APP_SHELL}/js/components/modals.js`,
  `${APP_SHELL}/js/components/collection-modal.js`,
  `${APP_SHELL}/js/components/share-modal.js`
];

// 安装 Service Worker 并预缓存核心静态资产
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS.map((asset) => new Request(new URL(asset, self.location.origin), { cache: 'reload' })));
    })
  );
});

// 激活并清理旧版本的缓存
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('清理旧缓存:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  // 仅处理同源 GET 请求
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  // 安全排除：API、大文件上传目录、Socket.IO 连接以及管理端页面
  // （管理端入口是否可用由服务端按 ADMIN_PASSWORD 决定，不能被缓存"复活"）
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/collect/') ||
    url.pathname.startsWith('/collect.') ||
    url.pathname.startsWith('/uploads/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname === '/admin' ||
    url.pathname === '/admin.html' ||
    url.pathname === '/admin.js' ||
    url.pathname === '/admin.css'
  ) {
    return;
  }

  if (ASSETS.includes(url.pathname)) {
    e.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      return (await cache.match(url.pathname)) || fetch(e.request);
    }));
    return;
  }

  e.respondWith(
    caches.match(e.request).then((cachedResponse) => {
      if (cachedResponse) {
        // 静态资产：缓存优先返回，同时后台默默 fetch 更新最新版本缓存
        fetch(e.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, networkResponse));
          }
        }).catch(() => { });
        return cachedResponse;
      }
      // 未命中：走网络并回写运行时缓存（仅缓存同源成功响应）
      return fetch(e.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
        }
        return networkResponse;
      });
    })
  );
});
