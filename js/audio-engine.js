/**
 * Brainwave audio engine for Tomodoro (Brainwave Edition).
 *
 * The engine never creates or resumes an AudioContext by itself: `unlock()` must
 * be called from a user gesture. All audible transitions use linear ramps so
 * start, pause, stop, preset switches and tuning changes stay click-free.
 */

export const AUDIO_MODES = Object.freeze(["binaural", "isochronic"]);
export const AMBIENT_BEDS = Object.freeze(["off", "pink", "brown", "rain"]);
export const CHIME_STYLES = Object.freeze(["bell", "chord", "bowl", "digital"]);

export const PRESETS = Object.freeze({
	gamma: Object.freeze({
		id: "gamma",
		name: "Gamma",
		beatHz: 40,
		carrierHz: 220,
		use: "Deep analytical work & complex problem solving",
	}),
	beta: Object.freeze({
		id: "beta",
		name: "Beta",
		beatHz: 16,
		carrierHz: 200,
		use: "Active focus & routine execution",
	}),
	alpha: Object.freeze({
		id: "alpha",
		name: "Alpha",
		beatHz: 10,
		carrierHz: 180,
		use: "Calm focus, reading, or short breaks",
	}),
	theta: Object.freeze({
		id: "theta",
		name: "Theta",
		beatHz: 6,
		carrierHz: 150,
		use: "Long break decompression",
	}),
	delta: Object.freeze({
		id: "delta",
		name: "Delta",
		beatHz: 2.5,
		carrierHz: 120,
		use: "Deep rest / wind-down",
	}),
});

export const PRESET_IDS = Object.freeze(Object.keys(PRESETS));

/** Presets selected automatically for each timer mode when phase auto-switch is on. */
export const PHASE_PRESETS = Object.freeze({
	focus: "beta",
	short: "alpha",
	long: "theta",
});

export const DEFAULT_AUDIO = Object.freeze({
	mode: "binaural",
	preset: "beta",
	beatHz: PRESETS.beta.beatHz,
	carrierHz: PRESETS.beta.carrierHz,
	volume: 70,
	muted: false,
	chimeEnabled: true,
	chimeStyle: "bell",
	chimeVolume: 75,
	phaseAutoSwitch: false,
	phasePresets: Object.freeze({ ...PHASE_PRESETS }),
	ambientBed: "off",
	ambientVolume: 35,
});

/** Conservative default peak gain (spec range: 0.15 - 0.20). */
export const DEFAULT_MASTER_GAIN = 0.18;

/** Peak multiplier for the optional soft ambient masking layer relative to master. */
const AMBIENT_MAX_GAIN = 0.55;

/** Fade duration used for start/pause/stop/preset/tuning transitions. */
export const RAMP_SECONDS = 0.4;

export const BEAT_RANGE = Object.freeze({ min: 1, max: 50, step: 0.5 });
export const CARRIER_RANGE = Object.freeze({ min: 100, max: 400, step: 5 });

const CHIME_BASE_HZ = 523.25;
const CHIME_RECIPES = Object.freeze({
	bell: Object.freeze({
		freqs: Object.freeze([CHIME_BASE_HZ, CHIME_BASE_HZ * 2, CHIME_BASE_HZ * 3]),
		peaks: Object.freeze([0.085, 0.055, 0.035]),
		stagger: 0.06,
		attack: 0.025,
		decay: 1.9,
	}),
	chord: Object.freeze({
		freqs: Object.freeze([523.25, 659.25, 783.99]),
		peaks: Object.freeze([0.075, 0.065, 0.06]),
		stagger: 0.09,
		attack: 0.03,
		decay: 2.1,
	}),
	bowl: Object.freeze({
		freqs: Object.freeze([220, 221.5, 440]),
		peaks: Object.freeze([0.08, 0.06, 0.03]),
		stagger: 0.02,
		attack: 0.08,
		decay: 2.8,
	}),
	digital: Object.freeze({
		freqs: Object.freeze([659.25, 987.77]),
		peaks: Object.freeze([0.08, 0.07]),
		stagger: 0.14,
		attack: 0.015,
		decay: 0.75,
	}),
});

function clamp(value, min, max) {
	const number = Number(value);
	if (!Number.isFinite(number)) return min;
	return Math.min(max, Math.max(min, number));
}

function quantize(value, step, min, max) {
	const clamped = clamp(value, min, max);
	const snapped = Math.round((clamped - min) / step) * step + min;
	return Math.round(Math.min(max, Math.max(min, snapped)) * 1000) / 1000;
}

/**
 * Map a 0-100 slider value to a smooth perceptual gain curve.
 * 100 maps to `maxGain`, 0 maps to silence; mute always maps to 0.
 */
export function perceptualGain(volume, muted = false, maxGain = DEFAULT_MASTER_GAIN) {
	if (muted) return 0;
	const normalized = clamp(volume, 0, 100) / 100;
	return Math.round(maxGain * normalized * normalized * 1e6) / 1e6;
}

export function normalizeTuning({ beatHz, carrierHz } = {}) {
	return {
		beatHz: quantize(beatHz ?? PRESETS.beta.beatHz, BEAT_RANGE.step, BEAT_RANGE.min, BEAT_RANGE.max),
		carrierHz: quantize(
			carrierHz ?? PRESETS.beta.carrierHz,
			CARRIER_RANGE.step,
			CARRIER_RANGE.min,
			CARRIER_RANGE.max
		),
	};
}

/** Return the preset id matching the tuning exactly, or "custom". */
export function matchPreset(beatHz, carrierHz) {
	for (const preset of Object.values(PRESETS)) {
		if (preset.beatHz === beatHz && preset.carrierHz === carrierHz) return preset.id;
	}
	return "custom";
}

export function getPhasePreset(mode, mapping = PHASE_PRESETS) {
	if (mapping && typeof mapping === "object" && PRESETS[mapping[mode]]) {
		return mapping[mode];
	}
	return PHASE_PRESETS[mode] || null;
}

function normalizePhasePresets(input) {
	const src = input && typeof input === "object" ? input : {};
	return {
		focus: PRESETS[src.focus] ? src.focus : PHASE_PRESETS.focus,
		short: PRESETS[src.short] ? src.short : PHASE_PRESETS.short,
		long: PRESETS[src.long] ? src.long : PHASE_PRESETS.long,
	};
}

/**
 * Generate a 4-second seamless ambient texture buffer (pink or brown spectrum)
 * using purely synthesized Web Audio math so the app stays 100% offline.
 */
function createAmbientBuffer(ctx, kind) {
	if (!ctx || typeof ctx.createBuffer !== "function") return null;
	const sampleRate = Number(ctx.sampleRate) > 0 ? ctx.sampleRate : 44100;
	const length = Math.max(1024, Math.floor(sampleRate * 4));
	const buffer = ctx.createBuffer(2, length, sampleRate);
	if (!buffer || typeof buffer.getChannelData !== "function") return null;

	const fadeSamples = Math.min(Math.floor(sampleRate * 0.15), Math.floor(length / 8));
	for (let ch = 0; ch < 2; ch += 1) {
		const data = buffer.getChannelData(ch);
		if (kind === "brown") {
			let last = 0;
			for (let i = 0; i < length; i += 1) {
				const raw = Math.random() * 2 - 1;
				last = (last + 0.02 * raw) / 1.02;
				data[i] = Math.max(-1, Math.min(1, last * 3.2));
			}
		} else {
			// Paul Kellet's pink-spectrum filter (-3 dB/oct), used for pink and rain textures.
			let b0 = 0;
			let b1 = 0;
			let b2 = 0;
			let b3 = 0;
			let b4 = 0;
			let b5 = 0;
			let b6 = 0;
			for (let i = 0; i < length; i += 1) {
				const raw = Math.random() * 2 - 1;
				b0 = 0.99886 * b0 + raw * 0.0555179;
				b1 = 0.99332 * b1 + raw * 0.0750759;
				b2 = 0.969 * b2 + raw * 0.153852;
				b3 = 0.8665 * b3 + raw * 0.3104856;
				b4 = 0.55 * b4 + raw * 0.5329522;
				b5 = -0.7616 * b5 - raw * 0.016898;
				const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + raw * 0.5362;
				b6 = raw * 0.115926;
				data[i] = Math.max(-1, Math.min(1, pink * 0.06));
			}
		}
		// Crossfade loop boundaries so the 4s loop repeats seamlessly.
		for (let i = 0; i < fadeSamples; i += 1) {
			const w = i / fadeSamples;
			const tailIndex = length - fadeSamples + i;
			data[i] = data[i] * w + data[tailIndex] * (1 - w);
		}
	}
	return buffer;
}

function defaultContextFactory() {
	const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
	if (!AudioContextClass) throw new Error("Web Audio API is unavailable");
	return new AudioContextClass();
}

function setParamValue(param, value) {
	if (!param) return;
	if (typeof param.cancelScheduledValues === "function") {
		try {
			param.cancelScheduledValues(0);
		} catch {
			/* ignore unsupported scheduling */
		}
	}
	param.value = value;
}

function rampParam(param, target, now, seconds, fallbackValue = target) {
	if (!param) return;
	try {
		if (typeof param.cancelAndHoldAtTime === "function") {
			param.cancelAndHoldAtTime(now);
		} else {
			const current = Number.isFinite(param.value) ? param.value : fallbackValue;
			if (typeof param.cancelScheduledValues === "function") param.cancelScheduledValues(now);
			if (typeof param.setValueAtTime === "function") param.setValueAtTime(current, now);
		}
		if (typeof param.linearRampToValueAtTime === "function") {
			param.linearRampToValueAtTime(target, now + seconds);
		} else {
			param.value = target;
		}
	} catch {
		param.value = target;
	}
}

export class AudioEngine {
	constructor({ contextFactory = defaultContextFactory, settings = {} } = {}) {
		this._contextFactory = contextFactory;
		this._context = null;
		this._masterGain = null;
		this._voices = new Set();
		this._activeVoice = null;
		this._ambientVoices = new Set();
		this._activeAmbient = null;
		this._ambientBuffers = new Map();
		this._playing = false;
		this._destroyed = false;

		const provided = settings && typeof settings === "object" ? settings : {};
		const source = { ...DEFAULT_AUDIO, ...provided };
		const presetId = PRESETS[source.preset] ? source.preset : null;
		const hasExplicitTuning = "beatHz" in provided || "carrierHz" in provided;
		const tuning = normalizeTuning(
			presetId && !hasExplicitTuning
				? { beatHz: PRESETS[presetId].beatHz, carrierHz: PRESETS[presetId].carrierHz }
				: { beatHz: source.beatHz, carrierHz: source.carrierHz }
		);

		this._state = {
			mode: AUDIO_MODES.includes(source.mode) ? source.mode : DEFAULT_AUDIO.mode,
			preset: matchPreset(tuning.beatHz, tuning.carrierHz),
			beatHz: tuning.beatHz,
			carrierHz: tuning.carrierHz,
			volume: clamp(source.volume, 0, 100),
			muted: Boolean(source.muted),
			chimeEnabled: source.chimeEnabled !== false,
			chimeStyle: CHIME_STYLES.includes(source.chimeStyle) ? source.chimeStyle : DEFAULT_AUDIO.chimeStyle,
			chimeVolume: clamp(source.chimeVolume ?? DEFAULT_AUDIO.chimeVolume, 0, 100),
			phaseAutoSwitch: Boolean(source.phaseAutoSwitch),
			phasePresets: normalizePhasePresets(source.phasePresets),
			ambientBed: AMBIENT_BEDS.includes(source.ambientBed) ? source.ambientBed : DEFAULT_AUDIO.ambientBed,
			ambientVolume: clamp(source.ambientVolume ?? DEFAULT_AUDIO.ambientVolume, 0, 100),
		};
	}

	get isPlaying() {
		return this._playing;
	}

	get isUnlocked() {
		return Boolean(this._context);
	}

	get contextState() {
		return this._context?.state || "uninitialized";
	}

	get masterGain() {
		return this._masterGain;
	}

	/**
	 * Create (if needed) and resume the AudioContext. Call this only from a
	 * click/keydown/touch handler. Never throws; resolves to a boolean.
	 */
	unlock() {
		if (this._destroyed) return Promise.resolve(false);
		try {
			if (!this._context) {
				const context = this._contextFactory();
				if (!context) return Promise.resolve(false);
				this._context = context;
				this._masterGain = context.createGain();
				setParamValue(this._masterGain.gain, this._targetMasterGain());
				this._masterGain.connect(context.destination);
			}
			if (this._context.state === "suspended" && typeof this._context.resume === "function") {
				const result = this._context.resume();
				if (result && typeof result.then === "function") {
					return result.then(
						() => true,
						() => false
					);
				}
			}
			return Promise.resolve(true);
		} catch {
			return Promise.resolve(false);
		}
	}

	/**
	 * Start (or resume) the continuous generator. Requires a context created by
	 * `unlock()` inside a user gesture. Returns false if audio is not unlocked.
	 */
	start() {
		if (this._destroyed || !this._context || !this._masterGain) return false;
		if (this._playing && this._activeVoice) return true;

		this._playing = true;
		this._pruneVoices();
		this._applyMasterGain(0.2);
		const voice = this._spawnVoice();
		if (!voice) {
			this._playing = false;
			return false;
		}
		if (this._state.ambientBed !== "off") {
			this._spawnAmbient();
		}
		return true;
	}

	/** Fade the generator out and schedule its oscillators to stop. */
	pause() {
		if (!this._context) {
			this._playing = false;
			return false;
		}
		this._playing = false;
		for (const voice of this._voices) this._fadeOutVoice(voice);
		this._activeVoice = null;
		for (const bed of this._ambientVoices) this._fadeOutAmbient(bed);
		this._activeAmbient = null;
		return true;
	}

	/** Alias for `pause()`: fully fades out the generator. */
	stop() {
		return this.pause();
	}

	toggle() {
		return this._playing ? this.pause() : this.start();
	}

	/**
	 * Switch synthesis mode. While playing this crossfades to a fresh voice
	 * graph over RAMP_SECONDS so there is never an abrupt waveform change.
	 */
	setMode(mode) {
		if (this._destroyed) return false;
		if (!AUDIO_MODES.includes(mode)) return false;
		if (mode === this._state.mode) return true;
		this._state.mode = mode;
		if (!this._playing) return true;
		if (!this._context) return false;

		this._pruneVoices();
		const previous = this._activeVoice;
		this._activeVoice = null;
		if (previous && !previous.stopping) this._fadeOutVoice(previous);
		const voice = this._spawnVoice();
		if (!voice) {
			this._playing = false;
			return false;
		}
		return true;
	}

	/** Apply one of the built-in presets, ramping frequencies when playing. */
	setPreset(name) {
		if (this._destroyed) return false;
		const preset = PRESETS[name];
		if (!preset) return false;
		this._state.preset = preset.id;
		this._setTuning(preset.beatHz, preset.carrierHz);
		return true;
	}

	/**
	 * Apply a preset for the timer phase when phase auto-switch is enabled.
	 * Accepts an optional explicit preset override (e.g., per-task default).
	 */
	applyPhasePreset(mode, overridePreset = null) {
		if (!this._state.phaseAutoSwitch) return false;
		const presetId =
			overridePreset && PRESETS[overridePreset]
				? overridePreset
				: getPhasePreset(mode, this._state.phasePresets);
		if (!presetId) return false;
		return this.setPreset(presetId);
	}

	setPhasePresets(map) {
		if (this._destroyed) return { ...this._state.phasePresets };
		this._state.phasePresets = normalizePhasePresets({ ...this._state.phasePresets, ...(map || {}) });
		return { ...this._state.phasePresets };
	}

	setAmbientBed(bed) {
		if (this._destroyed) return false;
		if (!AMBIENT_BEDS.includes(bed)) return false;
		if (bed === this._state.ambientBed) return true;
		this._state.ambientBed = bed;
		if (!this._playing || !this._context) return true;

		this._pruneVoices();
		if (this._activeAmbient) {
			this._fadeOutAmbient(this._activeAmbient);
			this._activeAmbient = null;
		}
		if (bed !== "off") {
			this._spawnAmbient();
		}
		return true;
	}

	setAmbientVolume(volume) {
		if (this._destroyed) return this._state.ambientVolume;
		const next = clamp(volume, 0, 100);
		const changed = next !== this._state.ambientVolume;
		this._state.ambientVolume = next;
		if (changed && this._activeAmbient && this._context) {
			rampParam(
				this._activeAmbient.gain.gain,
				this._targetAmbientGain(),
				this._context.currentTime,
				0.25,
				this._targetAmbientGain()
			);
		}
		return next;
	}

	setChimeStyle(style) {
		if (this._destroyed) return this._state.chimeStyle;
		if (CHIME_STYLES.includes(style)) this._state.chimeStyle = style;
		return this._state.chimeStyle;
	}

	setChimeVolume(volume) {
		if (this._destroyed) return this._state.chimeVolume;
		this._state.chimeVolume = clamp(volume, 0, 100);
		return this._state.chimeVolume;
	}

	/** Update custom beat and/or carrier tuning with a click-free ramp. */
	setTuning({ beatHz, carrierHz } = {}) {
		if (this._destroyed) return false;
		const rawBeat = beatHz ?? this._state.beatHz;
		const rawCarrier = carrierHz ?? this._state.carrierHz;
		const tuning = normalizeTuning({
			beatHz: Number.isFinite(Number(rawBeat)) ? rawBeat : this._state.beatHz,
			carrierHz: Number.isFinite(Number(rawCarrier)) ? rawCarrier : this._state.carrierHz,
		});
		return this._setTuning(tuning.beatHz, tuning.carrierHz);
	}

	_setTuning(beatHz, carrierHz) {
		this._state.beatHz = beatHz;
		this._state.carrierHz = carrierHz;
		this._state.preset = matchPreset(beatHz, carrierHz);

		if (!this._playing || !this._context) return true;
		this._pruneVoices();
		if (!this._activeVoice) {
			const voice = this._spawnVoice();
			if (!voice) {
				this._playing = false;
				return false;
			}
			return true;
		}
		this._rampVoiceFrequencies(this._activeVoice);
		return true;
	}

	setVolume(volume) {
		if (this._destroyed) return this._state.volume;
		const next = clamp(volume, 0, 100);
		const changed = next !== this._state.volume;
		this._state.volume = next;
		if (changed) this._applyMasterGain(0.25);
		return next;
	}

	setMuted(muted) {
		if (this._destroyed) return this._state.muted;
		const next = Boolean(muted);
		const changed = next !== this._state.muted;
		this._state.muted = next;
		if (changed) this._applyMasterGain(0.25);
		return next;
	}

	setChimeEnabled(enabled) {
		if (this._destroyed) return this._state.chimeEnabled;
		this._state.chimeEnabled = Boolean(enabled);
		return this._state.chimeEnabled;
	}

	setPhaseAutoSwitch(enabled) {
		if (this._destroyed) return this._state.phaseAutoSwitch;
		this._state.phaseAutoSwitch = Boolean(enabled);
		return this._state.phaseAutoSwitch;
	}

	/**
	 * Play a gentle, independently-routed completion chime. Skips silently when
	 * disabled (unless `force` is true, e.g. for the Settings test button), not
	 * unlocked, or suspended, so it can never trigger an autoplay error.
	 */
	playChime({ force = false } = {}) {
		if ((!this._state.chimeEnabled && !force) || this._destroyed || !this._context) return false;
		if (this._context.state !== "running") return false;

		try {
			const ctx = this._context;
			const start = ctx.currentTime + 0.01;
			const recipe = CHIME_RECIPES[this._state.chimeStyle] || CHIME_RECIPES.bell;
			const volumeScale = clamp(this._state.chimeVolume, 0, 100) / 100;
			if (volumeScale <= 0 && !force) return false;
			const gainMultiplier = volumeScale > 0 ? volumeScale : 0.75;

			const output = ctx.createGain();
			output.gain.value = gainMultiplier;
			output.connect(ctx.destination);

			recipe.freqs.forEach((freq, index) => {
				const oscillator = ctx.createOscillator();
				oscillator.type = "sine";
				oscillator.frequency.value = freq;

				const envelope = ctx.createGain();
				envelope.gain.value = 0;
				oscillator.connect(envelope);
				envelope.connect(output);

				const attackStart = start + index * recipe.stagger;
				const attackEnd = attackStart + recipe.attack;
				const decayEnd = attackStart + recipe.decay + index * 0.1;

				envelope.gain.setValueAtTime(0, attackStart);
				envelope.gain.linearRampToValueAtTime(recipe.peaks[index], attackEnd);
				if (typeof envelope.gain.exponentialRampToValueAtTime === "function") {
					envelope.gain.exponentialRampToValueAtTime(0.0001, decayEnd);
				} else {
					envelope.gain.linearRampToValueAtTime(0.0001, decayEnd);
				}

				oscillator.start(attackStart);
				oscillator.stop(decayEnd + 0.1);
				oscillator.onended = () => {
					try {
						oscillator.disconnect();
						envelope.disconnect();
						if (index === recipe.freqs.length - 1) output.disconnect();
					} catch {
						/* ignore */
					}
				};
			});
			return true;
		} catch {
			return false;
		}
	}

	/** Alias used by UI code. */
	chime(options) {
		return this.playChime(options);
	}

	getState() {
		return {
			...this._state,
			phasePresets: { ...this._state.phasePresets },
			isPlaying: this._playing,
			isUnlocked: Boolean(this._context),
			contextState: this.contextState,
		};
	}

	/** Stop all nodes and release the AudioContext. Safe to call repeatedly. */
	dispose() {
		if (this._destroyed) return;
		this._destroyed = true;
		this._playing = false;

		for (const voice of this._voices) {
			for (const oscillator of voice.oscillators) {
				try {
					oscillator.stop();
				} catch {
					/* already stopped */
				}
			}
			this._disconnectVoice(voice);
		}
		this._voices.clear();
		this._activeVoice = null;

		for (const bed of this._ambientVoices) {
			for (const source of bed.sources) {
				try {
					source.stop();
				} catch {
					/* already stopped */
				}
			}
			this._disconnectAmbient(bed);
		}
		this._ambientVoices.clear();
		this._activeAmbient = null;
		this._ambientBuffers.clear();

		try {
			this._masterGain?.disconnect();
		} catch {
			/* ignore */
		}
		this._masterGain = null;

		const context = this._context;
		this._context = null;
		if (context && typeof context.close === "function") {
			try {
				const result = context.close();
				if (result && typeof result.catch === "function") result.catch(() => {});
			} catch {
				/* ignore */
			}
		}
	}

	_targetMasterGain() {
		return perceptualGain(this._state.volume, this._state.muted);
	}

	_targetAmbientGain() {
		const normalized = clamp(this._state.ambientVolume, 0, 100) / 100;
		return Math.round(AMBIENT_MAX_GAIN * normalized * normalized * 1e6) / 1e6;
	}

	_getAmbientBuffer(kind) {
		const key = kind === "brown" ? "brown" : "pink";
		if (this._ambientBuffers.has(key)) return this._ambientBuffers.get(key);
		const buffer = createAmbientBuffer(this._context, key);
		if (buffer) this._ambientBuffers.set(key, buffer);
		return buffer;
	}

	_spawnAmbient() {
		if (!this._context || !this._masterGain || this._state.ambientBed === "off") return null;
		const ctx = this._context;
		if (typeof ctx.createBufferSource !== "function" || typeof ctx.createBuffer !== "function") {
			return null;
		}
		const buffer = this._getAmbientBuffer(this._state.ambientBed);
		if (!buffer) return null;

		const t = ctx.currentTime;
		const nodes = [];
		const sources = [];
		try {
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.loop = true;
			nodes.push(source);
			sources.push(source);

			let chainHead = source;
			if (typeof ctx.createBiquadFilter === "function") {
				const filter = ctx.createBiquadFilter();
				if (this._state.ambientBed === "brown") {
					filter.type = "lowpass";
					filter.frequency.value = 480;
					filter.Q.value = 0.7;
				} else if (this._state.ambientBed === "rain") {
					filter.type = "bandpass";
					filter.frequency.value = 1150;
					filter.Q.value = 0.55;
				} else {
					filter.type = "lowpass";
					filter.frequency.value = 1800;
					filter.Q.value = 0.5;
				}
				chainHead.connect(filter);
				chainHead = filter;
				nodes.push(filter);
			}

			const gain = ctx.createGain();
			gain.gain.value = 0;
			nodes.push(gain);

			if (this._state.ambientBed === "rain" && typeof ctx.createOscillator === "function") {
				const modGain = ctx.createGain();
				modGain.gain.value = 0.85;
				const sway = ctx.createOscillator();
				sway.type = "sine";
				sway.frequency.value = 0.18;
				const swayDepth = ctx.createGain();
				swayDepth.gain.value = 0.15;
				sway.connect(swayDepth);
				swayDepth.connect(modGain.gain);
				chainHead.connect(modGain);
				modGain.connect(gain);
				sway.start(t);
				nodes.push(modGain, sway, swayDepth);
				sources.push(sway);
			} else {
				chainHead.connect(gain);
			}

			gain.connect(this._masterGain);
			source.start(t);

			const target = this._targetAmbientGain();
			gain.gain.setValueAtTime(0, t);
			gain.gain.linearRampToValueAtTime(target, t + RAMP_SECONDS);

			const bed = {
				kind: this._state.ambientBed,
				gain,
				nodes,
				sources,
				stopping: false,
				stopAt: Infinity,
			};
			this._ambientVoices.add(bed);
			this._activeAmbient = bed;
			return bed;
		} catch {
			for (const node of nodes) {
				try {
					node.disconnect?.();
				} catch {
					/* ignore */
				}
			}
			return null;
		}
	}

	_fadeOutAmbient(bed) {
		if (!bed || bed.stopping || !this._context) return;
		bed.stopping = true;
		const t = this._context.currentTime;
		rampParam(bed.gain.gain, 0, t, RAMP_SECONDS, this._targetAmbientGain());
		const stopAt = t + RAMP_SECONDS + 0.03;
		bed.stopAt = stopAt;
		for (const source of bed.sources) {
			try {
				source.stop(stopAt);
			} catch {
				/* already stopped */
			}
		}
	}

	_disconnectAmbient(bed) {
		for (const node of bed.nodes || []) {
			try {
				node?.disconnect?.();
			} catch {
				/* ignore */
			}
		}
	}

	_applyMasterGain(seconds = 0.25) {
		if (!this._context || !this._masterGain) return;
		const param = this._masterGain.gain;
		const target = this._targetMasterGain();
		const now = this._context.currentTime;
		rampParam(param, target, now, seconds, target);
	}

	_spawnVoice() {
		if (!this._context || !this._masterGain) return null;
		const ctx = this._context;
		const t = ctx.currentTime;
		let voice = null;
		let voiceGain = null;
		try {
			voiceGain = ctx.createGain();
			voiceGain.gain.value = 0;
			voiceGain.connect(this._masterGain);

			if (this._state.mode === "binaural") {
				const left = ctx.createOscillator();
				const right = ctx.createOscillator();
				left.type = "sine";
				right.type = "sine";
				left.frequency.value = this._state.carrierHz;
				right.frequency.value = this._state.carrierHz + this._state.beatHz;

				const merger = ctx.createChannelMerger(2);
				left.connect(merger, 0, 0);
				right.connect(merger, 0, 1);
				merger.connect(voiceGain);

				voice = {
					kind: "binaural",
					left,
					right,
					merger,
					voiceGain,
					oscillators: [left, right],
					stopping: false,
					stopAt: Infinity,
				};
			} else {
				const carrier = ctx.createOscillator();
				const lfo = ctx.createOscillator();
				carrier.type = "sine";
				lfo.type = "sine";
				carrier.frequency.value = this._state.carrierHz;
				lfo.frequency.value = this._state.beatHz;

				// Raised-sine amplitude modulation: 0.5 offset + 0.5 * sin(LFO).
				const modulationGain = ctx.createGain();
				modulationGain.gain.value = 0.5;
				const lfoDepth = ctx.createGain();
				lfoDepth.gain.value = 0.5;
				lfo.connect(lfoDepth);
				lfoDepth.connect(modulationGain.gain);
				carrier.connect(modulationGain);
				modulationGain.connect(voiceGain);

				voice = {
					kind: "isochronic",
					carrier,
					lfo,
					modulationGain,
					lfoDepth,
					voiceGain,
					oscillators: [carrier, lfo],
					stopping: false,
					stopAt: Infinity,
				};
			}

			for (const oscillator of voice.oscillators) oscillator.start(t);
			voiceGain.gain.setValueAtTime(0, t);
			voiceGain.gain.linearRampToValueAtTime(1, t + RAMP_SECONDS);
		} catch {
			if (voice) this._disconnectVoice(voice);
			else if (voiceGain) {
				try {
					voiceGain.disconnect();
				} catch {
					/* ignore */
				}
			}
			return null;
		}

		this._voices.add(voice);
		this._activeVoice = voice;
		return voice;
	}

	_fadeOutVoice(voice) {
		if (!voice || voice.stopping || !this._context) return;
		voice.stopping = true;
		const t = this._context.currentTime;
		rampParam(voice.voiceGain.gain, 0, t, RAMP_SECONDS, 1);

		const stopAt = t + RAMP_SECONDS + 0.03;
		voice.stopAt = stopAt;
		for (const oscillator of voice.oscillators) {
			try {
				oscillator.stop(stopAt);
			} catch {
				/* already stopped */
			}
		}
	}

	_rampVoiceFrequencies(voice) {
		if (!voice || !this._context) return;
		const t = this._context.currentTime;

		if (voice.kind === "binaural") {
			rampParam(voice.left.frequency, this._state.carrierHz, t, RAMP_SECONDS, this._state.carrierHz);
			rampParam(
				voice.right.frequency,
				this._state.carrierHz + this._state.beatHz,
				t,
				RAMP_SECONDS,
				this._state.carrierHz + this._state.beatHz
			);
		} else {
			rampParam(voice.carrier.frequency, this._state.carrierHz, t, RAMP_SECONDS, this._state.carrierHz);
			rampParam(voice.lfo.frequency, this._state.beatHz, t, RAMP_SECONDS, this._state.beatHz);
		}
	}

	_pruneVoices() {
		if (!this._context) return;
		const now = this._context.currentTime;
		for (const voice of [...this._voices]) {
			if (voice.stopping && voice.stopAt <= now) {
				this._disconnectVoice(voice);
				this._voices.delete(voice);
			}
		}
		for (const bed of [...this._ambientVoices]) {
			if (bed.stopping && bed.stopAt <= now) {
				this._disconnectAmbient(bed);
				this._ambientVoices.delete(bed);
			}
		}
	}

	_disconnectVoice(voice) {
		const nodes = [
			voice.left,
			voice.right,
			voice.merger,
			voice.carrier,
			voice.lfo,
			voice.modulationGain,
			voice.lfoDepth,
			voice.voiceGain,
		];
		for (const node of nodes) {
			if (!node || typeof node.disconnect !== "function") continue;
			try {
				node.disconnect();
			} catch {
				/* ignore */
			}
		}
	}
}
