'use strict';

// Every text/background pair the styles use, measured with the WCAG 2.x formula against the
// colours in public/tokens.css. Text needs 4.5:1; borders and the focus ring need 3:1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'tokens.css'), 'utf8');
const color = (name) => {
  const match = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(match, `--color-${name} is defined`);
  return match[1];
};
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(color(a)), luminance(color(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const TEXT = [
  ['ink', 'surface'], ['ink', 'page'], ['muted', 'surface'], ['muted', 'page'],
  ['brand', 'surface'], ['brand', 'page'], ['brand', 'brand-tint'], ['brand-hover', 'brand-tint'],
  ['brand-ink', 'brand'], ['brand-ink', 'brand-hover'], ['ink', 'chalk'], ['ink', 'brand-tint'],
  ['danger', 'danger-bg'], ['danger', 'surface'], ['brand-ink', 'danger'], ['success-ink', 'success-bg'], ['warning-ink', 'warning-bg'],
];
const NON_TEXT = [['border', 'surface'], ['focus', 'surface'], ['focus', 'page'], ['brand', 'surface']];

for (const [fg, bg] of TEXT) {
  test(`text ${fg} on ${bg} has a contrast of at least 4.5:1`, () => {
    assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg} is ${ratio(fg, bg).toFixed(2)}:1`);
  });
}
for (const [fg, bg] of NON_TEXT) {
  test(`${fg} against ${bg} has a contrast of at least 3:1`, () => {
    assert.ok(ratio(fg, bg) >= 3, `${fg} against ${bg} is ${ratio(fg, bg).toFixed(2)}:1`);
  });
}

test('the contrast ratios printed for docs/UI.md', () => {
  const lines = [...TEXT, ...NON_TEXT].map(([fg, bg]) => `${fg} on ${bg}: ${ratio(fg, bg).toFixed(2)}`);
  assert.equal(lines.length, TEXT.length + NON_TEXT.length);
  if (process.env.PRINT_CONTRAST) console.log(lines.join('\n'));
});
