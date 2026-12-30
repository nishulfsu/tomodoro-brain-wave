import test from "node:test";
import assert from "node:assert/strict";

import {
	AudioEngine,
	AUDIO_MODES,
	AMBIENT_BEDS,
	CHIME_STYLES,
	PRESETS,
	PHASE_PRESETS,
	DEFAULT_AUDIO,
	DEFAULT_MASTER_GAIN,
	RAMP_SECONDS,
	BEAT_RANGE,
	CARRIER_RANGE,
	perceptualGain,
	normalizeTuning,
	matchPreset,
	getPhasePreset,
} from "../js/audio-engine.js";

class FakeParam {
	constructor(value = 0) {
		this.value = value;
		this.calls = [];
	}
	setValueAtTime(value, time) {
		this.value = value;
		this.calls.push({ type: "setValueAtTime", value, time });
	}
	linearRampToValueAtTime(value, time) {
		this.value = value;
		this.calls.push({ type: "linearRampToValueAtTime", value, time });
	}
	exponentialRampToValueAtTime(value, time) {
		this.value = value;
		this.calls.push({ type: "exponentialRampToValueAtTime", value, time });
	}
	cancelScheduledValues(time) {
		this.calls.push({ type: "cancelScheduledValues", time });
	}
}

class FakeNode {
	constructor(ctx, kind) {
		this.ctx = ctx;
		this.kind = kind;
		this.connections = [];
		this.disconnected = false;
	}
	connect(destination, output = 0, input = 0) {
		this.connections.push({ destination, output, input });
		return destination;
	}
	disconnect() {
		this.disconnected = true;
	}
}

class FakeGain extends FakeNode {
	constructor(ctx) {
		super(ctx, "gain");
		this.gain = new FakeParam(1);
	}
}

class FakeOscillator extends FakeNode {
	constructor(ctx) {
		super(ctx, "oscillator");
		this.type = "sine";
		this.frequency = new FakeParam(440);
		this.startedAt = null;
		this.stoppedAt = null;
	}
	start(time) {
		this.startedAt = time;
	}
	stop(time) {
		this.stoppedAt = time;
	}
}

class FakeMerger extends FakeNode {
	constructor(ctx, channelCount) {
		super(ctx, "merger");
		this.channelCount = channelCount;
	}
}

class FakeAudioContext {
	constructor({ state = "suspended", resumeRejects = false } = {}) {
		this.state = state;
		this.currentTime = 0;
		this.resumeRejects = resumeRejects;
		this.destination = new FakeNode(this, "destination");
		this.created = [];
		this.resumeCalls = 0;
		this.closeCalls = 0;
	}
	createGain() {
		const node = new FakeGain(this);
		this.created.push(node);
		return node;
	}
	createOscillator() {
		const node = new FakeOscillator(this);
		this.created.push(node);
		return node;
	}
	createChannelMerger(channels = 2) {
		const node = new FakeMerger(this, channels);
		this.created.push(node);
		return node;
	}
	resume() {
		this.resumeCalls += 1;
		if (this.resumeRejects) return Promise.reject(new Error("blocked"));
		this.state = "running";
		return Promise.resolve();
	}
	close() {
		this.closeCalls += 1;
		this.state = "closed";
		return Promise.resolve();
	}
}

function makeEngine(options = {}) {
	const contexts = [];
	const factory = () => {
		const ctx = new FakeAudioContext(options.contextOptions);
		contexts.push(ctx);
		return ctx;
	};
	const engine = new AudioEngine({ contextFactory: factory, settings: options.settings });
	return { engine, contexts, factory };
}

const gains = (ctx) => ctx.created.filter((node) => node.kind === "gain");
const oscillators = (ctx) => ctx.created.filter((node) => node.kind === "oscillator");
const mergers = (ctx) => ctx.created.filter((node) => node.kind === "merger");

function masterGain(ctx) {
	return ctx.created[0];
}

function voiceNodes(ctx) {
	const osc = oscillators(ctx);
	const gain = gains(ctx);
	const merger = mergers(ctx);
	return { osc, gain, merger };
}

test("constants match the spec preset table and slider ranges", () => {
	assert.deepEqual(AUDIO_MODES, ["binaural", "isochronic"]);
	assert.equal(BEAT_RANGE.min, 1);
	assert.equal(BEAT_RANGE.max, 50);
	assert.equal(BEAT_RANGE.step, 0.5);
	assert.equal(CARRIER_RANGE.min, 100);
	assert.equal(CARRIER_RANGE.max, 400);
	assert.equal(CARRIER_RANGE.step, 5);
	assert.equal(DEFAULT_MASTER_GAIN, 0.18);
	assert.ok(RAMP_SECONDS >= 0.3 && RAMP_SECONDS <= 0.5);

	assert.deepEqual(
		Object.values(PRESETS).map(({ name, beatHz, carrierHz }) => [name, beatHz, carrierHz]),
		[
			["Gamma", 40, 220],
			["Beta", 16, 200],
			["Alpha", 10, 180],
			["Theta", 6, 150],
			["Delta", 2.5, 120],
		]
	);
	for (const preset of Object.values(PRESETS)) {
		assert.equal(typeof preset.use, "string");
		assert.ok(preset.use.length > 0);
	}
	assert.deepEqual(PHASE_PRESETS, { focus: "beta", short: "alpha", long: "theta" });
	assert.equal(getPhasePreset("focus"), "beta");
	assert.equal(getPhasePreset("short"), "alpha");
	assert.equal(getPhasePreset("long"), "theta");
	assert.equal(getPhasePreset("unknown"), null);
});

test("perceptual gain is conservative, quadratic and respects mute", () => {
	assert.equal(perceptualGain(0), 0);
	assert.equal(perceptualGain(100), DEFAULT_MASTER_GAIN);
	assert.equal(perceptualGain(50), DEFAULT_MASTER_GAIN * 0.25);
	assert.ok(Math.abs(perceptualGain(70) - 0.0882) < 1e-9);
	assert.equal(perceptualGain(100, true), 0);
	assert.equal(perceptualGain(70, true), 0);
	assert.ok(perceptualGain(70) < perceptualGain(90));
	assert.equal(perceptualGain(-10), 0);
	assert.equal(perceptualGain(999), DEFAULT_MASTER_GAIN);
});

test("tuning normalizes to slider ranges and steps and matches presets", () => {
	assert.deepEqual(normalizeTuning({ beatHz: 0, carrierHz: 999 }), { beatHz: 1, carrierHz: 400 });
	assert.deepEqual(normalizeTuning({ beatHz: 60, carrierHz: 20 }), { beatHz: 50, carrierHz: 100 });
	assert.deepEqual(normalizeTuning({ beatHz: 16.3, carrierHz: 203 }), { beatHz: 16.5, carrierHz: 205 });
	assert.equal(matchPreset(16, 200), "beta");
	assert.equal(matchPreset(40, 220), "gamma");
	assert.equal(matchPreset(16.5, 200), "custom");
});

test("constructor never creates an AudioContext and start fails cleanly without unlock", () => {
	let factoryCalls = 0;
	const engine = new AudioEngine({
		contextFactory: () => {
			factoryCalls += 1;
			return new FakeAudioContext();
		},
	});
	assert.equal(factoryCalls, 0);
	assert.equal(engine.isUnlocked, false);
	assert.equal(engine.contextState, "uninitialized");
	assert.equal(engine.start(), false);
	assert.equal(engine.playChime(), false);
	assert.equal(factoryCalls, 0);
	assert.equal(engine.getState().isPlaying, false);
});

test("unlock creates and resumes the context once inside the gesture and installs master gain", async () => {
	const { engine, contexts } = makeEngine();
	const result = engine.unlock();
	assert.equal(contexts.length, 1);
	const ctx = contexts[0];
	assert.equal(ctx.resumeCalls, 1);
	assert.equal(await result, true);
	assert.equal(ctx.state, "running");
	assert.equal(engine.isUnlocked, true);
	assert.equal(engine.contextState, "running");

	const master = masterGain(ctx);
	assert.equal(master.kind, "gain");
	assert.equal(master.connections.length, 1);
	assert.equal(master.connections[0].destination, ctx.destination);
	assert.ok(Math.abs(master.gain.value - 0.0882) < 1e-9);

	assert.equal(await engine.unlock(), true);
	assert.equal(contexts.length, 1);
	assert.equal(ctx.resumeCalls, 1);
});

test("unlock catches resume rejection and missing Web Audio without throwing", async () => {
	const { engine } = makeEngine({ contextOptions: { resumeRejects: true } });
	assert.equal(await engine.unlock(), false);
	assert.equal(engine.isUnlocked, true);
	assert.equal(engine.playChime(), false);

	let factoryCalls = 0;
	const broken = new AudioEngine({
		contextFactory: () => {
			factoryCalls += 1;
			throw new Error("AudioContext blocked");
		},
	});
	assert.equal(await broken.unlock(), false);
	assert.equal(factoryCalls, 1);
	assert.equal(broken.start(), false);
});

test("binaural mode routes carrier and carrier+beat to left and right channels via ChannelMerger(2)", async () => {
	const { engine, contexts } = makeEngine({ settings: { mode: "binaural", preset: "beta" } });
	await engine.unlock();
	const ctx = contexts[0];
	ctx.currentTime = 1;
	assert.equal(engine.start(), true);
	assert.equal(engine.isPlaying, true);

	const master = masterGain(ctx);
	const voiceGain = gains(ctx)[1];
	const [left, right] = oscillators(ctx);
	const [merger] = mergers(ctx);

	assert.equal(merger.channelCount, 2);
	assert.equal(left.type, "sine");
	assert.equal(right.type, "sine");
	assert.equal(left.frequency.value, 200);
	assert.equal(right.frequency.value, 216);
	assert.equal(left.startedAt, 1);
	assert.equal(right.startedAt, 1);
	assert.equal(left.stoppedAt, null);

	// Left goes to merger input 0, right to input 1.
	assert.deepEqual(left.connections, [{ destination: merger, output: 0, input: 0 }]);
	assert.deepEqual(right.connections, [{ destination: merger, output: 0, input: 1 }]);
	assert.deepEqual(merger.connections, [{ destination: voiceGain, output: 0, input: 0 }]);
	assert.deepEqual(voiceGain.connections, [{ destination: master, output: 0, input: 0 }]);
	assert.ok(voiceGain.gain.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 1 && call.time === 1 + RAMP_SECONDS));
	assert.equal(voiceGain.gain.calls[0].value, 0);
	assert.ok(voiceGain.gain.calls[0].type === "setValueAtTime");
});

test("isochronic mode uses a sine LFO with 0.5 offset and 0.5 depth for smooth amplitude modulation", async () => {
	const { engine, contexts } = makeEngine({ settings: { mode: "isochronic", preset: "beta" } });
	await engine.unlock();
	const ctx = contexts[0];
	assert.equal(engine.start(), true);

	assert.equal(mergers(ctx).length, 0);
	const allGains = gains(ctx);
	const [voiceGain, modulationGain, lfoDepth] = allGains.slice(1);
	const [carrier, lfo] = oscillators(ctx);

	assert.equal(carrier.type, "sine");
	assert.equal(lfo.type, "sine");
	assert.equal(carrier.frequency.value, 200);
	assert.equal(lfo.frequency.value, 16);
	assert.equal(modulationGain.gain.value, 0.5);
	assert.equal(lfoDepth.gain.value, 0.5);
	assert.equal(modulationGain.gain.calls.length, 0, "no square-wave gain jumps");

	assert.deepEqual(lfo.connections, [{ destination: lfoDepth, output: 0, input: 0 }]);
	assert.deepEqual(lfoDepth.connections, [{ destination: modulationGain.gain, output: 0, input: 0 }]);
	assert.deepEqual(carrier.connections, [{ destination: modulationGain, output: 0, input: 0 }]);
	assert.deepEqual(modulationGain.connections, [{ destination: voiceGain, output: 0, input: 0 }]);
	assert.equal(carrier.startedAt, 0);
	assert.equal(lfo.startedAt, 0);
	assert.ok(voiceGain.gain.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 1 && call.time === RAMP_SECONDS));
});

test("start, pause and stop all fade over 400ms and schedule oscillator stops", async () => {
	const { engine, contexts } = makeEngine();
	await engine.unlock();
	const ctx = contexts[0];
	engine.start();
	const voiceGain = gains(ctx)[1];
	const voiceOsc = oscillators(ctx);
	const fadeIn = voiceGain.gain.calls.find((call) => call.type === "linearRampToValueAtTime" && call.value === 1);
	assert.equal(fadeIn.time, RAMP_SECONDS);

	ctx.currentTime = 2;
	assert.equal(engine.pause(), true);
	assert.equal(engine.isPlaying, false);
	const fadeOut = voiceGain.gain.calls.find((call) => call.type === "linearRampToValueAtTime" && call.value === 0);
	assert.ok(fadeOut, "pause schedules a ramp to zero");
	assert.equal(fadeOut.time, 2 + RAMP_SECONDS);
	for (const osc of voiceOsc) assert.equal(osc.stoppedAt, 2 + RAMP_SECONDS + 0.03);

	// Starting again creates a new voice while the old one finishes fading.
	ctx.currentTime = 2.1;
	assert.equal(engine.start(), true);
	assert.equal(engine.isPlaying, true);
	assert.equal(gains(ctx).length, 3);
	assert.equal(oscillators(ctx).length, 4);
	assert.equal(engine.stop(), true);
	assert.equal(engine.isPlaying, false);
});

test("preset switches and tuning changes ramp oscillator frequencies without clicks", async () => {
	const { engine, contexts } = makeEngine({ settings: { mode: "binaural", preset: "beta" } });
	await engine.unlock();
	const ctx = contexts[0];
	engine.start();
	const [left, right] = oscillators(ctx);
	ctx.currentTime = 3;

	assert.equal(engine.setPreset("gamma"), true);
	assert.deepEqual(engine.getState().preset, "gamma");
	assert.equal(engine.getState().beatHz, 40);
	assert.equal(engine.getState().carrierHz, 220);
	assert.ok(left.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 220 && call.time === 3 + RAMP_SECONDS));
	assert.ok(right.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 260 && call.time === 3 + RAMP_SECONDS));
	assert.equal(left.frequency.value, 220);
	assert.equal(right.frequency.value, 260);

	ctx.currentTime = 4;
	assert.equal(engine.setTuning({ beatHz: 12, carrierHz: 190 }), true);
	assert.equal(engine.getState().preset, "custom");
	assert.equal(engine.getState().beatHz, 12);
	assert.equal(engine.getState().carrierHz, 190);
	assert.ok(left.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 190 && call.time === 4 + RAMP_SECONDS));
	assert.ok(right.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 202 && call.time === 4 + RAMP_SECONDS));

	// Switching to isochronic while playing crossfades to a fresh LFO voice.
	ctx.currentTime = 5;
	assert.equal(engine.setMode("isochronic"), true);
	assert.equal(engine.isPlaying, true);
	assert.equal(engine.getState().mode, "isochronic");
	const oldLeft = left;
	const oldRight = right;
	assert.equal(oldLeft.stoppedAt, 5 + RAMP_SECONDS + 0.03);
	assert.equal(oldRight.stoppedAt, 5 + RAMP_SECONDS + 0.03);
	const activeOsc = oscillators(ctx).filter((osc) => osc.stoppedAt === null);
	assert.equal(activeOsc.length, 2);
	const [carrier, lfo] = activeOsc;
	assert.equal(carrier.frequency.value, 190);
	assert.equal(lfo.frequency.value, 12);

	ctx.currentTime = 6;
	engine.setTuning({ beatHz: 8, carrierHz: 160 });
	assert.ok(carrier.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 160 && call.time === 6 + RAMP_SECONDS));
	assert.ok(lfo.frequency.calls.some((call) => call.type === "linearRampToValueAtTime" && call.value === 8 && call.time === 6 + RAMP_SECONDS));
});

test("master gain follows the perceptual volume curve and independent mute", async () => {
	const { engine, contexts } = makeEngine({ settings: { volume: 70 } });
	await engine.unlock();
	const ctx = contexts[0];
	const master = masterGain(ctx);

	ctx.currentTime = 1;
	assert.equal(engine.setVolume(100), 100);
	const loud = master.gain.calls.at(-1);
	assert.equal(loud.type, "linearRampToValueAtTime");
	assert.equal(loud.value, 0.18);
	assert.equal(loud.time, 1.25);

	ctx.currentTime = 2;
	engine.setMuted(true);
	const muted = master.gain.calls.at(-1);
	assert.equal(muted.value, 0);
	assert.equal(engine.getState().muted, true);

	ctx.currentTime = 3;
	engine.setVolume(50);
	assert.equal(master.gain.calls.at(-1).value, 0, "mute keeps gain at zero while volume changes");

	ctx.currentTime = 4;
	engine.setMuted(false);
	assert.equal(master.gain.calls.at(-1).value, 0.045);
	assert.equal(engine.getState().volume, 50);
});

test("completion chime has three soft decaying sine harmonics routed independently of the generator", async () => {
	const { engine, contexts } = makeEngine({ settings: { volume: 100, muted: true } });
	await engine.unlock();
	const ctx = contexts[0];
	const before = ctx.created.length;
	assert.equal(engine.playChime(), true);
	const created = ctx.created.slice(before);
	const output = created.find((node) => node.kind === "gain");
	const tones = created.filter((node) => node.kind === "oscillator");
	const envelopes = created.filter((node) => node.kind === "gain" && node !== output);

	assert.equal(output.connections.length, 1);
	assert.equal(output.connections[0].destination, ctx.destination);
	assert.equal(tones.length, 3);
	assert.equal(envelopes.length, 3);
	assert.deepEqual(tones.map((tone) => tone.frequency.value), [523.25, 1046.5, 1569.75]);
	for (const tone of tones) {
		assert.equal(tone.type, "sine");
		assert.equal(tone.startedAt !== null, true);
		assert.equal(tone.stoppedAt > tone.startedAt, true);
	}
	for (const envelope of envelopes) {
		const types = envelope.gain.calls.map((call) => call.type);
		assert.ok(types.includes("setValueAtTime"));
		assert.ok(types.includes("linearRampToValueAtTime"));
		assert.ok(types.includes("exponentialRampToValueAtTime"));
		const decay = envelope.gain.calls.find((call) => call.type === "exponentialRampToValueAtTime");
		assert.ok(decay.value <= 0.0001);
		assert.ok(decay.time > toneAttack(envelope));
	}
	assert.equal(gains(ctx).some((gain) => gain === masterGain(ctx) && gain.connections.some((c) => c.destination === output)), false);
	assert.equal(engine.isPlaying, false, "chime never starts the continuous generator");
});

function toneAttack(envelope) {
	return envelope.gain.calls.find((call) => call.type === "linearRampToValueAtTime").time;
}

test("chime respects its own toggle and never resumes a suspended context", async () => {
	const { engine, contexts } = makeEngine();
	await engine.unlock();
	const ctx = contexts[0];
	engine.setChimeEnabled(false);
	assert.equal(engine.getState().chimeEnabled, false);
	assert.equal(engine.playChime(), false);
	engine.setChimeEnabled(true);
	assert.equal(engine.playChime(), true);

	ctx.state = "suspended";
	const count = ctx.created.length;
	assert.equal(engine.playChime(), false);
	assert.equal(ctx.created.length, count, "no nodes scheduled while suspended");
	assert.equal(ctx.resumeCalls, 1, "playChime never calls resume outside a gesture");
});

test("phase auto-switch is opt-in, maps modes to presets, and allows manual overrides", () => {
	const { engine } = makeEngine({ settings: { preset: "beta", phaseAutoSwitch: false } });
	assert.equal(engine.applyPhasePreset("short"), false);
	assert.equal(engine.getState().preset, "beta");

	engine.setPhaseAutoSwitch(true);
	assert.equal(engine.applyPhasePreset("short"), true);
	assert.equal(engine.getState().preset, "alpha");
	assert.equal(engine.getState().beatHz, 10);
	assert.equal(engine.getState().carrierHz, 180);
	assert.equal(engine.applyPhasePreset("long"), true);
	assert.equal(engine.getState().preset, "theta");
	assert.equal(engine.applyPhasePreset("focus"), true);
	assert.equal(engine.getState().preset, "beta");

	assert.equal(engine.setPreset("gamma"), true);
	assert.equal(engine.getState().preset, "gamma");
	assert.equal(engine.applyPhasePreset("focus"), true);
	assert.equal(engine.getState().preset, "beta");

	engine.setPhaseAutoSwitch(false);
	assert.equal(engine.applyPhasePreset("long"), false);
	assert.equal(engine.getState().preset, "beta");
});

test("invalid inputs are ignored without throwing", async () => {
	const { engine } = makeEngine();
	assert.equal(engine.setPreset("nope"), false);
	assert.equal(engine.setMode("unknown-mode"), false);
	assert.equal(engine.setPreset("gamma"), true);
	await engine.unlock();
	assert.equal(engine.setMode("binaural"), true);
	assert.equal(engine.setPreset("beta"), true);
	assert.equal(engine.setMode("binaural"), true);
	assert.equal(engine.setTuning({ beatHz: "abc", carrierHz: undefined }), true);
	assert.equal(engine.getState().beatHz, 16);
});

test("settings merge with defaults and infer custom tuning", () => {
	const { engine } = makeEngine({ settings: { preset: "gamma" } });
	assert.equal(engine.getState().preset, "gamma");
	assert.equal(engine.getState().beatHz, 40);
	assert.equal(engine.getState().carrierHz, 220);

	const custom = makeEngine({ settings: { preset: "beta", beatHz: 12, carrierHz: 190, volume: 200 } }).engine;
	assert.equal(custom.getState().preset, "custom");
	assert.equal(custom.getState().beatHz, 12);
	assert.equal(custom.getState().carrierHz, 190);
	assert.equal(custom.getState().volume, 100);

	const fallback = makeEngine({ settings: { mode: "bogus" } }).engine;
	assert.equal(fallback.getState().mode, DEFAULT_AUDIO.mode);
});

test("old faded voices are pruned once their stop time passes", async () => {
	const { engine, contexts } = makeEngine();
	await engine.unlock();
	const ctx = contexts[0];
	engine.start();
	ctx.currentTime = 1;
	engine.pause();
	ctx.currentTime = 2;
	engine.start();
	assert.equal(gains(ctx).length, 3);
	const oldVoiceGain = gains(ctx)[1];
	const oldVoiceOsc = oscillators(ctx).slice(0, 2);
	assert.equal(oldVoiceGain.disconnected, true);
	assert.equal(oldVoiceOsc[0].disconnected, true);
});

test("dispose stops nodes, closes the context and is idempotent", async () => {
	const { engine, contexts } = makeEngine();
	await engine.unlock();
	const ctx = contexts[0];
	engine.start();
	const oscs = oscillators(ctx);
	engine.dispose();
	assert.equal(engine.isPlaying, false);
	for (const osc of oscs) assert.notEqual(osc.stoppedAt, null);
	assert.equal(ctx.closeCalls, 1);
	assert.equal(engine.start(), false);
	assert.equal(engine.playChime(), false);
	assert.equal(engine.setPreset("delta"), false);
	engine.dispose();
	assert.equal(ctx.closeCalls, 1);
});

test("ramps preserve instantaneous value on interruption and use cancelAndHoldAtTime when available", async () => {
	// Case 1: browser supports cancelAndHoldAtTime
	const heldCalls = [];
	const ctxWithHold = new FakeAudioContext();
	const origCreateGain = ctxWithHold.createGain.bind(ctxWithHold);
	ctxWithHold.createGain = () => {
		const g = origCreateGain();
		g.gain.cancelAndHoldAtTime = (time) => {
			heldCalls.push({ type: "cancelAndHoldAtTime", time });
			g.gain.calls.push({ type: "cancelAndHoldAtTime", time });
		};
		return g;
	};
	const engineHold = new AudioEngine({ contextFactory: () => ctxWithHold });
	await engineHold.unlock();
	engineHold.start();
	ctxWithHold.currentTime = 0.15;
	engineHold.pause();
	assert.ok(heldCalls.length > 0, "uses cancelAndHoldAtTime when supported");

	// Case 2: fallback without cancelAndHoldAtTime reads current value before cancelScheduledValues
	const ctxRevert = new FakeAudioContext();
	const origCreateGain2 = ctxRevert.createGain.bind(ctxRevert);
	ctxRevert.createGain = () => {
		const g = origCreateGain2();
		g.gain.cancelScheduledValues = (time) => {
			g.gain.calls.push({ type: "cancelScheduledValues", time });
			// Simulate browser reverting param.value to pre-ramp value on cancel.
			g.gain.value = 0;
		};
		return g;
	};
	const engineRevert = new AudioEngine({ contextFactory: () => ctxRevert });
	await engineRevert.unlock();
	engineRevert.start();
	const voiceGain = gains(ctxRevert)[1];
	voiceGain.gain.value = 0.6;
	ctxRevert.currentTime = 0.2;
	engineRevert.pause();
	const anchor = voiceGain.gain.calls.filter((c) => c.type === "setValueAtTime").at(-1);
	assert.equal(anchor.value, 0.6, "captures current value before cancelScheduledValues");
});

test("spawn failure cleans up voiceGain without throwing ReferenceError and chime disconnects on end", async () => {
	const ctx = new FakeAudioContext();
	let failNextOsc = true;
	const origCreateOsc = ctx.createOscillator.bind(ctx);
	ctx.createOscillator = () => {
		if (failNextOsc) {
			failNextOsc = false;
			throw new Error("oscillator boom");
		}
		return origCreateOsc();
	};
	const engine = new AudioEngine({ contextFactory: () => ctx });
	await engine.unlock();
	assert.equal(engine.start(), false);
	assert.equal(gains(ctx)[1].disconnected, true, "voiceGain disconnected on setup error");

	const before = ctx.created.length;
	assert.equal(engine.playChime(), true);
	const created = ctx.created.slice(before);
	const output = created.find((n) => n.kind === "gain");
	const oscs = created.filter((n) => n.kind === "oscillator");
	for (const osc of oscs) osc.onended?.();
	assert.equal(output.disconnected, true, "chime output gain disconnected after last harmonic ends");
});

test("supports custom phase presets, per-task override, chime styles, and ambient masking beds", async () => {
	assert.deepEqual(AMBIENT_BEDS, ["off", "pink", "brown", "rain"]);
	assert.deepEqual(CHIME_STYLES, ["bell", "chord", "bowl", "digital"]);

	const ctx = new FakeAudioContext();
	ctx.sampleRate = 8000;
	ctx.buffers = [];
	ctx.bufferSources = [];
	ctx.filters = [];
	ctx.createBuffer = (channels, length, sampleRate) => {
		const arrays = Array.from({ length: channels }, () => new Float32Array(length));
		const buf = {
			numberOfChannels: channels,
			length,
			sampleRate,
			getChannelData: (i) => arrays[i],
		};
		ctx.buffers.push(buf);
		return buf;
	};
	ctx.createBufferSource = () => {
		const src = {
			kind: "bufferSource",
			buffer: null,
			loop: false,
			startedAt: null,
			stoppedAt: null,
			connections: [],
			disconnected: false,
			connect(dest) {
				this.connections.push(dest);
				return dest;
			},
			disconnect() {
				this.disconnected = true;
			},
			start(t) {
				this.startedAt = t;
			},
			stop(t) {
				this.stoppedAt = t;
			},
		};
		ctx.bufferSources.push(src);
		return src;
	};
	ctx.createBiquadFilter = () => {
		const filter = {
			kind: "filter",
			type: "lowpass",
			frequency: new FakeParam(1000),
			Q: new FakeParam(1),
			connections: [],
			disconnected: false,
			connect(dest) {
				this.connections.push(dest);
				return dest;
			},
			disconnect() {
				this.disconnected = true;
			},
		};
		ctx.filters.push(filter);
		return filter;
	};

	const engine = new AudioEngine({
		contextFactory: () => ctx,
		settings: {
			phaseAutoSwitch: true,
			phasePresets: { focus: "gamma", short: "alpha", long: "delta" },
			ambientBed: "pink",
			ambientVolume: 50,
			chimeEnabled: false,
			chimeStyle: "chord",
			chimeVolume: 80,
		},
	});
	await engine.unlock();

	assert.equal(engine.applyPhasePreset("focus"), true);
	assert.equal(engine.getState().preset, "gamma");
	assert.equal(engine.applyPhasePreset("focus", "alpha"), true);
	assert.equal(engine.getState().preset, "alpha");
	assert.equal(engine.applyPhasePreset("long"), true);
	assert.equal(engine.getState().preset, "delta");

	// Start spawns brainwave voice + looping pink ambient bed
	assert.equal(engine.start(), true);
	assert.equal(ctx.bufferSources.length, 1);
	assert.equal(ctx.bufferSources[0].loop, true);
	assert.equal(ctx.filters[0].type, "lowpass");

	// Switching to rain fades out previous bed and starts bandpass rain bed
	ctx.currentTime = 1;
	assert.equal(engine.setAmbientBed("rain"), true);
	assert.equal(ctx.bufferSources.length, 2);
	assert.notEqual(ctx.bufferSources[0].stoppedAt, null);
	assert.equal(ctx.filters[1].type, "bandpass");

	// Test chime works via force even when chimeEnabled is false, using chord recipe
	const before = ctx.created.length;
	assert.equal(engine.playChime(), false);
	assert.equal(engine.playChime({ force: true }), true);
	const chordTones = ctx.created.slice(before).filter((n) => n.kind === "oscillator");
	assert.deepEqual(chordTones.map((o) => o.frequency.value), [523.25, 659.25, 783.99]);

	engine.setChimeStyle("digital");
	const beforeDigital = ctx.created.length;
	assert.equal(engine.playChime({ force: true }), true);
	const digitalTones = ctx.created.slice(beforeDigital).filter((n) => n.kind === "oscillator");
	assert.equal(digitalTones.length, 2);

	engine.dispose();
	assert.notEqual(ctx.bufferSources[1].stoppedAt, null);
});
