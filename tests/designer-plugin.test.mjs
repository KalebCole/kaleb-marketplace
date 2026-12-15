import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import yaml from "js-yaml";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(root, "plugins", "designer");

const expectedSkills = [
  "apple-design",
  "break-ui",
  "design-demo-video",
  "designer-workflow",
  "emil-design-eng",
  "extract-taste",
  "gestures",
  "learn-taste",
  "prototype",
  "review-animations",
];

async function walk(directory, prefix = "") {
  const found = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? prefix + "/" + item.name : item.name;
    if (item.isDirectory()) found.push(...(await walk(path.join(directory, item.name), relative)));
    else found.push(relative);
  }
  return found.sort();
}

function split(document) {
  const match = document.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(match, "document must start with frontmatter");
  return { meta: yaml.load(match[1]), body: match[2] };
}

test("designer ships every skill with matching names", async () => {
  const names = (await readdir(path.join(pluginRoot, "skills"), { withFileTypes: true }))
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
    .sort();
  assert.deepEqual(names, expectedSkills);
  for (const name of names) {
    const { meta } = split(await readFile(path.join(pluginRoot, "skills", name, "SKILL.md"), "utf8"));
    assert.equal(meta.name, name);
    assert.ok(meta.description.length > 0);
  }
});

test("designer manifest uses Agent Plugins 1.0 and declares no hooks", async () => {
  const manifest = JSON.parse(await readFile(path.join(pluginRoot, "plugin.json"), "utf8"));
  assert.equal(manifest.name, "designer");
  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal("hooks" in manifest, false);
  const files = await walk(pluginRoot);
  assert.deepEqual(files.filter((file) => /(^|\/)hooks(\.json|\/)/.test(file)), []);
});

test("designer agent files and the workflow skill carry the same text", async () => {
  const copilot = split(await readFile(path.join(pluginRoot, "com.github.copilot", "agents", "designer.agent.md"), "utf8"));
  const claude = split(await readFile(path.join(pluginRoot, "agents", "designer.md"), "utf8"));
  const skill = split(await readFile(path.join(pluginRoot, "skills", "designer-workflow", "SKILL.md"), "utf8"));
  assert.equal(copilot.meta.name, "designer");
  assert.equal(claude.meta.name, "designer");
  assert.deepEqual(claude.meta, copilot.meta);
  assert.equal(claude.body, copilot.body);
  assert.ok(skill.body.endsWith(copilot.body), "skill body must end with the agent body");
  for (const name of expectedSkills.filter((n) => n !== "designer-workflow")) {
    assert.ok(copilot.body.includes("`" + name + "`"), name + " must be named in the agent");
  }
});

test("designer package contains no personal terms, em dashes or local paths", async () => {
  const banned = [
    /Mobbin/,
    /Grok/,
    /\/workspace(?![a-z])/,
    /\/home\//,
    /SendToUser/,
    /SendQuestion/,
    /kitchen/i,
    /Home Assistant/i,
    /sand-box/,
    /\bPaper\b/,
    /[\u2013\u2014]/,
  ];
  for (const file of await walk(pluginRoot)) {
    if (/\.(png|jpg|jpeg|webp|gif|ico)$/.test(file)) continue;
    const text = await readFile(path.join(pluginRoot, file), "utf8");
    for (const pattern of banned) {
      assert.doesNotMatch(text, pattern, file + " must not match " + pattern);
    }
  }
});

test("designer notices list every copied third-party file", async () => {
  const notices = await readFile(path.join(pluginRoot, "THIRD_PARTY_NOTICES.md"), "utf8");
  const copied = ["apple-design", "break-ui", "emil-design-eng", "gestures", "learn-taste", "prototype", "review-animations", "extract-taste"];
  for (const skill of copied) {
    for (const file of await walk(path.join(pluginRoot, "skills", skill), "skills/" + skill)) {
      assert.ok(notices.includes("`" + file + "`"), file + " must appear in notices");
    }
  }
  assert.match(notices, /Copyright \(c\) 2026 Emil Kowalski/);
  assert.match(notices, /Copyright \(c\) 2026 Julien Thibeaut/);
  assert.ok((await stat(path.join(pluginRoot, "LICENSE"))).isFile());
});

test("designer is in the catalog as a local subdirectory entry", async () => {
  const catalog = JSON.parse(await readFile(path.join(root, ".agents/plugins/marketplace.json"), "utf8"));
  const entry = catalog.plugins.find((plugin) => plugin.name === "designer");
  assert.ok(entry);
  assert.equal(entry.source.path, "plugins/designer");
  assert.equal(entry.source.url, "https://github.com/KalebCole/kaleb-marketplace.git");
});
