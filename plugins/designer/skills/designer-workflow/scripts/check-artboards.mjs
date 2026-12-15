#!/usr/bin/env node
// Verify HTML artboards with Playwright.
//
// Usage: node check-artboards.mjs <folder-or-file> [--out <dir>] [--default-size 1280x800]
//
// For each .html file it screenshots the artboard at its declared size
// (<meta name="artboard" content="1280x800"> or "390x844@2"), screenshots it again
// with prefers-reduced-motion on, and reports: horizontal overflow, elements pushed
// outside the viewport, clipped text, text contrast, small touch targets, console errors,
// and animations longer than 150 ms that still run under reduced motion.
// Exit code 1 when any failure is found. Warnings do not fail the run.

import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

async function loadChromium() {
  try {
    return (await import("playwright")).chromium;
  } catch {}
  try {
    const require = createRequire(path.join(process.cwd(), "noop.js"));
    return require("playwright").chromium;
  } catch {}
  console.error(
    "Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium",
  );
  process.exit(2);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    "default-size": { type: "string", default: "1280x800" },
    "min-target": { type: "string", default: "44" },
  },
});
if (positionals.length !== 1) {
  console.error("Usage: node check-artboards.mjs <folder-or-file> [--out <dir>] [--default-size 1280x800]");
  process.exit(2);
}

const target = path.resolve(positionals[0]);
const info = await stat(target);
const files = info.isDirectory()
  ? (await readdir(target)).filter((name) => name.endsWith(".html")).sort().map((name) => path.join(target, name))
  : [target];
if (files.length === 0) {
  console.error("No .html artboards found.");
  process.exit(2);
}
const outDir = path.resolve(values.out ?? path.join(info.isDirectory() ? target : path.dirname(target), "screenshots"));
await mkdir(outDir, { recursive: true });
const minTarget = Number(values["min-target"]);

function parseSize(text) {
  const match = /^(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?$/.exec((text ?? "").trim());
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]), scale: match[3] ? Number(match[3]) : 1 };
}

// Runs in the page. Returns plain data.
function inspectPage({ minTarget }) {
  const parse = (value) => {
    const m = /rgba?\(([^)]+)\)/.exec(value);
    if (!m) return null;
    const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t, b) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const describe = (el) => {
    const id = el.id ? "#" + el.id : "";
    const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "";
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return el.tagName.toLowerCase() + id + cls + (text ? ' "' + text + '"' : "");
  };
  const background = (el) => {
    let layers = [];
    let unknown = false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") unknown = true;
      const color = parse(style.backgroundColor);
      if (color && color.a > 0) layers.push(color);
      if (color && color.a === 1) break;
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) result = over(layer, result);
    return { color: result, unknown };
  };

  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const failures = [];
  const warnings = [];

  const scrollW = document.documentElement.scrollWidth;
  const scrollH = document.documentElement.scrollHeight;
  if (scrollW > vw + 1) failures.push("Horizontal overflow: content is " + scrollW + " px wide in a " + vw + " px viewport");
  if (scrollH > vh + 1) warnings.push("Content is " + scrollH + " px tall in a " + vh + " px viewport (fine for a scrolling page, a problem for a fixed screen)");

  const all = [...document.body.querySelectorAll("*")];
  for (const el of all) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;

    const hasOwnText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (hasOwnText) {
      if (box.right > vw + 1 || box.left < -1) failures.push("Text outside the viewport: " + describe(el));
      if (el.scrollWidth > el.clientWidth + 1 && style.overflow !== "visible" && style.textOverflow !== "ellipsis") {
        failures.push("Clipped text: " + describe(el));
      }
      const fg = parse(style.color);
      if (fg) {
        const bg = background(el);
        const size = parseFloat(style.fontSize);
        const bold = Number(style.fontWeight) >= 700;
        const large = size >= 24 || (bold && size >= 18.66);
        const need = large ? 3 : 4.5;
        const got = ratio(over(fg, bg.color), bg.color);
        if (got < need) {
          const msg = "Contrast " + got.toFixed(2) + " to 1, needs " + need + ": " + describe(el);
          (bg.unknown ? warnings : failures).push(bg.unknown ? msg + " (background image or gradient, check by eye)" : msg);
        }
      }
    }

    if (el.matches("a[href], button, input, select, textarea, [role=button], [role=link], [tabindex]:not([tabindex='-1'])")) {
      if (box.width < minTarget - 0.5 || box.height < minTarget - 0.5) {
        warnings.push("Small touch target " + Math.round(box.width) + "x" + Math.round(box.height) + ", wants " + minTarget + ": " + describe(el));
      }
    }
  }

  const slow = document.getAnimations().filter((a) => {
    const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
    return t && Number(t.duration) > 150 && t.iterations !== 0;
  });
  return { failures, warnings, slow: slow.map((a) => (a.animationName || a.transitionProperty || "animation") + " " + Math.round(Number(a.effect.getComputedTiming().duration)) + " ms") };
}

const chromium = await loadChromium();
const browser = await chromium.launch();
const report = [];
let failed = false;

try {
  for (const file of files) {
    const name = path.basename(file, ".html");
    const url = pathToFileURL(file).href;
    const probe = await browser.newPage();
    await probe.goto(url);
    const declared = await probe.evaluate(() => document.querySelector('meta[name="artboard"]')?.getAttribute("content") ?? null);
    await probe.close();
    const size = parseSize(declared) ?? parseSize(values["default-size"]);
    const entry = { file: path.basename(file), size: size.width + "x" + size.height + (size.scale !== 1 ? "@" + size.scale : ""), declared: Boolean(declared), failures: [], warnings: [] };
    if (!declared) entry.warnings.push("No <meta name=\"artboard\"> size declared, used " + entry.size);

    for (const reduced of [false, true]) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.scale,
        reducedMotion: reduced ? "reduce" : "no-preference",
      });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("requestfailed", (r) => errors.push("Request failed: " + r.url()));
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(reduced ? 300 : 700);
      await page.screenshot({ path: path.join(outDir, name + (reduced ? ".reduced" : "") + ".png") });
      if (!reduced) {
        const result = await page.evaluate(inspectPage, { minTarget });
        entry.failures.push(...result.failures);
        entry.warnings.push(...result.warnings);
        for (const e of errors) entry.failures.push("Console error: " + e);
      } else {
        const result = await page.evaluate(inspectPage, { minTarget });
        for (const s of result.slow) entry.failures.push("Reduced motion still runs a long animation: " + s);
      }
      await context.close();
    }
    if (entry.failures.length) failed = true;
    report.push(entry);
  }
} finally {
  await browser.close();
}

await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
for (const entry of report) {
  console.log((entry.failures.length ? "FAIL " : "PASS ") + entry.file + " (" + entry.size + ")");
  for (const f of entry.failures) console.log("  fail: " + f);
  for (const w of entry.warnings) console.log("  warn: " + w);
}
console.log("Screenshots and report.json: " + outDir);
process.exitCode = failed ? 1 : 0;
