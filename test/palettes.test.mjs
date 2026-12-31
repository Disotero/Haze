import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Check each palette offered by Settings, including the default. A malformed
// declaration can silently drop secondary text colours in Chromium.
const read = (file) => readFileSync(new URL("../src/renderer/" + file, import.meta.url), "utf8");
const css = read("shared/theme.css");
const options = read("settings/index.html").split('id="palette">')[1].split("</div>")[0];
const palettes = [...options.matchAll(/data-v="([^"]+)"/g)].map((match) => match[1]);

function luminance(hex) {
  const values = hex.match(/../g).map((part) => parseInt(part, 16) / 255);
  const [r, g, b] = values.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

test("all palette variants define readable primary and secondary text on their base colour", () => {
  assert.ok(palettes.length > 0);
  for (const name of palettes) {
    for (const mode of ["", '[data-theme="dark"]']) {
      const selector = ':root[data-palette="' + name + '"]' + mode;
      const block = css.split(selector + " {")[1]?.split("}")[0];
      assert.ok(block, selector);
      const colors = new Map([...block.matchAll(/(?:^|;)\s*--([\w-]+):\s*#([0-9a-f]{6})(?=;)/gi)]
        .map(([, key, hex]) => [key, luminance(hex) + 0.05]));
      const background = colors.get("wp-4");
      for (const token of ["ink", "ink-soft"]) {
        const text = colors.get(token);
        assert.ok(background && text, selector + " missing base or " + token);
        const ratio = Math.max(text, background) / Math.min(text, background);
        assert.ok(ratio >= 4.5, selector + " " + token + " contrast " + ratio);
      }
    }
  }
});
