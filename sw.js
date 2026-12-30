/**
 * Service worker for Tomodoro — Brainwave Edition.
 *
 * Precaches every static asset under a versioned cache key so each deploy
 * invalidates the old cache cleanly. Same-origin GET requests are served
 * cache-first; navigation requests fall back to the cached app shell so the
 * app keeps working fully offline.
 */

const CACHE_NAME = 'tomodoro-v2.1.0';

const PRECACHE_URLS = [
	'./',
	'./index.html',
	'./css/themes.css',
	'./css/app.css',
	'./js/ui.js',
	'./js/timer.js',
	'./js/audio-engine.js',
	'./js/pip.js',
	'./js/storage.js',
	'./js/webhook.js',
	'./js/sync.js',
	'./site.webmanifest',
	'./icons/favicon.svg',
	'./icons/icon192.png',
	'./icons/icon512.png',
	'./icons/maskable192.png',
	'./icons/maskable512.png',
	'./icons/appletouch.png',
	'./icons/favicon.png',
];

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE_NAME);
			await cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' })));
			await self.skipWaiting();
		})(),
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(
				keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
			);
			await self.clients.claim();
		})(),
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;
	if (url.pathname.startsWith('/api/')) return;

	if (request.mode === 'navigate') {
		event.respondWith(handleNavigation(request));
		return;
	}

	event.respondWith(cacheFirst(request));
});

/** Cache-first with a runtime-cache top-up for same-origin assets. */
async function cacheFirst(request) {
	const cached = await caches.match(request);
	if (cached) return cached;

	const response = await fetch(request);
	if (response && response.ok) {
		const cache = await caches.open(CACHE_NAME);
		await cache.put(request, response.clone());
	}
	return response;
}

/** Cache-first for navigations; offline fallback to the cached app shell. */
async function handleNavigation(request) {
	const cached = await caches.match(request);
	if (cached) return cached;

	try {
		return await fetch(request);
	} catch {
		const fallback = await caches.match('./index.html');
		if (fallback) return fallback;
		return new Response('Tomodoro is offline and the app shell is not cached yet.', {
			status: 503,
			headers: { 'Content-Type': 'text/plain; charset=utf-8' },
		});
	}
}