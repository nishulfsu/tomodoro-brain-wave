import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  THEMES,
  ACCENTS,
  MODE_COLORS,
  accentInkFor,
  resolveTheme,
  buildTitle,
  buildFaviconDataUri,
  isTypingTarget,
  shortcutAction,
  shouldIgnoreShortcut,
  formatDuration,
  localDateKey,
  computeFocusStats,
  computeStreaks,
  WakeLockManager,
  filterSessions,
  timerConfigFromSettings,
  audioSettingsFromSettings,
} from '../js/ui.js';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const THEME_IDS = ['dark', 'black', 'light', 'white'];
const ACCENT_IDS = Object.keys(ACCENTS);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* ------------------------------------------------------------- utilities */

function relativeLuminance(hex) {
  const clean = hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const value = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastBetween(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

function localNoon(year, monthIndex, day) {
  return new Date(year, monthIndex, day, 12, 0, 0, 0).getTime();
}

function session(overrides = {}) {
  return {
    id: 'session-1',
    cycleId: 'cycle-1',
    taskId: 'task-1',
    task: 'Write spec',
    mode: 'focus',
    durationSec: 1500,
    completedAt: new Date(localNoon(2026, 0, 15)).toISOString(),
    ...overrides,
  };
}

/* ------------------------------------------------------------ theme tables */

describe('theme tables', () => {
  it('exposes the four built-in themes with consistent metadata', () => {
    assert.deepEqual(Object.keys(THEMES), THEME_IDS);
    for (const [key, theme] of Object.entries(THEMES)) {
      assert.equal(theme.id, key);
      assert.equal(typeof theme.label, 'string');
      assert.ok(theme.label.length > 0);
      assert.ok(['dark', 'light'].includes(theme.colorScheme));
      assert.ok(ACCENT_IDS.includes(theme.defaultAccent), `${key} default accent`);
    }
  });

  it('gives every accent a palette entry for every theme', () => {
    assert.deepEqual(ACCENT_IDS, ['red', 'violet', 'blue', 'lavender', 'green', 'teal', 'grey']);
    for (const [accentId, palette] of Object.entries(ACCENTS)) {
      for (const themeId of THEME_IDS) {
        const colors = palette[themeId];
        assert.ok(colors, `${accentId}/${themeId}`);
        for (const field of ['bg', 'bg2', 'color', 'accent']) {
          assert.match(colors[field], HEX_COLOR, `${accentId}/${themeId}.${field}`);
        }
      }
    }
  });

  it('keeps dark themes dark and light themes light', () => {
    for (const [themeId, theme] of Object.entries(THEMES)) {
      for (const palette of Object.values(ACCENTS)) {
        const colors = palette[themeId];
        const backgroundIsLight = relativeLuminance(colors.bg) > 0.45;
        assert.equal(backgroundIsLight, theme.colorScheme === 'light', `${themeId}/${palette}`);
      }
    }
  });

  it('maps the three timer modes to distinct colors', () => {
    assert.deepEqual(Object.keys(MODE_COLORS), ['focus', 'short', 'long']);
    const values = Object.values(MODE_COLORS);
    for (const value of values) assert.match(value, HEX_COLOR);
    assert.equal(new Set(values).size, 3);
  });

  it('freezes the tables so the UI cannot mutate them', () => {
    assert.throws(() => {
      THEMES.dark = { id: 'x' };
    }, TypeError);
    assert.throws(() => {
      ACCENTS.red.dark.bg = '#000000';
    }, TypeError);
    assert.throws(() => {
      MODE_COLORS.focus = '#000000';
    }, TypeError);
  });
});

describe('accentInkFor', () => {
  it('picks dark ink on a light accent and light ink on a dark accent', () => {
    assert.equal(accentInkFor('#b2b2ff'), '#14141c');
    assert.equal(accentInkFor('#ffeeee'), '#14141c');
    assert.equal(accentInkFor('#101018'), '#ffffff');
    assert.equal(accentInkFor('#000000'), '#ffffff');
  });

  it('always returns the higher-contrast ink for the accent', () => {
    const accents = [];
    for (const palette of Object.values(ACCENTS)) {
      for (const colors of Object.values(palette)) accents.push(colors.accent);
    }
    accents.push('#ffffff', '#000000', '#808080', '#7f7f7f');

    for (const accent of accents) {
      const ink = accentInkFor(accent);
      assert.ok(['#14141c', '#ffffff'].includes(ink), accent);
      const chosen = contrastBetween(accent, ink);
      const other = ink === '#14141c' ? '#ffffff' : '#14141c';
      assert.ok(
        chosen >= contrastBetween(accent, other) - 1e-9,
        `${accent}: ${ink} should beat ${other}`,
      );
    }
  });

  it('falls back to the default accent palette color for invalid input', () => {
    const fallback = accentInkFor('#b2b2ff');
    assert.equal(accentInkFor('nope'), fallback);
    assert.equal(accentInkFor(''), fallback);
    assert.equal(accentInkFor(null), fallback);
    assert.equal(accentInkFor(undefined), fallback);
    assert.equal(accentInkFor(42), fallback);
    assert.equal(accentInkFor({ accent: '#b2b2ff' }), fallback);
  });
});

describe('resolveTheme', () => {
  it('resolves every built-in theme and accent combination', () => {
    for (const themeId of THEME_IDS) {
      for (const accentId of ACCENT_IDS) {
        const theme = resolveTheme({ theme: themeId, accent: accentId });
        const expected = ACCENTS[accentId][themeId];
        assert.equal(theme.themeKey, themeId);
        assert.equal(theme.accentKey, accentId);
        assert.equal(theme.colorScheme, THEMES[themeId].colorScheme);
        assert.equal(theme.background, expected.bg);
        assert.equal(theme.surface, expected.bg2);
        assert.equal(theme.text, expected.color);
        assert.equal(theme.accent, expected.accent);
        assert.equal(theme.focus, MODE_COLORS.focus);
        assert.equal(theme.short, MODE_COLORS.short);
        assert.equal(theme.long, MODE_COLORS.long);
        assert.equal(theme.accentInk, accentInkFor(expected.accent));
        const { r, g, b } = rgbOf(expected.accent);
        assert.equal(theme.accentSoft, `rgba(${r}, ${g}, ${b}, 0.16)`);
        assert.equal(theme.accentLine, `rgba(${r}, ${g}, ${b}, 0.42)`);
      }
    }
  });

  it('falls back to the theme default accent when the accent is unknown', () => {
    for (const themeId of THEME_IDS) {
      const theme = resolveTheme({ theme: themeId, accent: 'magenta' });
      const expectedAccent = THEMES[themeId].defaultAccent;
      assert.equal(theme.accentKey, expectedAccent);
      assert.equal(theme.accent, ACCENTS[expectedAccent][themeId].accent);
    }
    assert.equal(resolveTheme({ theme: 'light', accent: 7 }).accentKey, 'red');
    assert.equal(resolveTheme({ theme: 'dark', accent: null }).accentKey, 'lavender');
  });

  it('falls back to the dark theme for an unknown or invalid theme', () => {
    for (const theme of ['neon', '', 'CUSTOM', 'Dark', 42, 0, null, undefined, true, false, {}]) {
      const resolved = resolveTheme({ theme, accent: 'red' });
      assert.equal(resolved.themeKey, 'dark');
      assert.equal(resolved.accentKey, 'red');
      assert.equal(resolved.colorScheme, 'dark');
    }
    assert.equal(resolveTheme({}).themeKey, 'dark');
    assert.equal(resolveTheme().themeKey, 'dark');
    assert.equal(resolveTheme(null).themeKey, 'dark');
    assert.equal(resolveTheme('dark').themeKey, 'dark');
    assert.equal(resolveTheme([]).themeKey, 'dark');
  });

  it('validates custom theme colors and keeps defaults for bad hex values', () => {
    const theme = resolveTheme({
      theme: 'custom',
      customTheme: {
        background: '#101820',
        surface: 'rgb(1, 2, 3)',
        text: '#eeeeff',
        accent: '#ffcc00',
      },
    });
    assert.equal(theme.themeKey, 'custom');
    assert.equal(theme.accentKey, 'custom');
    assert.equal(theme.background, '#101820');
    assert.equal(theme.surface, '#333340');
    assert.equal(theme.text, '#eeeeff');
    assert.equal(theme.accent, '#ffcc00');
    assert.equal(theme.colorScheme, 'dark');

    const bare = resolveTheme({ theme: 'custom' });
    assert.equal(bare.background, '#222230');
    assert.equal(bare.surface, '#333340');
    assert.equal(bare.text, '#eeeeff');
    assert.equal(bare.accent, '#b2b2ff');

    const notAnObject = resolveTheme({ theme: 'custom', customTheme: 'nope' });
    assert.equal(notAnObject.background, '#222230');

    const padded = resolveTheme({ theme: 'custom', customTheme: { background: ' #0a0a12 ' } });
    assert.equal(padded.background, '#0a0a12');
  });

  it('switches the custom color scheme at the luminance boundary', () => {
    assert.equal(resolveTheme({ theme: 'custom', customTheme: { background: '#b3b3b3' } }).colorScheme, 'light');
    assert.equal(resolveTheme({ theme: 'custom', customTheme: { background: '#b2b2b2' } }).colorScheme, 'dark');
    assert.equal(resolveTheme({ theme: 'custom', customTheme: { background: '#ffffff' } }).colorScheme, 'light');
    assert.equal(resolveTheme({ theme: 'custom', customTheme: { background: '#000000' } }).colorScheme, 'dark');
  });

  it('derives accent ink and rgba helpers for custom themes', () => {
    const theme = resolveTheme({ theme: 'custom', customTheme: { accent: '#000000' } });
    assert.equal(theme.accentInk, '#ffffff');
    assert.equal(theme.accentSoft, 'rgba(0, 0, 0, 0.16)');
    assert.equal(theme.accentLine, 'rgba(0, 0, 0, 0.42)');
  });
});

function rgbOf(hex) {
  const clean = hex.slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

/* ------------------------------------------------------------ document UI */

describe('buildTitle', () => {
  it('shows time and mode while running', () => {
    assert.equal(
      buildTitle({ mode: 'focus', remainingMs: 1_500_000, durationMs: 1_500_000, isRunning: true }),
      '25:00 • Focus',
    );
    assert.equal(
      buildTitle({ mode: 'short', remainingMs: 300_000, durationMs: 300_000, isRunning: true }),
      '05:00 • Short Break',
    );
    assert.equal(
      buildTitle({ mode: 'long', remainingMs: 900_000, durationMs: 900_000, isRunning: true }),
      '15:00 • Long Break',
    );
  });

  it('marks a paused mid-block timer', () => {
    assert.equal(
      buildTitle({ mode: 'focus', remainingMs: 600_000, durationMs: 1_500_000, isRunning: false }),
      '10:00 • Focus (Paused)',
    );
  });

  it('does not mark a paused timer that is already full', () => {
    assert.equal(
      buildTitle({ mode: 'focus', remainingMs: 1_500_000, durationMs: 1_500_000, isRunning: false }),
      '25:00 • Focus',
    );
    assert.equal(
      buildTitle({ mode: 'focus', remainingMs: 600_000, durationMs: 0, isRunning: false }),
      '10:00 • Focus',
    );
  });

  it('appends the active task with an em dash', () => {
    assert.equal(
      buildTitle(
        { mode: 'focus', remainingMs: 60_000, durationMs: 1_500_000, isRunning: true },
        '  Write spec  ',
      ),
      '01:00 • Focus — Write spec',
    );
    assert.equal(buildTitle({ mode: 'focus', remainingMs: 60_000 }, ''), '01:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: 60_000 }, '   '), '01:00 • Focus');
  });

  it('truncates long task names to 48 characters', () => {
    const title = buildTitle({ mode: 'focus', remainingMs: 60_000 }, 'x'.repeat(80));
    assert.equal(title, `01:00 • Focus — ${'x'.repeat(48)}`);
  });

  it('falls back to the focus label for an unknown mode', () => {
    assert.equal(buildTitle({ mode: 'break', remainingMs: 60_000 }), '01:00 • Focus');
    assert.equal(buildTitle({ remainingMs: 60_000 }), '01:00 • Focus');
    assert.equal(buildTitle({ mode: 'toString', remainingMs: 60_000 }), '01:00 • Focus');
  });

  it('clamps invalid remaining time to zero', () => {
    assert.equal(buildTitle({ mode: 'focus', remainingMs: 'nope' }), '00:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: undefined }), '00:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: -5000 }), '00:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: Number.NaN }), '00:00 • Focus');
  });

  it('tolerates missing state and non-string task names', () => {
    assert.equal(buildTitle(), '00:00 • Focus');
    assert.equal(buildTitle(null), '00:00 • Focus');
    assert.equal(buildTitle('nope'), '00:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: 60_000 }, 42), '01:00 • Focus');
    assert.equal(buildTitle({ mode: 'focus', remainingMs: 60_000 }, null), '01:00 • Focus');
  });
});

function decodeFavicon(uri) {
  assert.ok(uri.startsWith('data:image/svg+xml,'), 'data URI prefix');
  return decodeURIComponent(uri.slice('data:image/svg+xml,'.length));
}

describe('buildFaviconDataUri', () => {
  it('returns an encoded SVG data URI', () => {
    const svg = decodeFavicon(buildFaviconDataUri());
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /<\/svg>$/);
    assert.match(svg, /width="64" height="64"/);
  });

  it('escapes XML special characters in the label', () => {
    const svg = decodeFavicon(buildFaviconDataUri({ text: `<&>"'` }));
    assert.match(svg, /&lt;&amp;&gt;&quot;&apos;<\/text>/);
    assert.ok(!svg.includes('&>"\''), 'raw markup must not survive');
  });

  it('falls back to safe colors for invalid input', () => {
    const svg = decodeFavicon(buildFaviconDataUri({ background: 'red', accent: 'nope' }));
    assert.match(svg, /fill="#222230"/);
    assert.match(svg, /#b2b2ff/);

    const modeSvg = decodeFavicon(buildFaviconDataUri({ mode: 'weird', modeColor: 'oops' }));
    assert.match(modeSvg, new RegExp(MODE_COLORS.focus, 'i'));

    const shortMode = decodeFavicon(buildFaviconDataUri({ mode: 'short' }));
    assert.match(shortMode, new RegExp(MODE_COLORS.short, 'i'));
  });

  it('clamps progress into the 0..1 ring range', () => {
    const offsetOf = (progress) => {
      const svg = decodeFavicon(buildFaviconDataUri({ progress }));
      return Number(/stroke-dashoffset="([\d.]+)"/.exec(svg)[1]);
    };
    assert.equal(offsetOf(-3), 100);
    assert.equal(offsetOf(0), 100);
    assert.equal(offsetOf(0.5), 50);
    assert.equal(offsetOf(1), 0);
    assert.equal(offsetOf(9), 0);
    assert.equal(offsetOf('nope'), 100);
    assert.equal(offsetOf(0.25), 75);
  });

  it('draws a pause glyph, play glyph, label or dot depending on state', () => {
    const paused = decodeFavicon(buildFaviconDataUri({ paused: true, running: true }));
    assert.equal((paused.match(/<rect /g) || []).length, 3);

    const running = decodeFavicon(buildFaviconDataUri({ running: true }));
    assert.match(running, /<polygon points="26,22 44,32 26,42"/);

    const labelled = decodeFavicon(buildFaviconDataUri({ text: 'Focus' }));
    assert.match(labelled, /<text [^>]*>Focus<\/text>/);

    const idle = decodeFavicon(buildFaviconDataUri());
    assert.match(idle, /<circle cx="32" cy="32" r="4"/);
  });

  it('truncates the label to six characters', () => {
    const svg = decodeFavicon(buildFaviconDataUri({ text: 'Breaktime' }));
    assert.match(svg, />Breakt<\/text>/);
    assert.equal(decodeFavicon(buildFaviconDataUri({ text: '   ' })).includes('<text'), false);
    assert.equal(decodeFavicon(buildFaviconDataUri({ text: 42 })).includes('<text'), false);
  });

  it('applies the resolved theme colors', () => {
    const theme = resolveTheme({ theme: 'light', accent: 'red' });
    const svg = decodeFavicon(
      buildFaviconDataUri({
        background: theme.background,
        accent: theme.accent,
        modeColor: theme.focus,
      }),
    );
    assert.match(svg, new RegExp(theme.background, 'i'));
    assert.match(svg, new RegExp(theme.accent, 'i'));
  });
});

describe('isTypingTarget', () => {
  const element = (tagName, extra = {}) => ({ tagName, ...extra });

  it('detects form fields', () => {
    assert.equal(isTypingTarget(element('INPUT')), true);
    assert.equal(isTypingTarget(element('input')), true);
    assert.equal(isTypingTarget(element('TEXTAREA')), true);
    assert.equal(isTypingTarget(element('SELECT')), true);
    assert.equal(isTypingTarget(element('DIV')), false);
    assert.equal(isTypingTarget(element('BUTTON')), false);
  });

  it('detects contenteditable targets and their descendants', () => {
    assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: false }), false);

    const editable = { getAttribute: () => 'true' };
    assert.equal(isTypingTarget({ tagName: 'DIV', closest: () => editable }), true);

    const disabled = { getAttribute: () => 'false' };
    assert.equal(isTypingTarget({ tagName: 'DIV', closest: () => disabled }), false);
    assert.equal(isTypingTarget({ tagName: 'DIV', closest: () => null }), false);
  });

  it('tolerates missing or partial targets', () => {
    assert.equal(isTypingTarget(null), false);
    assert.equal(isTypingTarget(undefined), false);
    assert.equal(isTypingTarget({}), false);
    assert.equal(isTypingTarget({ tagName: 42 }), false);
  });
});

describe('shortcutAction', () => {
  const event = (overrides = {}) => ({
    code: '',
    key: '',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  });

  it('maps keyboard codes to actions', () => {
    assert.equal(shortcutAction(event({ code: 'Space' })), 'toggle');
    assert.equal(shortcutAction(event({ code: 'KeyR' })), 'reset');
    assert.equal(shortcutAction(event({ code: 'KeyM' })), 'mute');
    assert.equal(shortcutAction(event({ code: 'Digit1' })), 'focus');
    assert.equal(shortcutAction(event({ code: 'Digit2' })), 'short');
    assert.equal(shortcutAction(event({ code: 'Digit3' })), 'long');
    assert.equal(shortcutAction(event({ code: 'Numpad1' })), 'focus');
    assert.equal(shortcutAction(event({ code: 'Numpad2' })), 'short');
    assert.equal(shortcutAction(event({ code: 'Numpad3' })), 'long');
  });

  it('falls back to key values when code is missing', () => {
    assert.equal(shortcutAction(event({ key: ' ' })), 'toggle');
    assert.equal(shortcutAction(event({ key: 'Spacebar' })), 'toggle');
    assert.equal(shortcutAction(event({ key: 'r' })), 'reset');
    assert.equal(shortcutAction(event({ key: 'R' })), 'reset');
    assert.equal(shortcutAction(event({ key: 'm' })), 'mute');
    assert.equal(shortcutAction(event({ key: 'M' })), 'mute');
    assert.equal(shortcutAction(event({ key: '1' })), 'focus');
    assert.equal(shortcutAction(event({ key: '2' })), 'short');
    assert.equal(shortcutAction(event({ key: '3' })), 'long');
  });

  it('prefers code over a conflicting key', () => {
    assert.equal(shortcutAction(event({ code: 'KeyM', key: '1' })), 'mute');
  });

  it('ignores modified, repeated, and composing events', () => {
    assert.equal(shortcutAction(event({ code: 'Space', repeat: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', ctrlKey: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', metaKey: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', altKey: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', shiftKey: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', isComposing: true })), null);
    assert.equal(shortcutAction(event({ code: 'Space', keyCode: 229 })), null);
    assert.equal(shortcutAction(event({ key: 'r', ctrlKey: true })), null);
  });

  it('returns null for unrelated keys and bad events', () => {
    assert.equal(shortcutAction(event({ code: 'KeyA', key: 'a' })), null);
    assert.equal(shortcutAction(event({ code: 'Digit4', key: '4' })), null);
    assert.equal(shortcutAction(event()), null);
    assert.equal(shortcutAction(null), null);
    assert.equal(shortcutAction(undefined), null);
    assert.equal(shortcutAction({}), null);
  });
});

describe('shouldIgnoreShortcut', () => {
  const event = (overrides = {}) => ({
    code: 'Space',
    key: ' ',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  });

  /** Element-ish target whose closest() answers the two selectors ui.js asks about. */
  function targetWith({ editable = null, control = null, asked = null } = {}) {
    return {
      tagName: 'DIV',
      closest: (selector) => {
        if (asked) asked.push(selector);
        if (selector === '[contenteditable]') return editable;
        if (selector === 'button, a, summary, [role="button"]') return control;
        return null;
      },
    };
  }

  it('yields to typing targets', () => {
    assert.equal(shouldIgnoreShortcut(event(), { tagName: 'INPUT' }), true);
    assert.equal(shouldIgnoreShortcut(event({ code: 'KeyR' }), { tagName: 'TEXTAREA' }), true);
  });

  it('lets native controls own the Space key', () => {
    const asked = [];
    const target = targetWith({ control: { tagName: 'BUTTON' }, asked });
    assert.equal(shouldIgnoreShortcut(event(), target), true);
    assert.deepEqual(asked, ['[contenteditable]', 'button, a, summary, [role="button"]']);

    for (const tag of ['BUTTON', 'A', 'SUMMARY']) {
      assert.equal(shouldIgnoreShortcut(event(), targetWith({ control: { tagName: tag } })), true, tag);
    }
  });

  it('still handles Space on neutral targets', () => {
    assert.equal(shouldIgnoreShortcut(event(), targetWith()), false);
    assert.equal(shouldIgnoreShortcut(event(), { tagName: 'BODY' }), false);
    assert.equal(shouldIgnoreShortcut(event()), false);
    assert.equal(shouldIgnoreShortcut(event(), null), false);
  });

  it('only defers Space to native controls, not other shortcuts', () => {
    const button = targetWith({ control: { tagName: 'BUTTON' } });
    assert.equal(shouldIgnoreShortcut(event({ code: 'KeyR', key: 'r' }), button), false);
    assert.equal(shouldIgnoreShortcut(event({ code: 'Digit1', key: '1' }), button), false);
    assert.equal(shouldIgnoreShortcut(event({ code: 'KeyM', key: 'm' }), button), false);
  });

  it('yields when an ancestor is contenteditable', () => {
    assert.equal(
      shouldIgnoreShortcut(event({ code: 'KeyR' }), targetWith({ editable: { getAttribute: () => 'true' } })),
      true,
    );
    assert.equal(
      shouldIgnoreShortcut(event(), targetWith({ editable: { getAttribute: () => 'plaintext-only' } })),
      true,
    );
    assert.equal(
      shouldIgnoreShortcut(event(), targetWith({ editable: { getAttribute: () => 'false' } })),
      false,
    );
  });
});

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    assert.equal(formatDuration(0), '0m');
    assert.equal(formatDuration(1), '1s');
    assert.equal(formatDuration(45), '45s');
    assert.equal(formatDuration(59), '59s');
    assert.equal(formatDuration(60), '1m');
    assert.equal(formatDuration(90), '2m');
    assert.equal(formatDuration(59 * 60), '59m');
    assert.equal(formatDuration(60 * 60), '1h');
    assert.equal(formatDuration(90 * 60), '1h 30m');
    assert.equal(formatDuration(24 * 60 * 60), '24h');
  });

  it('rounds and clamps invalid input', () => {
    assert.equal(formatDuration(59.6), '1m');
    assert.equal(formatDuration('90'), '2m');
    assert.equal(formatDuration(-10), '0m');
    assert.equal(formatDuration(-0.4), '0m');
    assert.equal(formatDuration('nope'), '0m');
    assert.equal(formatDuration(null), '0m');
    assert.equal(formatDuration(undefined), '0m');
    assert.equal(formatDuration(Number.NaN), '0m');
    assert.equal(formatDuration(Number.POSITIVE_INFINITY), '0m');
  });
});

describe('localDateKey', () => {
  it('formats a local calendar date', () => {
    assert.equal(localDateKey(new Date(2026, 0, 5, 23, 59, 59)), '2026-01-05');
    assert.equal(localDateKey(new Date(2026, 11, 31, 0, 0, 0)), '2026-12-31');
    assert.equal(localDateKey(new Date(2026, 8, 9)), '2026-09-09');
  });

  it('accepts timestamps, dates and parseable strings', () => {
    const local = new Date(2026, 4, 6, 13, 14, 15);
    assert.equal(localDateKey(local.getTime()), '2026-05-06');
    assert.equal(localDateKey(new Date(local)), '2026-05-06');
    assert.equal(localDateKey('2026-05-06T13:14:15'), '2026-05-06');
  });

  it('does not mutate the input date', () => {
    const local = new Date(2026, 0, 5, 23, 30);
    const before = local.getTime();
    localDateKey(local);
    assert.equal(local.getTime(), before);
  });

  it('defaults to the current date', () => {
    assert.equal(localDateKey(), localDateKey(new Date()));
  });

  it('returns an empty string for null and invalid values', () => {
    assert.equal(localDateKey(null), '');
    assert.equal(localDateKey('not a date'), '');
    assert.equal(localDateKey(Number.NaN), '');
    assert.equal(localDateKey({}), '');
    assert.equal(localDateKey([]), '');
  });
});

/* ------------------------------------------------------------------ stats */

describe('computeFocusStats', () => {
  it('aggregates focus time only, while still counting breaks by mode', () => {
    const stats = computeFocusStats(
      [
        session({ durationSec: 1500 }),
        session({ id: 's2', mode: 'short', durationSec: 300 }),
        session({ id: 's3', mode: 'long', durationSec: 900 }),
      ],
      localNoon(2026, 0, 15),
    );

    assert.equal(stats.totalSec, 1500);
    assert.equal(stats.totalMinutes, 25);
    assert.equal(stats.sessionCount, 1);
    assert.equal(stats.todaySec, 1500);
    assert.equal(stats.todayMinutes, 25);
    assert.equal(stats.avgSec, 1500);
    assert.equal(stats.avgMinutes, 25);

    assert.deepEqual(stats.byMode.focus, { sessions: 1, seconds: 1500, minutes: 25 });
    assert.deepEqual(stats.byMode.short, { sessions: 1, seconds: 300, minutes: 5 });
    assert.deepEqual(stats.byMode.long, { sessions: 1, seconds: 900, minutes: 15 });
  });

  it('rounds minute values to one decimal', () => {
    const stats = computeFocusStats(
      [session({ durationSec: 100 }), session({ id: 's2', durationSec: 100 })],
      localNoon(2026, 0, 15),
    );
    assert.equal(stats.totalSec, 200);
    assert.equal(stats.totalMinutes, 3.3);
    assert.equal(stats.byTask[0].minutes, 3.3);
    assert.equal(stats.avgMinutes, 1.7);
  });

  it('splits today, yesterday and out-of-window days', () => {
    const now = localNoon(2026, 0, 15);
    const stats = computeFocusStats(
      [
        session({ id: 'today', completedAt: new Date(localNoon(2026, 0, 15, 0, 30)).toISOString() }),
        session({ id: 'late', completedAt: new Date(localNoon(2026, 0, 15, 23, 59)).toISOString() }),
        session({ id: 'yesterday', completedAt: new Date(localNoon(2026, 0, 14)).toISOString() }),
        session({ id: 'old', completedAt: new Date(localNoon(2026, 0, 1)).toISOString() }),
      ],
      now,
    );

    assert.equal(stats.todaySec, 3000);
    assert.equal(stats.totalSec, 6000);
    assert.equal(stats.sessionCount, 4);

    const yesterday = stats.daily.find((day) => day.key === '2026-01-14');
    assert.equal(yesterday.seconds, 1500);
    assert.equal(stats.daily.some((day) => day.key === '2026-01-01'), false);
  });

  it('builds a seven day series ending today with weekday labels', () => {
    const now = localNoon(2026, 0, 15);
    const stats = computeFocusStats(
      [session({ durationSec: 600 }), session({ id: 'today-2', durationSec: 300 })],
      now,
    );

    assert.equal(stats.daily.length, 7);
    assert.deepEqual(
      stats.daily.map((day) => day.key),
      ['2026-01-09', '2026-01-10', '2026-01-11', '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15'],
    );
    assert.equal(stats.daily[6].key, localDateKey(new Date(now)));
    for (const day of stats.daily) {
      const weekday = WEEKDAYS[new Date(`${day.key}T12:00:00`).getDay()];
      assert.equal(day.label, weekday);
    }
    assert.equal(stats.daily[6].seconds, 900);
    assert.equal(stats.daily[6].minutes, 15);
    assert.equal(stats.daily[0].seconds, 0);
  });

  it('groups legacy sessions by name and modern sessions by task id', () => {
    const stats = computeFocusStats(
      [
        session({ id: 'a', taskId: null, task: 'Reading', durationSec: 600 }),
        session({ id: 'b', taskId: null, task: ' Reading ', durationSec: 300 }),
        session({ id: 'c', taskId: 'task-9', task: 'Reading', durationSec: 900 }),
        session({ id: 'd', taskId: 'task-9', task: 'Renamed task', durationSec: 300 }),
        session({ id: 'e', taskId: '', task: '  ', durationSec: 120 }),
      ],
      localNoon(2026, 0, 15),
    );

    const byName = stats.byTask.filter((row) => row.key.startsWith('name:'));
    const byId = stats.byTask.filter((row) => row.key.startsWith('id:'));

    assert.equal(byName.length, 2);
    assert.equal(byId.length, 1);

    const readingByName = byName.find((row) => row.key === 'name:Reading');
    assert.equal(readingByName.seconds, 900);
    assert.equal(readingByName.sessions, 2);
    assert.equal(readingByName.taskId, null);

    const unassigned = byName.find((row) => row.task === 'Unassigned');
    assert.equal(unassigned.key, 'name:Unassigned');
    assert.equal(unassigned.seconds, 120);
    assert.equal(unassigned.taskId, null);

    assert.equal(byId[0].taskId, 'task-9');
    assert.equal(byId[0].seconds, 1200);
    assert.equal(byId[0].sessions, 2);
    assert.equal(byId[0].task, 'Reading');
    assert.equal(byId[0].minutes, 20);
  });

  it('keeps differently cased task names as separate legacy rows', () => {
    const stats = computeFocusStats(
      [
        session({ id: 'a', taskId: null, task: 'Reading', durationSec: 60 }),
        session({ id: 'b', taskId: null, task: 'reading', durationSec: 120 }),
      ],
      localNoon(2026, 0, 15),
    );
    assert.deepEqual(
      stats.byTask.map((row) => [row.task, row.seconds]),
      [
        ['reading', 120],
        ['Reading', 60],
      ],
    );
  });

  it('sorts task rows by focus seconds then by label', () => {
    const stats = computeFocusStats(
      [
        session({ id: 'a', taskId: 't1', task: 'zebra', durationSec: 600 }),
        session({ id: 'b', taskId: 't2', task: 'Apple', durationSec: 600 }),
        session({ id: 'c', taskId: 't3', task: 'banana', durationSec: 1800 }),
      ],
      localNoon(2026, 0, 15),
    );
    assert.deepEqual(
      stats.byTask.map((row) => row.task),
      ['banana', 'Apple', 'zebra'],
    );
  });

  it('excludes malformed session entries', () => {
    const stats = computeFocusStats(
      [
        session({ id: 'ok' }),
        null,
        undefined,
        'nope',
        [],
        42,
        session({ id: 'neg', durationSec: -5 }),
        session({ id: 'nan', durationSec: 'abc' }),
        session({ id: 'empty', durationSec: '' }),
        session({ id: 'nullish', durationSec: null }),
        session({ id: 'bool', durationSec: true }),
        session({ id: 'noTime', completedAt: null }),
        session({ id: 'badTime', completedAt: 'whenever' }),
      ],
      localNoon(2026, 0, 15),
    );

    assert.equal(stats.sessionCount, 1);
    assert.equal(stats.totalSec, 1500);
    assert.equal(stats.sessions.length, 1);
  });

  it('normalizes returned sessions without touching the input', () => {
    const input = [
      session({ task: '  Padded  ', taskId: '  ', mode: 'weird', durationSec: '1500' }),
    ];
    const stats = computeFocusStats(input, localNoon(2026, 0, 15));

    assert.equal(stats.sessions.length, 1);
    assert.notEqual(stats.sessions[0], input[0]);
    assert.equal(stats.sessions[0].task, 'Padded');
    assert.equal(stats.sessions[0].taskId, null);
    assert.equal(stats.sessions[0].mode, 'focus');
    assert.equal(stats.sessions[0].durationSec, 1500);
    assert.equal(input[0].task, '  Padded  ');
    assert.equal(input.length, 1);

    stats.sessions.push(session({ id: 'extra' }));
    assert.equal(stats.sessions.length, 2);
    assert.equal(computeFocusStats([], localNoon(2026, 0, 15)).sessions.length, 0);
  });

  it('returns zeroed results for empty or invalid input', () => {
    for (const input of [[], null, undefined, 'nope', 42]) {
      const stats = computeFocusStats(input, localNoon(2026, 0, 15));
      assert.equal(stats.totalSec, 0);
      assert.equal(stats.sessionCount, 0);
      assert.equal(stats.todaySec, 0);
      assert.equal(stats.avgSec, 0);
      assert.deepEqual(stats.byTask, []);
      assert.equal(stats.daily.length, 7);
      assert.deepEqual(Object.keys(stats.byMode), ['focus', 'short', 'long']);
    }
  });

  it('uses the wall clock when the supplied now is invalid', () => {
    const fresh = session({ completedAt: new Date().toISOString() });
    const stats = computeFocusStats([fresh], 'not a date');
    assert.equal(stats.totalSec, 1500);
    assert.equal(stats.daily.length, 7);
    assert.equal(stats.daily[6].key, localDateKey(new Date()));
  });

  it('accepts Date objects and timestamps for completedAt', () => {
    const asDate = computeFocusStats(
      [session({ completedAt: new Date(localNoon(2026, 0, 15)) })],
      localNoon(2026, 0, 15),
    );
    const asNumber = computeFocusStats(
      [session({ completedAt: localNoon(2026, 0, 15) })],
      localNoon(2026, 0, 15),
    );
    assert.equal(asDate.todaySec, 1500);
    assert.equal(asNumber.todaySec, 1500);
  });
});

describe('filterSessions', () => {
  it('returns valid sessions newest first', () => {
    const result = filterSessions([
      session({ id: 'old', completedAt: new Date(localNoon(2026, 0, 10)).toISOString() }),
      session({ id: 'new', completedAt: new Date(localNoon(2026, 0, 15)).toISOString() }),
      session({ id: 'mid', completedAt: new Date(localNoon(2026, 0, 12)).toISOString() }),
    ]);
    assert.deepEqual(
      result.map((entry) => entry.id),
      ['new', 'mid', 'old'],
    );
  });

  it('keeps input order for equal timestamps', () => {
    const stamp = new Date(localNoon(2026, 0, 15)).toISOString();
    const result = filterSessions([
      session({ id: 'first', completedAt: stamp }),
      session({ id: 'second', completedAt: stamp }),
      session({ id: 'third', completedAt: stamp }),
    ]);
    assert.deepEqual(
      result.map((entry) => entry.id),
      ['first', 'second', 'third'],
    );
  });

  it('filters by mode and treats an unknown mode as all', () => {
    const sessions = [
      session({ id: 'f1', mode: 'focus' }),
      session({ id: 's1', mode: 'short' }),
      session({ id: 'l1', mode: 'long' }),
    ];
    assert.deepEqual(filterSessions(sessions, 'focus').map((e) => e.id), ['f1']);
    assert.deepEqual(filterSessions(sessions, 'short').map((e) => e.id), ['s1']);
    assert.deepEqual(filterSessions(sessions, 'long').map((e) => e.id), ['l1']);
    assert.equal(filterSessions(sessions).length, 3);
    assert.equal(filterSessions(sessions, 'all').length, 3);
    assert.equal(filterSessions(sessions, 'break').length, 3);
    assert.equal(filterSessions(sessions, null).length, 3);
  });

  it('drops invalid entries and normalizes the rest', () => {
    const result = filterSessions([
      session({ id: 'keep', task: ' Trimmed ', taskId: '', mode: 'odd' }),
      null,
      { durationSec: -1 },
      'nope',
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'keep');
    assert.equal(result[0].task, 'Trimmed');
    assert.equal(result[0].taskId, null);
    assert.equal(result[0].mode, 'focus');
  });

  it('tolerates non-array input and returns copies', () => {
    for (const input of [null, undefined, 'nope', 42]) {
      assert.deepEqual(filterSessions(input), []);
    }
    const input = [session({ id: 'only' })];
    const result = filterSessions(input);
    assert.notEqual(result[0], input[0]);
    assert.equal(input.length, 1);
  });
});

/* ------------------------------------------------------- settings mapping */

describe('timerConfigFromSettings', () => {
  it('maps the six timer fields', () => {
    const config = timerConfigFromSettings({
      focusSec: 1800,
      shortSec: 240,
      longSec: 720,
      longBreakInterval: 3,
      autoStartFocus: false,
      autoStartBreak: true,
      volume: 40,
    });
    assert.deepEqual(config, {
      focusSec: 1800,
      shortSec: 240,
      longSec: 720,
      longBreakInterval: 3,
      autoStartFocus: false,
      autoStartBreak: true,
    });
  });

  it('passes values through untouched and defaults missing ones to undefined', () => {
    assert.deepEqual(timerConfigFromSettings({ focusSec: '3000' }), {
      focusSec: '3000',
      shortSec: undefined,
      longSec: undefined,
      longBreakInterval: undefined,
      autoStartFocus: undefined,
      autoStartBreak: undefined,
    });
    assert.equal(Object.keys(timerConfigFromSettings()).length, 6);
    assert.equal(timerConfigFromSettings(null).focusSec, undefined);
    assert.equal(timerConfigFromSettings('nope').focusSec, undefined);
  });
});

describe('audioSettingsFromSettings', () => {
  it('maps the ambient audio fields', () => {
    const audio = audioSettingsFromSettings({
      audioMode: 'isochronic',
      preset: 'gamma',
      beatHz: 40,
      carrierHz: 220,
      volume: 55,
      muted: true,
      chimeEnabled: false,
      phaseAutoSwitch: true,
      theme: 'light',
    });
    assert.deepEqual(audio, {
      mode: 'isochronic',
      preset: 'gamma',
      beatHz: 40,
      carrierHz: 220,
      volume: 55,
      muted: true,
      chimeEnabled: false,
      phaseAutoSwitch: true,
    });
  });

  it('defaults every field when settings are missing', () => {
    const audio = audioSettingsFromSettings();
    assert.deepEqual(Object.keys(audio), [
      'mode',
      'preset',
      'beatHz',
      'carrierHz',
      'volume',
      'muted',
      'chimeEnabled',
      'phaseAutoSwitch',
    ]);
    assert.equal(audio.mode, undefined);
    assert.equal(audio.muted, undefined);
    assert.equal(audioSettingsFromSettings(null).preset, undefined);
  });
});

describe('computeStreaks', () => {
  it('counts current and longest streaks with yesterday grace period', () => {
    const ref = new Date(2026, 4, 10, 12, 0, 0); // 2026-05-10
    const active = computeStreaks(['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-08', '2026-05-09', '2026-05-10'], ref);
    assert.deepEqual(active, { streakDays: 3, longestStreak: 4 });

    const yesterdayGrace = computeStreaks(['2026-05-08', '2026-05-09'], ref);
    assert.deepEqual(yesterdayGrace, { streakDays: 2, longestStreak: 2 });

    const broken = computeStreaks(['2026-05-05', '2026-05-06'], ref);
    assert.deepEqual(broken, { streakDays: 0, longestStreak: 2 });

    assert.deepEqual(computeStreaks([], ref), { streakDays: 0, longestStreak: 0 });
  });
});

describe('WakeLockManager', () => {
  it('acquires, releases, and re-acquires wake locks on visibility change', async () => {
    let requestCount = 0;
    let releaseCount = 0;
    const sentinels = [];
    const nav = {
      wakeLock: {
        async request(type) {
          assert.equal(type, 'screen');
          requestCount += 1;
          const listeners = [];
          const sentinel = {
            released: false,
            addEventListener(ev, fn) {
              if (ev === 'release') listeners.push(fn);
            },
            async release() {
              if (this.released) return;
              this.released = true;
              releaseCount += 1;
              for (const fn of listeners) fn();
            },
          };
          sentinels.push(sentinel);
          return sentinel;
        },
      },
    };
    const doc = { visibilityState: 'visible' };
    const manager = new WakeLockManager({ navigatorObj: nav, documentObj: doc });

    assert.equal(manager.isSupported, true);
    assert.equal(await manager.sync(true), true);
    assert.equal(manager.isActive, true);
    assert.equal(requestCount, 1);

    // Simulate OS releasing wake lock when tab hides, then re-acquiring on visible
    await sentinels[0].release();
    assert.equal(manager.isActive, false);
    assert.equal(await manager.handleVisibilityChange(), true);
    assert.equal(requestCount, 2);

    assert.equal(await manager.sync(false), false);
    assert.equal(manager.isActive, false);
    assert.equal(releaseCount, 2);

    // Unsupported browser degrades cleanly without throwing
    const unsupported = new WakeLockManager({ navigatorObj: {}, documentObj: doc });
    assert.equal(unsupported.isSupported, false);
    assert.equal(await unsupported.sync(true), false);
  });
});
