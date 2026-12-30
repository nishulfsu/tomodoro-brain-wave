/**
 * Packaging, deployment, and integration tests for Tomodoro — Brainwave Edition.
 *
 * Coverage: service worker precache and cache strategy, web manifest, SVG
 * favicon, Docker/nginx packaging, README documentation, LICENSE retention,
 * legacy-file cleanup, and the UI integration points owned by the UI lead
 * (index.html module script, css/ stylesheets, js/ui.js). Integration
 * assertions live in their own suites so missing concurrent files are easy
 * to attribute.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exists = (rel) => existsSync(path.join(ROOT, rel));
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const listIn = (dir, ext) =>
	exists(dir)
		? readdirSync(path.join(ROOT, dir))
				.filter((name) => name.endsWith(ext))
				.map((name) => `${dir}/${name}`)
		: [];

const EXPECTED_MODULES = [
	'js/ui.js',
	'js/timer.js',
	'js/audio-engine.js',
	'js/pip.js',
	'js/storage.js',
	'js/webhook.js',
	'js/sync.js',
];
const EXPECTED_CSS = ['css/themes.css', 'css/app.css'];
const EXPECTED_ICONS = [
	'icons/icon192.png',
	'icons/icon512.png',
	'icons/maskable192.png',
	'icons/maskable512.png',
	'icons/appletouch.png',
	'icons/favicon.png',
];
const UPSTREAM_COMMIT = '17a5091ae123a4ded92519c6c30e11fe4fb618c7';

describe('packaging deliverables', () => {
	it('ships every packaging and deployment file', () => {
		for (const rel of [
			'sw.js',
			'site.webmanifest',
			'icons/favicon.svg',
			'Dockerfile',
			'nginx.conf',
			'docker-compose.yml',
			'README.md',
			'tests/pwa.test.js',
			'LICENSE.md',
			'package.json',
		]) {
			assert.ok(exists(rel), `${rel} must exist`);
		}
	});
});

describe('service worker', () => {
	const sw = read('sw.js');

	it('uses a versioned cache name and drops the legacy one', () => {
		assert.match(sw, /CACHE_NAME\s*=\s*['"`][^'"`]*\d[^'"`]*['"`]/);
		assert.doesNotMatch(sw, /['"]clock['"]/);
	});

	it('precaches the app shell, every module, stylesheet, manifest, and icon', () => {
		const block = sw.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/);
		assert.ok(block, 'sw.js must define a PRECACHE_URLS list');
		const urls = [...block[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
		for (const required of [
			'./',
			'./index.html',
			'./site.webmanifest',
			'./icons/favicon.svg',
			...EXPECTED_CSS.map((file) => `./${file}`),
			...EXPECTED_MODULES.map((file) => `./${file}`),
			...EXPECTED_ICONS.map((file) => `./${file}`),
		]) {
			assert.ok(urls.includes(required), `precache list must include ${required}`);
		}
		for (const legacy of ['./index.js', './worker.js', './index.css']) {
			assert.ok(!urls.includes(legacy), `precache list must not include legacy ${legacy}`);
		}
	});

	it('precaches every module and stylesheet that exists on disk', () => {
		const block = sw.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/);
		assert.ok(block, 'sw.js must define a PRECACHE_URLS list');
		const urls = new Set([...block[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]));
		for (const rel of [...listIn('js', '.js'), ...listIn('css', '.css')]) {
			assert.ok(urls.has(`./${rel}`), `precache list must include ./${rel}`);
		}
	});

	it('activates with skipWaiting, old-cache cleanup, and clients.claim', () => {
		assert.match(sw, /skipWaiting\s*\(/);
		assert.match(sw, /caches\.keys\s*\(/);
		assert.match(sw, /caches\.delete\s*\(/);
		assert.match(sw, /clients\.claim\s*\(/);
	});

	it('serves same-origin GETs cache-first with a navigation fallback', () => {
		assert.match(sw, /request\.method\s*!==\s*['"]GET['"]/);
		assert.match(sw, /origin\s*!==/);
		assert.match(sw, /mode\s*===\s*['"]navigate['"]/);
		assert.match(sw, /caches\.match\s*\(/);
	});
});

describe('web manifest', () => {
	const manifest = JSON.parse(read('site.webmanifest'));

	it('declares the required identity and display fields', () => {
		assert.equal(manifest.name, 'Tomodoro — Brainwave Edition');
		assert.equal(manifest.short_name, 'Tomodoro');
		assert.equal(manifest.start_url, './');
		assert.equal(manifest.scope, './');
		assert.equal(manifest.display, 'standalone');
		assert.equal(manifest.theme_color, '#222230');
		assert.equal(manifest.background_color, '#222230');
	});

	it('lists the any and maskable icon set', () => {
		const icons = manifest.icons || [];
		const srcsFor = (purpose) =>
			icons.filter((icon) => icon.purpose === purpose).map((icon) => icon.src).sort();
		assert.deepEqual(srcsFor('any'), ['./icons/icon192.png', './icons/icon512.png']);
		assert.deepEqual(srcsFor('maskable'), [
			'./icons/maskable192.png',
			'./icons/maskable512.png',
		]);
		for (const icon of icons) {
			assert.equal(icon.type, 'image/png');
			assert.ok(exists(icon.src.replace(/^\.\//, '')), `icon file ${icon.src} must exist`);
		}
	});
});

describe('SVG favicon', () => {
	it('is a valid standalone SVG', () => {
		const svg = read('icons/favicon.svg');
		assert.match(svg, /^<svg[\s>]/);
		assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
		assert.match(svg, /viewBox="0 0 64 64"/);
		assert.match(svg, /<\/svg>\s*$/);
	});
});

describe('Docker deployment', () => {
	it('builds a static nginx:alpine image', () => {
		const dockerfile = read('Dockerfile');
		const firstLine = dockerfile.split(/\r?\n/)[0] || '';
		if (/syntax=/i.test(firstLine)) {
			assert.match(firstLine, /^#\s*syntax=/, 'Dockerfile parser directive must start with #');
		}
		assert.match(dockerfile, /FROM\s+nginx:alpine/);
		assert.match(dockerfile, /EXPOSE\s+80/);
		assert.match(
			dockerfile,
			/COPY\s+nginx\.conf\s+\/etc\/nginx\/conf\.d\/default\.conf/,
		);
		assert.match(dockerfile, /COPY[^\n]*\/usr\/share\/nginx\/html/);
		assert.match(dockerfile, /COPY[^\n]*(css|js|icons)\/[^\n]*\/usr\/share\/nginx\/html/);
	});

	it('configures nginx MIME types, fallback, and cache policy', () => {
		const conf = read('nginx.conf');
		assert.match(conf, /text\/javascript\s+js\s+mjs\s*;/);
		assert.match(conf, /application\/manifest\+json\s+webmanifest\s*;/);
		for (const [mime, ext] of [
			['text/css', 'css'],
			['text/html', 'html'],
			['application/json', 'json'],
			['image/png', 'png'],
			['image/svg\\+xml', 'svg'],
			['image/x-icon', 'ico'],
			['image/webp', 'webp'],
			['font/woff2', 'woff2'],
		]) {
			assert.match(conf, new RegExp(`${mime}\\s+${ext}\\s*;`), `nginx must map .${ext} to ${mime}`);
		}
		assert.match(conf, /try_files\s+\$uri\s+\$uri\/\s+\/index\.html\s*;/);
		assert.match(conf, /location\s*=\s*\/sw\.js\s*\{[^}]*no-cache/);
		assert.match(conf, /location\s*=\s*\/index\.html\s*\{[^}]*no-cache/);
	});

	it('exposes a configurable host port in docker-compose with valid YAML indentation', () => {
		const compose = read('docker-compose.yml');
		assert.doesNotMatch(compose, /^\t/m, 'docker-compose.yml must use spaces, not tabs');
		assert.match(compose, /build:\s*\./);
		assert.match(compose, /"\$\{TOMODORO_PORT:-8470\}:80"/);
		assert.match(compose, /restart:\s*unless-stopped/);

		const syncCompose = read('docker-compose.sync.yml');
		assert.doesNotMatch(syncCompose, /^\t/m, 'docker-compose.sync.yml must use spaces, not tabs');
		assert.match(syncCompose, /server\/sync-server\.js/);
	});
});

describe('README documentation', () => {
	const doc = read('README.md');

	it('documents presets, shortcuts, PiP, and offline behaviour', () => {
		for (const needle of [
			'Gamma',
			'40 Hz',
			'Beta',
			'16 Hz',
			'Alpha',
			'10 Hz',
			'Theta',
			'6 Hz',
			'Delta',
			'2.5 Hz',
		]) {
			assert.ok(doc.includes(needle), `README must mention preset value ${needle}`);
		}
		assert.ok(doc.includes('Space'), 'README must list the Space shortcut');
		assert.match(doc, /Picture-in-Picture|PiP/);
		assert.match(doc, /offline/i);
		assert.match(doc, /HTTPS/);
		assert.match(doc, /localhost/);
	});

	it('documents the webhook payload, CORS caveat, and data export', () => {
		assert.ok(doc.includes('session_complete'));
		assert.ok(doc.includes('durationSec'));
		assert.ok(doc.includes('completedAt'));
		assert.match(doc, /CORS/i);
		assert.match(doc, /CSV/);
		assert.match(doc, /backup/i);
	});

	it('documents Docker usage, port env, tests, structure, and attribution', () => {
		assert.match(doc, /TOMODORO_PORT/);
		assert.match(doc, /docker compose|docker-compose/);
		assert.match(doc, /npm test|node --test/);
		assert.match(doc, /lazy-guy/);
		assert.ok(doc.includes(UPSTREAM_COMMIT), 'README must reference the upstream commit');
		assert.match(doc, /MIT/);
	});
});

describe('license retention', () => {
	it('keeps the original MIT license and copyright', () => {
		const license = read('LICENSE.md');
		assert.match(license, /MIT License/);
		assert.match(license, /Copyright \(c\) 2022 lazy-guy/);
		assert.match(license, /Permission is hereby granted/);
	});
});

describe('legacy cleanup', () => {
	it('removes the pre-refactor monolith files', () => {
		for (const legacy of ['index.js', 'worker.js', 'index.css']) {
			assert.ok(!exists(legacy), `${legacy} must be removed in the modular rewrite`);
		}
	});
});

describe('UI integration (owned concurrently — failures here mean UI files have not landed yet)', () => {
	it('ships the stylesheet pair and the UI module', () => {
		for (const rel of ['index.html', 'js/ui.js', ...EXPECTED_CSS, ...EXPECTED_MODULES]) {
			assert.ok(exists(rel), `${rel} must exist (UI lead deliverable)`);
		}
	});

	it('loads the app through a single ES module entry point', () => {
		const html = read('index.html');
		const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
		const moduleTag = tags.find((tag) => /type\s*=\s*["']module["']/i.test(tag));
		assert.ok(moduleTag, 'index.html must include a <script type="module">');
		assert.match(
			moduleTag,
			/src\s*=\s*["']\.\/js\/ui\.js["']/i,
			'module script must point at ./js/ui.js',
		);
	});

	it('has no external runtime or CDN dependencies', () => {
		const html = read('index.html');
		const external = [
			...html.matchAll(/<(script|link)\b[^>]*(src|href)\s*=\s*["']https?:\/\/[^"']+["']/gi),
		].map((m) => m[0]);
		assert.deepEqual(external, [], 'index.html must not load runtime assets from external URLs');
		for (const mod of EXPECTED_MODULES) {
			if (!exists(mod)) continue;
			const src = read(mod);
			const specifiers = [
				...src.matchAll(/\bimport\s+(?:[^'"]*?\bfrom\s+)?['"]([^'"]+)['"]/g),
				...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
			].map((m) => m[1]);
			for (const spec of specifiers) {
				assert.ok(
					spec.startsWith('./') || spec.startsWith('../'),
					`${mod} may only import relative paths, found ${spec}`,
				);
			}
		}
	});
});