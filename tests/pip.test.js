import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TimerEngine } from '../js/timer.js';
import {
  PIP_METHODS,
  PipController,
  createPipController,
  computeProgress,
  supportsDocumentPictureInPicture,
  default as DefaultPipController,
} from '../js/pip.js';

/* ------------------------------------------------------------------ DOM stub */

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

const TAG_RE = /<\/?([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const ATTR_RE = /([:@\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function createStyle() {
  const style = {
    declarations: [],
    setProperty(name, value) {
      style.declarations.push([String(name), String(value)]);
      style[name] = String(value);
    },
    getPropertyValue(name) {
      const value = style[name];
      return value === undefined ? '' : value;
    },
    removeProperty(name) {
      delete style[name];
    },
  };
  return style;
}

function matchesSimple(element, selector) {
  if (!selector || typeof element?.tagName !== 'string') return false;
  if (selector.startsWith('.')) return element._classes.has(selector.slice(1));
  if (selector.startsWith('#')) return element.id === selector.slice(1);
  const attribute = /^\[([\w:-]+)(?:([~^$*|]?=)"?([^"\]]*)"?)?\]$/.exec(selector);
  if (attribute) {
    const name = attribute[1].toLowerCase();
    if (!element.attributes.has(name)) return false;
    if (attribute[2] === undefined) return true;
    return element.attributes.get(name) === attribute[3];
  }
  return element.tagName === selector.toUpperCase();
}

function matchesSelector(element, selector) {
  return String(selector)
    .split(',')
    .some((part) => matchesSimple(element, part.trim()));
}

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }

  addEventListener(type, listener, options) {
    if (typeof listener !== 'function') return;
    const list = this._listeners.get(type) || [];
    list.push({ listener, once: Boolean(options && options.once) });
    this._listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    const next = list.filter((entry) => entry.listener !== listener);
    if (next.length > 0) this._listeners.set(type, next);
    else this._listeners.delete(type);
  }

  listenerCount(type) {
    return (this._listeners.get(type) || []).length;
  }

  _invoke(type, event) {
    event.type = type;
    event.currentTarget = this;
    for (const entry of [...(this._listeners.get(type) || [])]) {
      if (entry.once) this.removeEventListener(type, entry.listener);
      entry.listener.call(this, event);
    }
  }

  dispatchEvent(event) {
    if (!event || typeof event !== 'object') return true;
    let node = this;
    while (node) {
      node._invoke(event.type, event);
      node = node.parentNode || null;
    }
    return true;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName, doc = null) {
    super();
    this._doc = doc;
    this.tagName = String(tagName).toUpperCase();
    this.attributes = new Map();
    this.dataset = {};
    this.style = createStyle();
    this.children = [];
    this.parentNode = null;
    this.hidden = false;
    this.id = '';
    this._text = '';
    this._classes = new Set();
    this._html = '';

    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
      const config = doc?.canvasConfig || {};
      if (config.context === false) {
        this.getContext = () => null;
      } else {
        this.getContext = (type) => (type === '2d' ? (this._context ??= createFakeContext()) : null);
      }
      this.captureStream = typeof config.captureStream === 'function' ? config.captureStream : null;
    }

    if (this.tagName === 'VIDEO') {
      this.srcObject = null;
      this.muted = false;
      this.autoplay = false;
      this.playsInline = false;
      this.playCount = 0;
      this.pauseCount = 0;
      this.play = () => {
        this.playCount += 1;
        return Promise.resolve();
      };
      this.pause = () => {
        this.pauseCount += 1;
      };
    }
  }

  get className() {
    return [...this._classes].join(' ');
  }

  set className(value) {
    this._classes = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
  }

  get classList() {
    const classes = this._classes;
    return {
      add: (...names) => {
        for (const name of names) if (name) classes.add(name);
      },
      remove: (...names) => {
        for (const name of names) classes.delete(name);
      },
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      get length() {
        return classes.size;
      },
    };
  }

  get textContent() {
    return this._text;
  }

  set textContent(value) {
    this._text = value === null || value === undefined ? '' : String(value);
    this.children = [];
  }

  get innerHTML() {
    return this._html;
  }

  set innerHTML(value) {
    this._html = value === null || value === undefined ? '' : String(value);
    this._parse(this._html);
  }

  _parse(html) {
    this.children = [];
    const stack = [this];
    TAG_RE.lastIndex = 0;
    let match;
    while ((match = TAG_RE.exec(html)) !== null) {
      const [full, tagName, attrText, selfClose] = match;
      const upper = tagName.toUpperCase();
      if (full.startsWith('</')) {
        for (let index = stack.length - 1; index > 0; index -= 1) {
          if (stack[index].tagName === upper) {
            stack.length = index;
            break;
          }
        }
        continue;
      }
      const element = new FakeElement(upper, this._doc);
      applyAttributes(element, attrText);
      const parent = stack[stack.length - 1];
      element.parentNode = parent;
      parent.children.push(element);
      if (!selfClose && !VOID_TAGS.has(upper.toLowerCase())) stack.push(element);
    }
  }

  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children = parent.children.filter((child) => child !== this);
    this.parentNode = null;
  }

  setAttribute(name, value) {
    this.attributes.set(String(name).toLowerCase(), String(value));
  }

  getAttribute(name) {
    const value = this.attributes.get(String(name).toLowerCase());
    return value === undefined ? null : value;
  }

  removeAttribute(name) {
    this.attributes.delete(String(name).toLowerCase());
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentNode || null;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (matchesSelector(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function applyAttributes(element, attrText) {
  ATTR_RE.lastIndex = 0;
  let match;
  while ((match = ATTR_RE.exec(attrText)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    element.attributes.set(name, value);
    if (name === 'class') element.className = value;
    else if (name === 'id') element.id = value;
    else if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      element.dataset[key] = value;
    } else if (name === 'hidden') element.hidden = true;
    else if (name === 'width' || name === 'height') element[name] = Number(value) || 0;
    else if (name === 'muted' || name === 'autoplay') element[name] = true;
    else if (name === 'playsinline') element.playsInline = true;
  }
}

function createFakeContext() {
  const calls = [];
  const context = {
    calls,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    lineWidth: 0,
    lineCap: '',
    textAlign: '',
    textBaseline: '',
    save() {
      calls.push({ op: 'save' });
    },
    restore() {
      calls.push({ op: 'restore' });
    },
    clearRect(...args) {
      calls.push({ op: 'clearRect', args });
    },
    fillRect(...args) {
      calls.push({ op: 'fillRect', fillStyle: context.fillStyle, args });
    },
    createRadialGradient(...args) {
      const gradient = {
        stops: [],
        addColorStop(offset, color) {
          gradient.stops.push([offset, color]);
        },
      };
      calls.push({ op: 'createRadialGradient', args });
      return gradient;
    },
    beginPath() {
      calls.push({ op: 'beginPath' });
    },
    arc(...args) {
      calls.push({ op: 'arc', args, strokeStyle: context.strokeStyle });
    },
    stroke() {
      calls.push({ op: 'stroke', strokeStyle: context.strokeStyle });
    },
    fillText(text, ...args) {
      calls.push({ op: 'fillText', text: String(text), fillStyle: context.fillStyle, font: context.font, args });
    },
    measureText(text) {
      return { width: String(text).length * 8 };
    },
  };
  return context;
}

class FakeDocument extends FakeEventTarget {
  constructor(options = {}) {
    super();
    this.defaultView = options.win || null;
    this.title = '';
    this.readyState = 'complete';
    this.canvasConfig = { context: true, captureStream: null };
    this.exitPictureInPictureCount = 0;

    this.documentElement = new FakeElement('html', this);
    this.head = new FakeElement('head', this);
    this.body = new FakeElement('body', this);
    this.documentElement.parentNode = this;
    this.head.parentNode = this;
    this.body.parentNode = this;

    if (options.seedHead !== false) {
      const stale = new FakeElement('script', this);
      this.head.appendChild(stale);
      this._staleHeadChild = stale;
    }
    if (typeof options.exitPictureInPicture === 'function') {
      this.exitPictureInPicture = options.exitPictureInPicture;
    }
  }

  createElement(tag) {
    return new FakeElement(tag, this);
  }
}

class FakeWindow extends FakeEventTarget {
  constructor(doc) {
    super();
    this.document = doc;
    this.closed = false;
    this.focusCount = 0;
    this.intervals = [];
    doc.defaultView = this;
  }

  focus() {
    this.focusCount += 1;
  }

  close() {
    this.closed = true;
    this.dispatchEvent({ type: 'pagehide' });
  }

  setInterval(fn, ms) {
    const handle = { fn, ms, cleared: false };
    this.intervals.push(handle);
    return handle;
  }

  clearInterval(handle) {
    if (handle && typeof handle === 'object') handle.cleared = true;
  }

  getComputedStyle(element) {
    return element?.style || { getPropertyValue: () => '' };
  }
}

function createFakeStream() {
  const tracks = [{ stopped: 0, stop() { this.stopped += 1; } }];
  return {
    tracks,
    getTracks: () => tracks,
  };
}

/* ------------------------------------------------------------------ fixtures */

let cycleCounter = 0;

function makeTimer(configPatch = {}) {
  let now = 1_700_000_000_000;
  const timer = new TimerEngine({
    config: {
      focusSec: 60,
      shortSec: 30,
      longSec: 45,
      longBreakInterval: 3,
      autoStartFocus: false,
      autoStartBreak: false,
      ...configPatch,
    },
    now: () => now,
    autoTick: false,
    idFactory: () => `cycle-${(cycleCounter += 1)}`,
  });
  return {
    timer,
    advance(ms) {
      now += ms;
    },
    get now() {
      return now;
    },
  };
}

function createEnvironment(options = {}) {
  const doc = new FakeDocument(options);
  const win = new FakeWindow(doc);
  const requests = [];
  const pipWindows = [];

  if (options.supportsDocumentPiP !== false) {
    win.documentPictureInPicture = {
      requestWindow(requestOptions) {
        requests.push(requestOptions);
        if (options.rejectRequest) return Promise.reject(new Error(options.rejectRequest));
        if (options.throwRequest) throw new Error(options.throwRequest);
        const pipDoc = new FakeDocument(options);
        const pipWindow = new FakeWindow(pipDoc);
        pipWindows.push({ pipWindow, pipDoc });
        return Promise.resolve(pipWindow);
      },
    };
  }

  return { doc, win, requests, pipWindows };
}

function createController(options, env) {
  return new PipController({
    window: env.win,
    document: env.doc,
    ...options,
  });
}

function textsOf(context, op) {
  return context.calls.filter((call) => call.op === op).map((call) => call.text);
}

/** The fallback player's internals, straight off the controller. */
function fallbackParts(controller) {
  return {
    root: controller._fallbackRoot,
    refs: controller._fallbackRefs,
    context: controller._fallbackContext,
  };
}

/* ------------------------------------------------------------- pure exports */

describe('computeProgress', () => {
  it('returns the elapsed fraction of the block', () => {
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: 1000 }), 0);
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: 500 }), 0.5);
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: 0 }), 1);
    assert.equal(computeProgress({ durationMs: 3, remainingMs: 1 }), 2 / 3);
  });

  it('clamps out-of-range remaining values', () => {
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: -50 }), 1);
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: 5000 }), 0);
    assert.equal(computeProgress({ durationMs: 1000, remainingMs: 'abc' }), 1);
  });

  it('returns zero for missing state or a non-positive duration', () => {
    assert.equal(computeProgress(null), 0);
    assert.equal(computeProgress(undefined), 0);
    assert.equal(computeProgress(0), 0);
    assert.equal(computeProgress({}), 0);
    assert.equal(computeProgress({ durationMs: 0, remainingMs: 0 }), 0);
    assert.equal(computeProgress({ durationMs: -10, remainingMs: 5 }), 0);
    assert.equal(computeProgress({ durationMs: 'x', remainingMs: 5 }), 0);
  });
});

describe('supportsDocumentPictureInPicture', () => {
  it('is true only when requestWindow is callable', () => {
    assert.equal(supportsDocumentPictureInPicture({ documentPictureInPicture: { requestWindow() {} } }), true);
    assert.equal(supportsDocumentPictureInPicture({ documentPictureInPicture: {} }), false);
    assert.equal(supportsDocumentPictureInPicture({ documentPictureInPicture: { requestWindow: 'no' } }), false);
    assert.equal(supportsDocumentPictureInPicture({}), false);
    assert.equal(supportsDocumentPictureInPicture(null), false);
    assert.equal(supportsDocumentPictureInPicture(undefined), false);
  });

  it('never throws when the property access blows up', () => {
    const hostile = {
      get documentPictureInPicture() {
        throw new Error('not allowed');
      },
    };
    assert.equal(supportsDocumentPictureInPicture(hostile), false);
  });
});

describe('module surface', () => {
  it('exports the documented API', () => {
    assert.deepEqual(PIP_METHODS, ['auto', 'document', 'canvas']);
    assert.ok(Object.isFrozen(PIP_METHODS));
    assert.equal(typeof PipController, 'function');
    assert.equal(DefaultPipController, PipController);
    assert.ok(createPipController({ timer: makeTimer().timer }) instanceof PipController);
    assert.ok(createPipController({}) instanceof PipController);
    assert.equal(typeof computeProgress, 'function');
    assert.equal(typeof supportsDocumentPictureInPicture, 'function');
  });

  it('normalizes the requested method', () => {
    const env = createEnvironment();
    const controller = createController({ timer: makeTimer().timer }, env);
    assert.equal(controller.method, 'auto');
    assert.equal(controller.setMethod('canvas'), 'canvas');
    assert.equal(controller.setMethod('document'), 'document');
    assert.equal(controller.setMethod('nonsense'), 'document');
    assert.equal(createController({ timer: makeTimer().timer, method: 'bogus' }, env).method, 'auto');
    assert.equal(controller.setDoubleClickRestore('yes'), true);
    assert.equal(controller.setDoubleClickRestore(0), false);
    controller.destroy();
  });

  it('resolves false instead of throwing when there is no DOM at all', async () => {
    const controller = new PipController({ timer: makeTimer().timer });
    assert.equal(controller.isOpen, false);
    assert.equal(controller.activeMode, null);
    assert.equal(await controller.open(), false);
    assert.equal(await controller.toggle(), false);
    controller.destroy();
  });
});

/* ------------------------------------------------------------- document PiP */

describe('document picture-in-picture', () => {
  it('opens an interactive mini timer and reports the open state', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const openChanges = [];
    const gestures = [];
    const controller = createController(
      {
        timer,
        getTheme: () => ({
          background: '#010203',
          surface: '#040506',
          text: '#fdfdff',
          accent: '#aabbcc',
          focus: '#111111',
          short: '#222222',
          long: '#333333',
        }),
        getTaskName: () => '  Ship the fork  ',
        onOpenChange: (open, mode) => openChanges.push([open, mode]),
        onUserGesture: () => gestures.push('gesture'),
      },
      env,
    );

    assert.equal(await controller.open(), true);
    assert.equal(controller.isOpen, true);
    assert.equal(controller.activeMode, 'document');
    assert.deepEqual(env.requests, [{ width: 360, height: 430 }]);
    assert.deepEqual(openChanges, [[true, 'document']]);

    const { pipWindow, pipDoc } = env.pipWindows[0];
    assert.equal(pipDoc.title, '01:00 • Focus — Tomodoro');

    // Head is cleaned and re-seeded with the PiP stylesheet.
    assert.equal(pipDoc.head.children.includes(env.pipWindows[0].pipDoc._staleHeadChild), false);
    const metas = pipDoc.head.children.filter((child) => child.tagName === 'META');
    assert.equal(metas.length, 2);
    assert.equal(metas[0].getAttribute('charset'), 'utf-8');
    assert.equal(metas[1].getAttribute('name'), 'viewport');
    const style = pipDoc.head.children.find((child) => child.tagName === 'STYLE');
    assert.match(style.textContent, /\.pomo-pip/);

    // Theme variables reach the document element.
    const rootStyle = pipDoc.documentElement.style;
    assert.equal(rootStyle['--bgcolor'], '#010203');
    assert.equal(rootStyle['--color'], '#fdfdff');
    assert.equal(rootStyle['--coloraccent'], '#aabbcc');
    assert.equal(rootStyle['--focus'], '#111111');

    const root = pipDoc.body.querySelector('.pomo-pip');
    assert.ok(root);
    assert.equal(root.dataset.mode, 'focus');
    assert.equal(root.dataset.running, 'false');
    assert.equal(root.querySelector('[data-ref="mode"]').textContent, 'Focus');
    assert.equal(root.querySelector('[data-ref="round"]').textContent, 'Round 1 / 3');
    assert.equal(root.querySelector('[data-ref="time"]').textContent, '01:00');
    assert.equal(root.querySelector('[data-ref="paused"]').hidden, true, 'a ready timer is not labelled paused');
    assert.equal(root.querySelector('[data-ref="task"]').textContent, 'Ship the fork');
    const toggle = root.querySelector('[data-pip-action="toggle"]');
    assert.equal(toggle.getAttribute('aria-label'), 'Start timer');
    assert.match(toggle.innerHTML, /<svg/);

    controller.destroy();
    assert.equal(gestures.length, 0);
  });

  it('keeps the rendered view in sync with timer events', async () => {
    const env = createEnvironment();
    const { timer, advance } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();

    const root = env.pipWindows[0].pipDoc.body.querySelector('.pomo-pip');
    const time = root.querySelector('[data-ref="time"]');
    const paused = root.querySelector('[data-ref="paused"]');
    const progress = root.querySelector('[data-ref="progress"]');
    const toggle = root.querySelector('[data-pip-action="toggle"]');
    assert.equal(paused.hidden, true, 'a ready timer is not labelled paused');

    timer.start();
    assert.equal(root.dataset.running, 'true');
    assert.equal(paused.hidden, true);
    assert.equal(toggle.getAttribute('aria-label'), 'Pause timer');

    advance(30_000);
    timer.tick();
    assert.equal(time.textContent, '00:30');
    assert.equal(progress.style.strokeDashoffset, '50');

    timer.pause();
    assert.equal(root.dataset.running, 'false');
    assert.equal(paused.hidden, false);
    assert.equal(toggle.getAttribute('aria-label'), 'Start timer');

    timer.skip();
    assert.equal(root.dataset.mode, 'short');
    assert.equal(root.querySelector('[data-ref="mode"]').textContent, 'Short Break');
    assert.equal(progress.style.stroke, '#26baba');

    controller.destroy();
  });

  it('routes toggle, skip and reset clicks to the timer', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const gestures = [];
    const controller = createController({ timer, onUserGesture: () => gestures.push('tap') }, env);
    await controller.open();

    const root = env.pipWindows[0].pipDoc.body.querySelector('.pomo-pip');
    const click = (action) => {
      const button = root.querySelector(`[data-pip-action="${action}"]`);
      button.dispatchEvent({ type: 'click', target: button });
    };

    click('toggle');
    assert.equal(timer.getState().isRunning, true);
    click('toggle');
    assert.equal(timer.getState().isRunning, false);
    click('skip');
    assert.equal(timer.getState().mode, 'short');
    timer.switchMode('focus');
    click('reset');
    assert.equal(timer.getState().remainingMs, 60_000);
    assert.equal(gestures.length, 4);

    // Clicks outside a control are ignored.
    root.dispatchEvent({ type: 'click', target: root });
    assert.equal(gestures.length, 4);

    controller.destroy();
  });

  it('reads the live long-break interval from the timer config', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();

    const round = env.pipWindows[0].pipDoc.body.querySelector('[data-ref="round"]');
    assert.equal(round.textContent, 'Round 1 / 3');

    timer.updateConfig({ longBreakInterval: 7 });
    assert.equal(round.textContent, 'Round 1 / 7');

    controller.destroy();
  });

  it('closes cleanly and notifies once', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const openChanges = [];
    const controller = createController(
      { timer, onOpenChange: (open, mode) => openChanges.push([open, mode]) },
      env,
    );

    await controller.open();
    const { pipWindow } = env.pipWindows[0];
    controller.close();
    assert.equal(controller.isOpen, false);
    assert.equal(controller.activeMode, null);
    assert.equal(pipWindow.closed, true);
    assert.deepEqual(openChanges, [
      [true, 'document'],
      [false, null],
    ]);

    // A second close is a no-op, and toggle() re-opens a fresh window.
    controller.close();
    assert.equal(openChanges.length, 2);
    assert.equal(await controller.toggle(), true);
    assert.equal(env.pipWindows.length, 2);
    assert.equal(await controller.toggle(), false);
    assert.equal(controller.isOpen, false);

    controller.destroy();
  });

  it('reacts to the window being closed by the browser', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const openChanges = [];
    const controller = createController(
      { timer, onOpenChange: (open, mode) => openChanges.push([open, mode]) },
      env,
    );
    await controller.open();

    env.pipWindows[0].pipWindow.close();
    assert.equal(controller.isOpen, false);
    assert.deepEqual(openChanges, [
      [true, 'document'],
      [false, null],
    ]);

    controller.destroy();
  });

  it('closes on double click when restore is enabled', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController(
      { timer, doubleClickRestore: true, onOpenChange: () => {} },
      env,
    );
    await controller.open();

    const { pipWindow, pipDoc } = env.pipWindows[0];
    const root = pipDoc.body.querySelector('.pomo-pip');
    const button = root.querySelector('[data-pip-action="toggle"]');

    button.dispatchEvent({ type: 'dblclick', target: button });
    assert.equal(controller.isOpen, true, 'double click on a button must not close');
    assert.equal(pipWindow.closed, false);

    root.dispatchEvent({ type: 'dblclick', target: root });
    assert.equal(controller.isOpen, false);
    assert.equal(pipWindow.closed, true);
    assert.equal(env.win.focusCount, 1);

    controller.destroy();
  });

  it('ignores double clicks when restore is disabled', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();

    const root = env.pipWindows[0].pipDoc.body.querySelector('.pomo-pip');
    root.dispatchEvent({ type: 'dblclick', target: root });
    assert.equal(controller.isOpen, true);
    assert.equal(env.win.focusCount, 0);

    controller.destroy();
  });

  it('closes a window that arrives after destroy', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);

    const pending = controller.open();
    controller.destroy();
    assert.equal(await pending, false);
    assert.equal(controller.isOpen, false);
    assert.equal(env.pipWindows[0].pipWindow.closed, true);
  });
});

/* ---------------------------------------------------------- fallback routing */

describe('fallback routing', () => {
  it('uses the canvas fallback when document PiP is unavailable', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const errors = [];
    const openChanges = [];
    const controller = createController(
      {
        timer,
        onError: (error) => errors.push(error),
        onOpenChange: (open, mode) => openChanges.push([open, mode]),
      },
      env,
    );

    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    assert.deepEqual(errors, []);
    assert.deepEqual(openChanges, [[true, 'canvas']]);
    assert.equal(env.requests.length, 0);

    controller.destroy();
  });

  it('falls back to canvas when the request is denied and reports the error', async () => {
    const env = createEnvironment({ rejectRequest: 'Document PiP is not allowed' });
    const { timer } = makeTimer();
    const errors = [];
    const controller = createController({ timer, onError: (error) => errors.push(error) }, env);

    const opened = await controller.open();
    assert.equal(opened, true);
    assert.equal(controller.activeMode, 'canvas');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].message, 'Document PiP is not allowed');
    assert.equal(env.doc.body.children.some((child) => child.classList.contains('pip-fallback')), true);

    controller.destroy();
  });

  it('falls back to canvas when requestWindow throws synchronously', async () => {
    const env = createEnvironment({ throwRequest: 'policy' });
    const { timer } = makeTimer();
    const errors = [];
    const controller = createController({ timer, onError: (error) => errors.push(error) }, env);
    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    assert.equal(errors.length, 1);
    controller.destroy();
  });

  it('honours an explicit canvas method even when document PiP works', async () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController({ timer, method: 'canvas' }, env);
    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    assert.equal(env.requests.length, 0);
    controller.destroy();
  });

  it('drops the document method when the platform cannot support it', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const controller = createController({ timer, method: 'document' }, env);
    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    controller.destroy();
  });

  it('keeps an open player until it is closed, then switches method', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const controller = createController({ timer, method: 'canvas' }, env);
    await controller.open();
    assert.equal(controller.activeMode, 'canvas');

    // open() is a no-op while anything is already open.
    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    assert.equal(env.requests.length, 0);

    env.win.documentPictureInPicture = {
      requestWindow: () => {
        const pipDoc = new FakeDocument();
        const pipWindow = new FakeWindow(pipDoc);
        env.pipWindows.push({ pipWindow, pipDoc });
        return Promise.resolve(pipWindow);
      },
    };
    controller.setMethod('auto');
    controller.close();
    assert.equal(controller.isOpen, false);

    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'document');
    assert.equal(controller.isOpen, true);
    assert.equal(env.pipWindows.length, 1);

    controller.destroy();
  });
});

/* ---------------------------------------------------------- canvas fallback */

describe('canvas fallback', () => {
  function openFallback(options = {}, envOptions = {}) {
    const env = createEnvironment({ supportsDocumentPiP: false, ...envOptions });
    const harness = makeTimer(options.config);
    const openChanges = [];
    const controller = createController(
      {
        timer: harness.timer,
        getTheme: () => ({
          background: '#0b0b12',
          surface: '#1c1c26',
          text: '#f2f2ff',
          accent: '#9aa4ff',
          focus: '#ff6b6b',
          short: '#4fd1c5',
          long: '#63b3ed',
        }),
        getTaskName: () => options.taskName ?? 'Deep work',
        onOpenChange: (open, mode) => openChanges.push([open, mode]),
        onUserGesture: options.onUserGesture || null,
      },
      env,
    );
    return { env, harness, controller, openChanges };
  }

  it('mounts an in-page mini player and marks it open', async () => {
    const { env, controller } = openFallback();
    await controller.open();

    const { root } = fallbackParts(controller);
    assert.ok(root);
    assert.equal(root.tagName, 'SECTION');
    assert.equal(root.className, 'pip-fallback is-open');
    assert.equal(root.hidden, false);
    assert.equal(root.getAttribute('aria-hidden'), 'false');
    assert.equal(root.getAttribute('aria-label'), 'Tomodoro mini player');
    assert.equal(env.doc.body.children.includes(root), true);
    assert.equal(root.classList.contains('is-open'), true);

    controller.close();
    assert.equal(root.hidden, true);
    assert.equal(root.classList.contains('is-open'), false);
    assert.equal(root.getAttribute('aria-hidden'), 'true');
    assert.equal(root.parentNode, env.doc.body, 'the node stays mounted while closed');

    controller.destroy();
    assert.equal(env.doc.body.children.includes(root), false);
  });

  it('draws the current theme, time and task onto the canvas', async () => {
    const { controller, harness } = openFallback({ taskName: 'Write the report' });
    await controller.open();

    const { context } = fallbackParts(controller);
    assert.ok(context);
    const labels = textsOf(context, 'fillText');
    assert.ok(labels.includes('01:00'), labels.join(' | '));
    assert.ok(labels.includes('FOCUS'), labels.join(' | '));
    assert.ok(!labels.includes('FOCUS · PAUSED'), 'a ready timer is not labelled paused');
    assert.ok(labels.includes('Write the report'), labels.join(' | '));

    const backgroundFill = context.calls.find(
      (call) => call.op === 'fillRect' && call.fillStyle === '#0b0b12',
    );
    assert.ok(backgroundFill, 'theme background is painted first');
    assert.ok(context.calls.some((call) => call.op === 'stroke' && call.strokeStyle === '#ff6b6b'));
    assert.ok(context.calls.some((call) => call.op === 'createRadialGradient'));

    context.calls.length = 0;
    harness.timer.start();
    harness.advance(15_000);
    harness.timer.tick();
    const updated = textsOf(context, 'fillText');
    assert.ok(updated.includes('00:45'));
    assert.ok(updated.includes('FOCUS'));
    assert.ok(!updated.includes('FOCUS · PAUSED'));
    assert.ok(context.calls.some((call) => call.op === 'stroke' && call.strokeStyle === '#ff6b6b'));

    harness.timer.pause();
    const pausedLabels = textsOf(context, 'fillText');
    assert.ok(pausedLabels.includes('FOCUS · PAUSED'), pausedLabels.join(' | '));

    controller.destroy();
  });

  it('keeps the canvas visible when captureStream is unavailable', async () => {
    const { env, controller } = openFallback({}, { context: true });
    env.doc.canvasConfig.captureStream = null;
    await controller.open();

    const { refs } = fallbackParts(controller);
    assert.equal(refs.canvas.hidden, false);
    assert.equal(refs.video.hidden, true);
    assert.equal(refs.preview.dataset.mode, 'canvas');
    assert.equal(controller._fallbackUsedVideo, false);

    controller.destroy();
  });

  it('captures the canvas into a video element when available', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const stream = createFakeStream();
    env.doc.canvasConfig.captureStream = () => stream;
    const harness = makeTimer();
    const controller = createController({ timer: harness.timer }, env);

    await controller.open();
    const { refs } = fallbackParts(controller);
    assert.equal(controller._fallbackUsedVideo, true);
    assert.equal(refs.video.hidden, false);
    assert.equal(refs.canvas.hidden, true);
    assert.equal(refs.preview.dataset.mode, 'video');
    assert.equal(refs.video.srcObject, stream);
    assert.equal(refs.video.muted, true);
    assert.equal(refs.video.autoplay, true);
    assert.equal(refs.video.playsInline, true);
    assert.equal(refs.video.playCount, 1);

    controller.close();
    assert.equal(refs.video.pauseCount, 1);
    assert.equal(refs.video.srcObject, null);
    assert.equal(stream.tracks[0].stopped, 1);

    controller.destroy();
  });

  it('asks for native video PiP and retries once metadata arrives', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    env.doc.canvasConfig.captureStream = () => createFakeStream();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();

    const { refs } = fallbackParts(controller);
    const attempts = [];
    refs.video.requestPictureInPicture = () => {
      attempts.push('pip');
      return Promise.reject(new Error('nope'));
    };
    refs.video.dispatchEvent({ type: 'loadedmetadata' });
    assert.deepEqual(attempts, ['pip']);

    controller.close();
    refs.video.dispatchEvent({ type: 'loadedmetadata' });
    assert.deepEqual(attempts, ['pip'], 'no retry after the player closed');

    controller.destroy();
  });

  it('falls back to webkit presentation mode', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    env.doc.canvasConfig.captureStream = () => createFakeStream();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    const modes = [];
    await controller.open();
    const { refs } = fallbackParts(controller);
    refs.video.webkitSetPresentationMode = (mode) => modes.push(mode);
    refs.video.dispatchEvent({ type: 'loadedmetadata' });
    assert.deepEqual(modes, ['picture-in-picture']);
    controller.destroy();
  });

  it('survives a canvas without a 2d context', async () => {
    const { env, controller } = openFallback();
    env.doc.canvasConfig.context = false;
    assert.equal(await controller.open(), true);
    assert.equal(controller.activeMode, 'canvas');
    assert.equal(controller._fallbackContext, null);
    controller.destroy();
  });

  it('drives the timer from the fallback controls', async () => {
    const { env, controller, harness } = openFallback({ onUserGesture: null });
    const gestures = [];
    controller._onUserGesture = () => gestures.push('tap');
    await controller.open();

    const { root, refs } = fallbackParts(controller);
    const click = (action) => {
      const button = root.querySelector(`[data-pip-fallback="${action}"]`);
      button.dispatchEvent({ type: 'click', target: button });
    };

    click('toggle');
    assert.equal(harness.timer.getState().isRunning, true);
    click('toggle');
    assert.equal(harness.timer.getState().isRunning, false);
    click('skip');
    assert.equal(harness.timer.getState().mode, 'short');
    // The DOM controls are refreshed by the 120ms render loop, not by _render().
    env.win.intervals[0].fn();
    assert.equal(refs.mode.textContent, 'Short Break');
    assert.equal(root.dataset.mode, 'short');
    click('close');
    assert.equal(controller.isOpen, false);
    assert.ok(gestures.length >= 4);
  });

  it('reflects timer state and the task name in the controls', async () => {
    const { env, controller, harness } = openFallback({ taskName: 'Review PRs' });
    await controller.open();
    const { root, refs } = fallbackParts(controller);

    assert.equal(refs.mode.textContent, 'Focus');
    assert.equal(refs.round.textContent, 'Round 1 / 3');
    assert.equal(refs.task.textContent, 'Review PRs');
    assert.equal(root.dataset.mode, 'focus');
    assert.equal(refs.toggle.getAttribute('aria-label'), 'Start timer');
    assert.equal(refs.toggle.getAttribute('title'), 'Start timer');

    // Controls follow the timer on the render loop's cadence.
    harness.timer.updateConfig({ longBreakInterval: 9 });
    harness.timer.start();
    env.win.intervals[0].fn();
    assert.equal(refs.round.textContent, 'Round 1 / 9');
    assert.equal(refs.toggle.getAttribute('aria-label'), 'Pause timer');
    assert.equal(refs.toggle.getAttribute('title'), 'Pause timer');

    controller.destroy();
  });

  it('runs a render loop while open and stops it on close', async () => {
    const { env, controller, harness } = openFallback();
    await controller.open();
    assert.equal(env.win.intervals.length, 1);
    assert.equal(env.win.intervals[0].ms, 120);

    harness.timer.start();
    env.win.intervals[0].fn();
    const { context } = fallbackParts(controller);
    assert.ok(textsOf(context, 'fillText').includes('FOCUS'));

    controller.close();
    assert.equal(env.win.intervals[0].cleared, true);
    assert.equal(controller._fallbackLoop, null);
    controller.destroy();
  });

  it('closes on Escape but ignores every other key', async () => {
    const { controller } = openFallback();
    await controller.open();
    const doc = controller._doc;

    const key = (init) => doc.dispatchEvent({ type: 'keydown', target: doc.body, ...init });

    key({ key: 'a' });
    assert.equal(controller.isOpen, true);
    key({ key: ' ', code: 'Space' });
    assert.equal(controller.isOpen, true, 'Space stays with the main UI');
    key({ key: 'r', code: 'KeyR' });
    key({ key: '1', code: 'Digit1' });
    assert.equal(controller.isOpen, true);
    key({ key: 'Escape', repeat: true });
    assert.equal(controller.isOpen, true, 'auto-repeat must not close it');
    key({ key: 'Escape', ctrlKey: true });
    assert.equal(controller.isOpen, true, 'modified Escape belongs to the browser');
    key({ key: 'Escape', target: { tagName: 'INPUT' } });
    assert.equal(controller.isOpen, true, 'typing wins over Escape');
    key({ key: 'Escape', target: { tagName: 'DIV', isContentEditable: true } });
    assert.equal(controller.isOpen, true);

    key({ key: 'Escape' });
    assert.equal(controller.isOpen, false);

    controller.destroy();
  });

  it('re-renders on non-escape keys without closing', async () => {
    const { controller, harness } = openFallback();
    await controller.open();
    const doc = controller._doc;
    harness.timer.start();
    doc.dispatchEvent({ type: 'keydown', target: doc.body, key: 'x' });
    const { context } = fallbackParts(controller);
    assert.ok(textsOf(context, 'fillText').includes('FOCUS'));
    assert.equal(controller.isOpen, true);
    controller.destroy();
  });

  it('reads the long-break interval and falls back to four', async () => {
    const { env, controller, harness } = openFallback();
    await controller.open();
    const { refs } = fallbackParts(controller);
    assert.equal(refs.round.textContent, 'Round 1 / 3');

    harness.timer.updateConfig({ longBreakInterval: 12 });
    env.win.intervals[0].fn();
    assert.equal(refs.round.textContent, 'Round 1 / 12');
    controller.destroy();

    const stubTimer = {
      on() {},
      off() {},
      getState: () => ({ mode: 'focus', isRunning: false, remainingMs: 0, durationMs: 0, roundCount: 2 }),
    };
    const orphanEnv = createEnvironment({ supportsDocumentPiP: false });
    const orphan = createController({ timer: stubTimer }, orphanEnv);
    await orphan.open();
    assert.equal(orphan._fallbackRefs.round.textContent, 'Round 2 / 4');
    orphan.destroy();
  });

  it('calls exitPictureInPicture when the document supports it', async () => {
    let exits = 0;
    const env = createEnvironment({
      supportsDocumentPiP: false,
      exitPictureInPicture: () => {
        exits += 1;
        return Promise.resolve();
      },
    });
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();
    controller.close();
    assert.equal(exits, 1);
    controller.destroy();
  });

  it('tolerates a document without a body', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    env.doc.body = null;
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    assert.equal(await controller.open(), false);
    assert.equal(controller.isOpen, false);
    controller.destroy();
  });
});

/* ----------------------------------------------------------------- lifecycle */

describe('lifecycle', () => {
  it('detaches from the timer on destroy and stops rendering', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const harness = makeTimer();
    const controller = createController({ timer: harness.timer }, env);
    await controller.open();

    const { refs, root } = fallbackParts(controller);
    harness.timer.start();
    env.win.intervals[0].fn();
    assert.equal(refs.toggle.getAttribute('aria-label'), 'Pause timer');

    controller.destroy();
    assert.equal(controller.isOpen, false);
    assert.equal(controller._destroyed, true);
    assert.equal(env.doc.body.children.includes(root), false);
    assert.equal(env.win.intervals[0].cleared, true);

    harness.advance(30_000);
    harness.timer.tick();
    harness.timer.skip();
    assert.equal(refs.mode.textContent, 'Focus', 'destroyed controller no longer re-renders');
    assert.equal(refs.toggle.getAttribute('aria-label'), 'Pause timer', 'labels stay frozen after destroy');

    controller.destroy();
    assert.equal(controller.isOpen, false);
    assert.equal(await controller.open(), false);
    assert.equal(await controller.toggle(), false);
  });

  it('stops re-rendering the document window after destroy', async () => {
    const env = createEnvironment();
    const harness = makeTimer();
    const controller = createController({ timer: harness.timer }, env);
    await controller.open();

    const time = env.pipWindows[0].pipDoc.body.querySelector('[data-ref="time"]');
    controller.destroy();

    harness.timer.start();
    harness.advance(20_000);
    harness.timer.tick();
    assert.equal(time.textContent, '01:00');
  });

  it('survives a timer that emits events before and after dispose', () => {
    const env = createEnvironment();
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    controller.destroy();
    assert.doesNotThrow(() => {
      timer.start();
      timer.tick();
      timer.skip();
      timer.updateConfig({ focusSec: 30 });
      timer.dispose();
    });
  });

  it('notifies open changes for every transition', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const changes = [];
    const controller = createController(
      { timer, onOpenChange: (open, mode) => changes.push(`${open}:${mode}`) },
      env,
    );

    await controller.open();
    assert.equal(await controller.toggle(), false);
    assert.equal(await controller.toggle(), true);
    controller.close();
    assert.deepEqual(changes, ['true:canvas', 'false:null', 'true:canvas', 'false:null']);

    controller.destroy();
  });

  it('refresh is a no-op after destroy', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();
    controller.destroy();
    assert.doesNotThrow(() => controller.refresh());
  });

  it('ignores a throwing onOpenChange or onError callback', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false, rejectRequest: 'denied' });
    const { timer } = makeTimer();
    const controller = createController(
      {
        timer,
        onOpenChange: () => {
          throw new Error('listener exploded');
        },
        onError: () => {
          throw new Error('error handler exploded');
        },
      },
      env,
    );
    assert.equal(await controller.open(), true);
    assert.doesNotThrow(() => controller.close());
    assert.equal(controller.isOpen, false);
    controller.destroy();
  });

  it('closes the fallback when native video PiP exits and renders corrected branding', async () => {
    const env = createEnvironment({ supportsDocumentPiP: false });
    const { timer } = makeTimer();
    const controller = createController({ timer }, env);
    await controller.open();

    const { refs } = fallbackParts(controller);
    assert.equal(controller.isOpen, true);
    refs.video.dispatchEvent({ type: 'leavepictureinpicture' });
    assert.equal(controller.isOpen, false);
    controller.destroy();

    const docEnv = createEnvironment({ supportsDocumentPiP: true });
    const docController = createController({ timer }, docEnv);
    await docController.open();
    assert.match(docEnv.pipWindows[0].pipDoc.body.innerHTML, /TOMODORO · BRAINWAVE EDITION/);
    docController.destroy();
  });
});
