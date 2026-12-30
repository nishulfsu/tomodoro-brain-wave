/**
 * Picture-in-Picture controller for Tomodoro (Brainwave Edition).
 *
 * Preferred path: Document Picture-in-Picture (Chromium) with a dedicated,
 * interactive mini timer. Fallback: a canvas rendered at 10 fps, captured to a
 * video stream for native video PiP when available, plus an in-page floating
 * mini player with working Play/Pause, Skip and Reset controls.
 *
 * Nothing in this module throws to the console when PiP APIs are missing:
 * every platform call is feature-detected and guarded.
 */

import { MODE_LABELS, formatTime } from "./timer.js";

export const PIP_METHODS = Object.freeze(["auto", "document", "canvas"]);
const TIMER_EVENTS = ["tick", "start", "pause", "reset", "complete", "skip", "modechange", "configchange", "restore"];

const DEFAULT_THEME = {
	background: "#222230",
	surface: "#333340",
	text: "#eeeeff",
	accent: "#b2b2ff",
	focus: "#d64f4f",
	short: "#26baba",
	long: "#5fbbe6",
};

const MODE_COLORS = { focus: "focus", short: "short", long: "long" };

const PLAY_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.53.85l10-6.5a1 1 0 0 0 0-1.7l-10-6.5A1 1 0 0 0 8 5.5Z" fill="currentColor"/></svg>';
const PAUSE_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>';
const SKIP_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.8v12.4a1 1 0 0 0 1.55.83l8.2-6.2a1 1 0 0 0 0-1.66l-8.2-6.2A1 1 0 0 0 5 5.8Z" fill="currentColor"/><rect x="16.5" y="5" width="2.5" height="14" rx="1" fill="currentColor"/></svg>';
const RESET_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5a7 7 0 1 0 6.6 9.3 1 1 0 0 1 1.9.6A9 9 0 1 1 12 3a1 1 0 0 1 .7.3L16 6.6V3a1 1 0 0 1 2 0v5.5a1 1 0 0 1-1 1h-5.5a1 1 0 0 1 0-2h2.3l-2.1-1.8A1 1 0 0 1 12 5Z" fill="currentColor"/></svg>';
const CLOSE_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z" fill="currentColor"/></svg>';

const PIP_STYLES = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; }
body {
	background: var(--bgcolor, #222230);
	color: var(--color, #eeeeff);
	font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	overflow: hidden;
	user-select: none;
}
.pomo-pip {
	height: 100%;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: space-between;
	gap: 6px;
	padding: 16px 18px 12px;
	background:
		radial-gradient(120% 80% at 50% 0%, color-mix(in srgb, var(--mode-color, #d64f4f) 16%, transparent), transparent 65%),
		var(--bgcolor, #222230);
}
.pomo-pip[data-mode="focus"] { --mode-color: var(--focus, #d64f4f); }
.pomo-pip[data-mode="short"] { --mode-color: var(--short, #26baba); }
.pomo-pip[data-mode="long"] { --mode-color: var(--long, #5fbbe6); }
.pip-head { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pip-mode {
	display: inline-flex; align-items: center; gap: 7px;
	font-size: 12px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase;
	color: var(--mode-color);
}
.pip-mode::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; box-shadow: 0 0 10px currentColor; }
.pip-round { font-size: 12px; opacity: 0.65; font-variant-numeric: tabular-nums; }
.pip-stage { position: relative; display: grid; place-items: center; width: 178px; height: 178px; }
.pip-ring { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); }
.pip-ring circle { fill: none; stroke-width: 6; }
.pip-ring .pip-track { stroke: var(--color, #eeeeff); opacity: 0.1; }
.pip-ring .pip-progress { stroke: var(--mode-color); stroke-linecap: round; stroke-dasharray: 100; transition: stroke-dashoffset 0.2s linear; }
.pip-time { font-size: 44px; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; line-height: 1; }
.pip-paused { font-size: 10px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; opacity: 0.6; margin-top: 4px; }
.pip-task {
	max-width: 100%; display: flex; align-items: center; gap: 7px;
	padding: 6px 12px; border-radius: 999px;
	background: color-mix(in srgb, var(--color, #eeeeff) 8%, transparent);
	font-size: 12px; line-height: 1.3;
}
.pip-task span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 250px; }
.pip-task svg { flex: none; width: 13px; height: 13px; opacity: 0.7; }
.pip-controls { display: flex; align-items: center; gap: 10px; }
.pip-btn {
	display: inline-grid; place-items: center; width: 42px; height: 42px; border-radius: 50%;
	border: 1px solid color-mix(in srgb, var(--color, #eeeeff) 16%, transparent);
	background: color-mix(in srgb, var(--color, #eeeeff) 7%, transparent);
	color: var(--color, #eeeeff);
	cursor: pointer; transition: transform 0.15s ease, background 0.15s ease;
}
.pip-btn svg { width: 19px; height: 19px; }
.pip-btn:hover { background: color-mix(in srgb, var(--color, #eeeeff) 14%, transparent); }
.pip-btn:active { transform: scale(0.94); }
.pip-btn:focus-visible { outline: 2px solid var(--mode-color); outline-offset: 2px; }
.pip-btn-primary { width: 58px; height: 58px; border: none; background: var(--mode-color); color: #fff; box-shadow: 0 8px 24px -8px var(--mode-color); }
.pip-btn-primary:hover { background: var(--mode-color); filter: brightness(1.08); }
.pip-btn-primary svg { width: 24px; height: 24px; }
.pip-foot { font-size: 10px; letter-spacing: 0.08em; opacity: 0.4; }
@media (prefers-reduced-motion: reduce) { .pip-btn, .pip-ring .pip-progress { transition: none; } }
`;

function safeCall(fn, fallback) {
	try {
		return fn();
	} catch {
		return fallback;
	}
}

/**
 * True only when the browser exposes the Document Picture-in-Picture API.
 * Safe to call with no argument, or with a fake window in tests.
 */
export function supportsDocumentPictureInPicture(win = globalThis.window) {
	return safeCall(() => {
		if (!win) return false;
		const api = win.documentPictureInPicture;
		return Boolean(api && typeof api.requestWindow === "function");
	}, false);
}

/** Progress through the current block, clamped to 0..1. */
export function computeProgress(state) {
	if (!state) return 0;
	const duration = Number(state.durationMs) || 0;
	if (duration <= 0) return 0;
	const remaining = Math.min(duration, Math.max(0, Number(state.remainingMs) || 0));
	return Math.min(1, Math.max(0, (duration - remaining) / duration));
}

/** True only for a block that has started and is currently paused mid-way. */
function isPausedState(state) {
	if (!state || state.isRunning) return false;
	const duration = Number(state.durationMs) || 0;
	const remaining = Math.max(0, Number(state.remainingMs) || 0);
	return duration > 0 && remaining > 0 && remaining < duration;
}

/** Shorten text to fit a pixel width using the provided measuring function. */
function fitText(text, maxWidth, measure) {
	const source = String(text || "");
	if (!source || !maxWidth) return "";
	if (safeCall(() => measure(source) <= maxWidth, true)) return source;
	let result = source;
	while (result.length > 1) {
		result = result.slice(0, -1);
		if (safeCall(() => measure(`${result}…`) <= maxWidth, true)) return `${result}…`;
	}
	return "…";
}

export class PipController {
	/**
	 * @param {object} options
	 * @param {import("./timer.js").TimerEngine} options.timer
	 * @param {Window} [options.window]
	 * @param {Document} [options.document]
	 * @param {"auto"|"document"|"canvas"} [options.method]
	 * @param {boolean} [options.doubleClickRestore]
	 * @param {() => {background:string,surface:string,text:string,accent:string,focus:string,short:string,long:string}} [options.getTheme]
	 * @param {() => string} [options.getTaskName]
	 * @param {(open:boolean, mode:string|null) => void} [options.onOpenChange]
	 * @param {() => void} [options.onUserGesture]
	 * @param {(error:unknown) => void} [options.onError]
	 */
	constructor({
		timer,
		window: win = globalThis.window,
		document: doc = win?.document ?? globalThis.document,
		method = "auto",
		doubleClickRestore = false,
		getTheme = () => readTheme(win, doc),
		getTaskName = () => "",
		onOpenChange = null,
		onUserGesture = null,
		onError = null,
	} = {}) {
		this._timer = timer;
		this._win = win;
		this._doc = doc;
		this._method = PIP_METHODS.includes(method) ? method : "auto";
		this._doubleClickRestore = Boolean(doubleClickRestore);
		this._getTheme = getTheme;
		this._getTaskName = getTaskName;
		this._onOpenChange = onOpenChange;
		this._onUserGesture = onUserGesture;
		this._onError = onError;

		this._pipWindow = null;
		this._pipDoc = null;
		this._pipRefs = null;
		this._pipKeyHandler = null;
		this._pipDblClickHandler = null;

		this._fallbackOpen = false;
		this._fallbackRoot = null;
		this._fallbackCanvas = null;
		this._fallbackContext = null;
		this._fallbackVideo = null;
		this._fallbackStream = null;
		this._fallbackLoop = null;
		this._fallbackKeyHandler = null;
		this._fallbackLeavePipHandler = null;
		this._fallbackRefs = null;
		this._fallbackUsedVideo = false;

		this._destroyed = false;
		this._handleTimerEvent = () => this._render();
		for (const event of TIMER_EVENTS) {
			if (typeof timer?.on === "function") timer.on(event, this._handleTimerEvent);
		}
	}

	get isOpen() {
		return Boolean(this._pipWindow) || this._fallbackOpen;
	}

	get activeMode() {
		if (this._pipWindow) return "document";
		if (this._fallbackOpen) return "canvas";
		return null;
	}

	get method() {
		return this._method;
	}

	setMethod(method) {
		if (PIP_METHODS.includes(method)) this._method = method;
		return this._method;
	}

	setDoubleClickRestore(enabled) {
		this._doubleClickRestore = Boolean(enabled);
		return this._doubleClickRestore;
	}

	/** Re-read theme and active task; call after task, theme or settings changes. */
	refresh() {
		if (this._destroyed) return;
		this._render();
	}

	_resolveMethod() {
		if (this._method === "canvas") return "canvas";
		if (this._method === "document") {
			return supportsDocumentPictureInPicture(this._win) ? "document" : "canvas";
		}
		return supportsDocumentPictureInPicture(this._win) ? "document" : "canvas";
	}

	async toggle() {
		if (this._destroyed) return false;
		if (this.isOpen) {
			this.close();
			return false;
		}
		return this.open();
	}

	async open() {
		if (this._destroyed) return false;
		if (this.isOpen) return true;
		try {
			const resolved = this._resolveMethod();
			if (resolved === "document") {
				return await this._openDocument();
			}
			return this._openCanvas();
		} catch (error) {
			this._notifyError(error);
			return false;
		}
	}

	close() {
		if (this._pipWindow) {
			const pipWindow = this._pipWindow;
			this._handlePipClosed(pipWindow);
			safeCall(() => pipWindow.close());
		}
		if (this._fallbackOpen) this._closeFallback();
	}

	destroy() {
		if (this._destroyed) return;
		this._destroyed = true;
		this._detachFallbackKeys();
		if (this._fallbackVideo && this._fallbackLeavePipHandler && typeof this._fallbackVideo.removeEventListener === "function") {
			safeCall(() => this._fallbackVideo.removeEventListener("leavepictureinpicture", this._fallbackLeavePipHandler), undefined);
		}
		this._fallbackLeavePipHandler = null;
		for (const event of TIMER_EVENTS) {
			if (typeof this._timer?.off === "function") this._timer.off(event, this._handleTimerEvent);
		}
		this.close();
		this._fallbackRoot?.remove?.();
		this._fallbackRoot = null;
	}

	_notifyError(error) {
		if (typeof this._onError === "function") safeCall(() => this._onError(error), undefined);
	}

	_notifyOpen(open) {
		if (typeof this._onOpenChange === "function") safeCall(() => this._onOpenChange(open, this.activeMode), undefined);
	}

	_userGesture() {
		if (typeof this._onUserGesture === "function") safeCall(() => this._onUserGesture(), undefined);
	}

	/* ------------------------------------------------------- Document PiP */

	async _openDocument() {
		if (!supportsDocumentPictureInPicture(this._win)) return this._openCanvas();
		let pipWindow = null;
		try {
			pipWindow = await this._win.documentPictureInPicture.requestWindow({
				width: 360,
				height: 430,
			});
			if (this._destroyed) {
				safeCall(() => pipWindow.close());
				return false;
			}
			this._pipWindow = pipWindow;
			this._buildDocumentPiP(pipWindow);
			this._notifyOpen(true);
			return true;
		} catch (error) {
			this._pipWindow = null;
			this._pipDoc = null;
			this._pipRefs = null;
			if (pipWindow) safeCall(() => pipWindow.close());
			this._notifyError(error);
			// Document PiP can be denied by policy; fall through to canvas/video.
			return this._openCanvas();
		}
	}

	_buildDocumentPiP(pipWindow) {
		const pipDoc = pipWindow.document;
		this._pipDoc = pipDoc;
		pipDoc.title = "Tomodoro";

		const head = pipDoc.head;
		if (head) {
			for (const child of [...(head.children || [])]) {
				if (child.tagName !== "META") child.remove?.();
			}
			const charset = pipDoc.createElement("meta");
			charset.setAttribute("charset", "utf-8");
			head.appendChild(charset);
			const viewport = pipDoc.createElement("meta");
			viewport.setAttribute("name", "viewport");
			viewport.setAttribute("content", "width=device-width, initial-scale=1");
			head.appendChild(viewport);
			const style = pipDoc.createElement("style");
			style.textContent = PIP_STYLES;
			head.appendChild(style);
		}

		pipDoc.body.innerHTML = `
			<div class="pomo-pip" data-mode="focus" data-running="false">
				<div class="pip-head">
					<span class="pip-mode" data-ref="mode">Focus</span>
					<span class="pip-round" data-ref="round">Round 1 / 4</span>
				</div>
				<div class="pip-stage">
					<svg class="pip-ring" viewBox="0 0 120 120" aria-hidden="true">
						<circle class="pip-track" cx="60" cy="60" r="52" pathLength="100"></circle>
						<circle class="pip-progress" data-ref="progress" cx="60" cy="60" r="52" pathLength="100"></circle>
					</svg>
					<div>
						<div class="pip-time" data-ref="time">25:00</div>
						<div class="pip-paused" data-ref="paused">Paused</div>
					</div>
				</div>
				<div class="pip-task" title="Active task">
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11.5 11.2 13.7 15.5 9.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
					<span data-ref="task">No active task</span>
				</div>
				<div class="pip-controls">
					<button class="pip-btn" type="button" data-pip-action="reset" aria-label="Reset timer" title="Reset timer">${RESET_ICON}</button>
					<button class="pip-btn pip-btn-primary" type="button" data-pip-action="toggle" aria-label="Start timer" title="Start timer">${PLAY_ICON}</button>
					<button class="pip-btn" type="button" data-pip-action="skip" aria-label="Skip to next phase" title="Skip to next phase">${SKIP_ICON}</button>
				</div>
				<div class="pip-foot">TOMODORO · BRAINWAVE EDITION</div>
			</div>`;

		const root = pipDoc.body.querySelector(".pomo-pip");
		this._pipRefs = {
			root,
			mode: root?.querySelector('[data-ref="mode"]'),
			round: root?.querySelector('[data-ref="round"]'),
			time: root?.querySelector('[data-ref="time"]'),
			paused: root?.querySelector('[data-ref="paused"]'),
			progress: root?.querySelector('[data-ref="progress"]'),
			task: root?.querySelector('[data-ref="task"]'),
			toggle: root?.querySelector('[data-pip-action="toggle"]'),
		};

		this._applyThemeVars(pipDoc);

		pipDoc.addEventListener("click", (event) => {
			const target = event.target?.closest?.("[data-pip-action]");
			if (!target) return;
			const action = target.getAttribute("data-pip-action");
			this._userGesture();
			if (action === "toggle") this._timer?.toggle?.();
			else if (action === "skip") this._timer?.skip?.();
			else if (action === "reset") this._timer?.reset?.();
			this._render();
		});

		if (this._doubleClickRestore) {
			this._pipDblClickHandler = (event) => {
				if (event.target?.closest?.("button")) return;
				this.close();
				safeCall(() => this._win?.focus?.(), undefined);
			};
			pipDoc.addEventListener("dblclick", this._pipDblClickHandler);
		}

		const pagehide = () => this._handlePipClosed(pipWindow);
		pipWindow.addEventListener("pagehide", pagehide, { once: true });
		this._pipPagehide = pagehide;

		this._render();
	}

	_handlePipClosed(pipWindow) {
		if (!pipWindow || this._pipWindow !== pipWindow) return;
		this._pipWindow = null;
		this._pipDoc = null;
		this._pipRefs = null;
		const pagehide = this._pipPagehide;
		this._pipPagehide = null;
		if (pagehide && typeof pipWindow.removeEventListener === "function") {
			safeCall(() => pipWindow.removeEventListener("pagehide", pagehide), undefined);
		}
		this._notifyOpen(false);
	}

	_applyThemeVars(pipDoc) {
		const theme = this._readTheme();
		const root = pipDoc?.documentElement?.style;
		if (!root) return;
		const variables = {
			"--bgcolor": theme.background,
			"--color": theme.text,
			"--coloraccent": theme.accent,
			"--focus": theme.focus,
			"--short": theme.short,
			"--long": theme.long,
		};
		for (const [name, value] of Object.entries(variables)) {
			if (value) safeCall(() => root.setProperty(name, value), undefined);
		}
	}

	_readTheme() {
		const theme = safeCall(() => this._getTheme?.(), null) || {};
		return { ...DEFAULT_THEME, ...theme };
	}

	_readState() {
		return safeCall(() => this._timer?.getState?.(), null) || {
			mode: "focus",
			isRunning: false,
			remainingMs: 0,
			durationMs: 0,
			roundCount: 1,
		};
	}

	_readTaskName() {
		const name = safeCall(() => this._getTaskName?.(), "");
		return String(name || "").trim() || "No active task";
	}

	_render() {
		if (this._destroyed) return;
		if (this._pipRefs) this._renderDocumentPip();
		if (this._fallbackOpen) {
			this._drawCanvas();
			this._renderFallbackControls();
		}
	}

	_renderDocumentPip() {
		const state = this._readState();
		const theme = this._readTheme();
		this._applyThemeVars(this._pipDoc);
		const refs = this._pipRefs;
		const running = Boolean(state.isRunning);
		const mode = state.mode || "focus";
		const round = Number(state.roundCount) || 1;

		if (refs.root) {
			refs.root.dataset.mode = mode;
			refs.root.dataset.running = String(running);
		}
		if (refs.mode) refs.mode.textContent = MODE_LABELS?.[mode] || "Focus";
		if (refs.round) refs.round.textContent = `Round ${round} / ${this._readLongBreakInterval()}`;
		if (refs.time) refs.time.textContent = formatTime(state.remainingMs);
		if (refs.paused) refs.paused.hidden = !isPausedState(state);
		if (refs.progress) {
			const progress = computeProgress(state);
			refs.progress.style.strokeDashoffset = String(100 - progress * 100);
			refs.progress.style.stroke = theme[MODE_COLORS[mode]] || theme.accent;
		}
		if (refs.task) refs.task.textContent = this._readTaskName();
		if (refs.toggle) {
			refs.toggle.innerHTML = running ? PAUSE_ICON : PLAY_ICON;
			const label = running ? "Pause timer" : "Start timer";
			refs.toggle.setAttribute("aria-label", label);
			refs.toggle.setAttribute("title", label);
		}
		if (this._pipDoc) {
			this._pipDoc.title = `${formatTime(state.remainingMs)} • ${MODE_LABELS?.[mode] || "Focus"} — Tomodoro`;
		}
	}

	_readLongBreakInterval() {
		const interval =
			this._timer?.config?.longBreakInterval ??
			this._timer?.getConfig?.()?.longBreakInterval ??
			this._timer?.getState?.()?.config?.longBreakInterval;
		const numeric = Number(interval);
		return Number.isFinite(numeric) && numeric > 0 ? numeric : 4;
	}

	/* --------------------------------------------------- Canvas fallback */

	_openCanvas() {
		if (!this._doc?.body) return false;
		this._ensureFallbackDom();
		if (!this._fallbackRoot) return false;

		this._fallbackOpen = true;
		this._attachFallbackKeys();
		this._fallbackRoot.hidden = false;
		this._fallbackRoot.classList.add("is-open");
		this._fallbackRoot.setAttribute("aria-hidden", "false");

		// Draw before capturing so the stream has a frame immediately.
		this._drawCanvas();
		this._startFallbackLoop();
		this._attachFallbackMedia();
		this._renderFallbackControls();
		this._notifyOpen(true);
		return true;
	}

	_ensureFallbackDom() {
		if (this._fallbackRoot) return;
		const doc = this._doc;
		const root = doc.createElement("section");
		root.className = "pip-fallback";
		root.hidden = true;
		root.setAttribute("aria-label", "Tomodoro mini player");
		root.innerHTML = `
			<div class="pip-fallback-head">
				<span class="pip-fallback-mode" data-ref="mode">Focus</span>
				<span class="pip-fallback-round" data-ref="round">Round 1 / 4</span>
				<button class="pip-fallback-close" type="button" data-pip-fallback="close" aria-label="Close mini player" title="Close mini player">${CLOSE_ICON}</button>
			</div>
			<div class="pip-fallback-preview">
				<video class="pip-fallback-video" muted playsinline autoplay aria-hidden="true"></video>
				<canvas class="pip-fallback-canvas" width="400" height="400" aria-hidden="true"></canvas>
			</div>
			<div class="pip-fallback-task" data-ref="task">No active task</div>
			<div class="pip-fallback-controls">
				<button class="pip-fallback-btn" type="button" data-pip-fallback="reset" aria-label="Reset timer" title="Reset timer">${RESET_ICON}</button>
				<button class="pip-fallback-btn pip-fallback-btn-primary" type="button" data-pip-fallback="toggle" aria-label="Start timer" title="Start timer">${PLAY_ICON}</button>
				<button class="pip-fallback-btn" type="button" data-pip-fallback="skip" aria-label="Skip to next phase" title="Skip to next phase">${SKIP_ICON}</button>
			</div>`;
		doc.body.appendChild(root);

		const refs = {
			mode: root.querySelector('[data-ref="mode"]'),
			round: root.querySelector('[data-ref="round"]'),
			task: root.querySelector('[data-ref="task"]'),
			toggle: root.querySelector('[data-pip-fallback="toggle"]'),
			video: root.querySelector(".pip-fallback-video"),
			canvas: root.querySelector(".pip-fallback-canvas"),
			preview: root.querySelector(".pip-fallback-preview"),
		};
		this._fallbackRefs = refs;
		this._fallbackRoot = root;
		this._fallbackCanvas = refs.canvas;
		this._fallbackVideo = refs.video;
		this._fallbackContext = safeCall(() => refs.canvas.getContext("2d"), null);

		this._fallbackLeavePipHandler = () => {
			if (this._fallbackOpen) this._closeFallback();
		};
		if (refs.video && typeof refs.video.addEventListener === "function") {
			refs.video.addEventListener("leavepictureinpicture", this._fallbackLeavePipHandler);
		}

		root.addEventListener("click", (event) => {
			const target = event.target?.closest?.("[data-pip-fallback]");
			if (!target) return;
			const action = target.getAttribute("data-pip-fallback");
			this._userGesture();
			if (action === "toggle") this._timer?.toggle?.();
			else if (action === "skip") this._timer?.skip?.();
			else if (action === "reset") this._timer?.reset?.();
			else if (action === "close") {
				this._closeFallback();
				return;
			}
			this._render();
		});

		this._fallbackKeyHandler = (event) => {
			const target = event.target;
			const tag = target?.tagName?.toLowerCase?.();
			if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
			if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
			// Space, R, and digit shortcuts are owned by the main UI controller so
			// they never run twice. Escape is the one key that closes the mini player.
			if (event.key === "Escape") {
				this._closeFallback();
				this._render();
				return;
			}
			this._render();
		};
	}

	_attachFallbackKeys() {
		const doc = this._doc;
		if (!doc || !this._fallbackKeyHandler || typeof doc.addEventListener !== "function") return;
		doc.addEventListener("keydown", this._fallbackKeyHandler);
	}

	_detachFallbackKeys() {
		const doc = this._doc;
		if (!doc || !this._fallbackKeyHandler || typeof doc.removeEventListener !== "function") return;
		doc.removeEventListener("keydown", this._fallbackKeyHandler);
	}

	_startFallbackLoop() {
		if (this._fallbackLoop) return;
		const view = this._win || globalThis.window;
		if (typeof view?.setInterval !== "function") return;
		this._fallbackLoop = view.setInterval(() => {
			if (!this._fallbackOpen) return;
			this._drawCanvas();
			this._renderFallbackControls();
		}, 120);
	}

	_attachFallbackMedia() {
		const video = this._fallbackVideo;
		const canvas = this._fallbackCanvas;
		const refs = this._fallbackRefs;
		if (!video || !canvas) return;

		let stream = null;
		if (typeof canvas.captureStream === "function") {
			stream = safeCall(() => canvas.captureStream(10), null);
		}
		this._fallbackUsedVideo = Boolean(stream);
		this._fallbackStream = stream;

		if (stream) {
			video.hidden = false;
			canvas.hidden = true;
			if (refs?.preview) refs.preview.dataset.mode = "video";
			try {
				video.srcObject = stream;
				video.muted = true;
				video.autoplay = true;
				video.playsInline = true;
				const playResult = video.play?.();
				if (playResult && typeof playResult.catch === "function") playResult.catch(() => {});
			} catch {
				/* muted autoplay failed; custom controls still drive the timer */
			}

			// Try native video PiP while we still have transient user activation.
			this._tryVideoPip(video);
		} else {
			video.hidden = true;
			canvas.hidden = false;
			if (refs?.preview) refs.preview.dataset.mode = "canvas";
		}
	}

	_tryVideoPip(video) {
		if (!video) return;
		const attempt = () => {
			if (!this._fallbackOpen || this._fallbackVideo !== video) return;
			if (typeof video.requestPictureInPicture === "function") {
				try {
					const result = video.requestPictureInPicture();
					if (result && typeof result.catch === "function") result.catch(() => {});
				} catch {
					/* native video PiP unavailable in this context */
				}
			} else if (typeof video.webkitSetPresentationMode === "function") {
				try {
					video.webkitSetPresentationMode("picture-in-picture");
				} catch {
					/* ignore */
				}
			}
		};
		attempt();
		// Stream metadata often arrives a tick later; retry once when ready.
		if (typeof video.addEventListener === "function") {
			const onReady = () => {
				if (this._fallbackOpen) attempt();
			};
			video.addEventListener("loadedmetadata", onReady, { once: true });
		}
	}

	_renderFallbackControls() {
		if (!this._fallbackOpen || !this._fallbackRefs) return;
		const state = this._readState();
		const mode = state.mode || "focus";
		const running = Boolean(state.isRunning);
		const refs = this._fallbackRefs;
		if (refs.mode) refs.mode.textContent = MODE_LABELS?.[mode] || "Focus";
		if (refs.round) refs.round.textContent = `Round ${Number(state.roundCount) || 1} / ${this._readLongBreakInterval()}`;
		if (refs.task) refs.task.textContent = this._readTaskName();
		if (refs.toggle) {
			refs.toggle.innerHTML = running ? PAUSE_ICON : PLAY_ICON;
			const label = running ? "Pause timer" : "Start timer";
			refs.toggle.setAttribute("aria-label", label);
			refs.toggle.setAttribute("title", label);
		}
		if (this._fallbackRoot) this._fallbackRoot.dataset.mode = mode;
	}

	_drawCanvas() {
		const ctx = this._fallbackContext;
		const canvas = this._fallbackCanvas;
		if (!ctx || !canvas) return;
		const state = this._readState();
		const theme = this._readTheme();
		const mode = state.mode || "focus";
		const accent = theme[MODE_COLORS[mode]] || theme.accent;
		const size = canvas.width || 400;
		const center = size / 2;
		const radius = size * 0.41;
		const progress = computeProgress(state);
		const running = Boolean(state.isRunning);

		ctx.save?.();
		ctx.clearRect?.(0, 0, size, size);
		ctx.fillStyle = theme.background;
		ctx.fillRect?.(0, 0, size, size);

		// Subtle mode glow.
		const glow = ctx.createRadialGradient?.(center, 0, 0, center, 0, size * 0.85);
		if (glow) {
			glow.addColorStop?.(0, `${accent}33`);
			glow.addColorStop?.(1, "transparent");
			ctx.fillStyle = glow;
			ctx.fillRect?.(0, 0, size, size);
		}

		ctx.lineCap = "round";
		ctx.lineWidth = Math.max(10, size * 0.045);
		ctx.strokeStyle = theme.surface;
		ctx.beginPath?.();
		ctx.arc?.(center, center, radius, 0, Math.PI * 2);
		ctx.stroke?.();

		ctx.strokeStyle = accent;
		ctx.beginPath?.();
		ctx.arc?.(center, center, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
		ctx.stroke?.();

		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillStyle = theme.text;
		ctx.font = `700 ${Math.round(size * 0.22)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
		ctx.fillText?.(formatTime(state.remainingMs), center, center - size * 0.02, size * 0.7);

		ctx.font = `700 ${Math.round(size * 0.038)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
		ctx.fillStyle = accent;
		const modeText = `${(MODE_LABELS?.[mode] || "Focus").toUpperCase()}${isPausedState(state) ? " · PAUSED" : ""}`;
		ctx.fillText?.(modeText, center, center + radius * 0.58, size * 0.72);

		ctx.font = `500 ${Math.round(size * 0.042)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
		ctx.fillStyle = theme.text;
		const measure = (text) => ctx.measureText?.(text)?.width ?? text.length * size * 0.025;
		const taskText = fitText(this._readTaskName(), size * 0.74, measure);
		ctx.fillText?.(taskText, center, size * 0.91, size * 0.76);
		ctx.restore?.();
	}

	_closeFallback() {
		if (!this._fallbackOpen) return;
		this._fallbackOpen = false;
		this._detachFallbackKeys();

		if (this._fallbackLoop && typeof (this._win || globalThis.window)?.clearInterval === "function") {
			(this._win || globalThis.window).clearInterval(this._fallbackLoop);
		}
		this._fallbackLoop = null;

		const video = this._fallbackVideo;
		const stream = this._fallbackStream;
		if (video) {
			try {
				if (typeof video.pause === "function") video.pause();
				video.srcObject = null;
			} catch {
				/* ignore */
			}
		}
		if (stream && typeof stream.getTracks === "function") {
			for (const track of safeCall(() => stream.getTracks(), [])) {
				safeCall(() => track.stop(), undefined);
			}
		}
		this._fallbackStream = null;

		const doc = this._doc;
		if (this._fallbackRoot) {
			this._fallbackRoot.hidden = true;
			this._fallbackRoot.classList.remove("is-open");
			this._fallbackRoot.setAttribute("aria-hidden", "true");
		}
		if (doc && typeof doc.exitPictureInPicture === "function") {
			safeCall(() => {
				const result = doc.exitPictureInPicture();
				if (result && typeof result.catch === "function") result.catch(() => {});
			}, undefined);
		}
		this._notifyOpen(false);
	}
}

function readTheme(win, doc) {
	const targetDoc = doc || win?.document || globalThis.document;
	const view = win || targetDoc?.defaultView || globalThis.window;
	if (!targetDoc?.documentElement || typeof view?.getComputedStyle !== "function") return { ...DEFAULT_THEME };
	const styles = safeCall(() => view.getComputedStyle(targetDoc.documentElement), null);
	const read = (name, fallback) => {
		const value = safeCall(() => styles?.getPropertyValue(name)?.trim?.(), "") || "";
		return value || fallback;
	};
	return {
		background: read("--bgcolor", DEFAULT_THEME.background),
		surface: read("--bgcolor2", DEFAULT_THEME.surface),
		text: read("--color", DEFAULT_THEME.text),
		accent: read("--coloraccent", DEFAULT_THEME.accent),
		focus: read("--focus", DEFAULT_THEME.focus),
		short: read("--short", DEFAULT_THEME.short),
		long: read("--long", DEFAULT_THEME.long),
	};
}

/** Factory for the UI layer. */
export function createPipController(options) {
	return new PipController(options);
}

export default PipController;
