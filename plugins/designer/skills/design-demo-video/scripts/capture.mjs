#!/usr/bin/env node
// Capture HTML artboards or a URL with Playwright.
//
//   node capture.mjs stills <folder|file.html|url> <out-folder> [--size 1280x800] [--reduced-motion]
//   node capture.mjs video  <file.html|url> <out.mp4> [--size 1280x800] [--seconds 6]
//
// Artboards declare their size with <meta name="artboard" content="1280x800"> or "390x844@2".
// --size overrides the declared size. stills writes one PNG per page. video records the page
// and converts it with ffmpeg to h264, yuv420p, 30 fps.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);

async function loadChromium() {
  try {
    return (await import("playwright")).chromium;
  } catch {}
  try {
    return createRequire(path.join(process.cwd(), "noop.js"))("playwright").chromium;
  } catch {}
  console.error("Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium");
  process.exit(2);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    size: { type: "string" },
    seconds: { type: "string", default: "6" },
    "reduced-motion": { type: "boolean", default: false },
  },
});
const [mode, source, out] = positionals;
if (!["stills", "video"].includes(mode) || !source || !out) {
  console.error("Usage: node capture.mjs stills <folder|file.html|url> <out-folder> | video <file.html|url> <out.mp4>");
  process.exit(2);
}

function parseSize(text) {
  const match = /^(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?$/.exec((text ?? "").trim());
  return match ? { width: Number(match[1]), height: Number(match[2]), scale: match[3] ? Number(match[3]) : 1 } : null;
}
const toUrl = (value) => (/^https?:\/\//.test(value) ? value : pathToFileURL(path.resolve(value)).href);

async function targets() {
  if (/^https?:\/\//.test(source)) return [{ url: source, name: "page" }];
  const full = path.resolve(source);
  if ((await stat(full)).isDirectory()) {
    return (await readdir(full)).filter((n) => n.endsWith(".html")).sort().map((n) => ({ url: toUrl(path.join(full, n)), name: path.basename(n, ".html") }));
  }
  return [{ url: toUrl(full), name: path.basename(full, ".html") }];
}

const chromium = await loadChromium();
const browser = await chromium.launch();
const forced = parseSize(values.size);
const reducedMotion = values["reduced-motion"] ? "reduce" : "no-preference";

async function declaredSize(url) {
  const page = await browser.newPage();
  await page.goto(url);
  const content = await page.evaluate(() => document.querySelector('meta[name="artboard"]')?.getAttribute("content") ?? null);
  await page.close();
  return parseSize(content);
}

try {
  if (mode === "stills") {
    await mkdir(path.resolve(out), { recursive: true });
    for (const target of await targets()) {
      const size = forced ?? (await declaredSize(target.url)) ?? { width: 1280, height: 800, scale: 1 };
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale, reducedMotion });
      const page = await context.newPage();
      await page.goto(target.url);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(800);
      const file = path.join(path.resolve(out), target.name + ".png");
      await page.screenshot({ path: file });
      await context.close();
      console.log(file + " (" + size.width + "x" + size.height + (size.scale !== 1 ? "@" + size.scale : "") + ")");
    }
  } else {
    const [target] = await targets();
    const size = forced ?? (await declaredSize(target.url)) ?? { width: 1280, height: 800, scale: 1 };
    const width = size.width - (size.width % 2);
    const height = size.height - (size.height % 2);
    const dir = await mkdtemp(path.join(os.tmpdir(), "capture-"));
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion, recordVideo: { dir, size: { width, height } } });
    const page = await context.newPage();
    await page.goto(target.url);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(Number(values.seconds) * 1000);
    await context.close();
    const [recording] = (await readdir(dir)).filter((n) => n.endsWith(".webm"));
    await mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", path.join(dir, recording), "-vf", "fps=30,scale=" + width + ":" + height, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart", "-an", path.resolve(out)]);
    await rm(dir, { recursive: true, force: true });
    console.log(path.resolve(out));
  }
} finally {
  await browser.close();
}
