import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  validateLocalPlugins,
  validateSkill,
  verifyExternalSource,
} from "../scripts/validate-marketplace.mjs";
import { loadCanonicalCatalog } from "../scripts/catalog.mjs";
import { catalogFixture } from "./fixtures.mjs";

test("show-me validates its upstream subdirectory package and rejects missing skills", async () => {
  const catalog = await loadCanonicalCatalog();
  const entry = catalog.plugins.find((plugin) => plugin.name === "show-me");
  const requested = [];

  await verifyExternalSource(entry, async (url) => {
    requested.push(url);
    return { ok: true };
  });

  assert.deepEqual(requested, [
    "https://api.github.com/repos/humanlayer/skills/commits/main",
    "https://api.github.com/repos/humanlayer/skills/contents/plugins/show-me/.claude-plugin/plugin.json?ref=main",
    "https://api.github.com/repos/humanlayer/skills/contents/plugins/show-me/skills/show-me/SKILL.md?ref=main",
    "https://api.github.com/repos/humanlayer/skills/contents/LICENSE?ref=main",
  ]);
  await assert.rejects(
    () => verifyExternalSource(entry, async (url) => ({
      ok: !url.includes("/skills/show-me/SKILL.md"),
      status: 404,
      statusText: "Not Found",
    })),
    /show-me.*SKILL\.md.*not available/,
  );
});

test("validateSkill rejects a frontmatter name that differs from its directory", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kaleb-skill-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skillRoot = path.join(root, "actual-name");
  await mkdir(skillRoot);
  const skillPath = path.join(skillRoot, "SKILL.md");
  await writeFile(
    skillPath,
    "---\nname: wrong-name\ndescription: Test skill.\n---\n\nBody.\n",
  );

  await assert.rejects(() => validateSkill(skillPath), /frontmatter name.*directory/);
});

test("validateLocalPlugins requires a license", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kaleb-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "schemas"), { recursive: true });
  await mkdir(path.join(root, "plugins", "kaleb-skills", "skills", "bro"), {
    recursive: true,
  });
  await writeFile(
    path.join(root, "schemas", "agent-plugin-1.0.schema.json"),
    JSON.stringify({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["$schema", "name"],
    }),
  );
  await writeFile(
    path.join(root, "plugins", "kaleb-skills", "plugin.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "kaleb-skills",
    }),
  );

  const catalog = {
    plugins: [
      {
        name: "kaleb-skills",
        source: { source: "local", path: "./plugins/kaleb-skills" },
      },
    ],
  };
  await assert.rejects(() => validateLocalPlugins(root, catalog), /LICENSE/);
});

test("verifyExternalSource reports an unavailable tracked branch", async () => {
  const entry = {
    name: "humanizer",
    source: {
      source: "url",
      url: "https://github.com/blader/humanizer.git",
      ref: "main",
    },
  };
  const notFound = async () => ({
    ok: false,
    status: 404,
    statusText: "Not Found",
  });

  await assert.rejects(
    () => verifyExternalSource(entry, notFound),
    /humanizer.*main.*not available/,
  );
});

test("verifyExternalSource checks Matt's stored package on this marketplace's main branch", async () => {
  const catalog = await loadCanonicalCatalog();
  const entry = catalog.plugins.find(({ name }) => name === "mattpocock-skills");
  const requested = [];

  await verifyExternalSource(entry, async (url) => {
    requested.push(url);
    return { ok: true };
  });

  const base = "https://api.github.com/repos/KalebCole/kaleb-marketplace";
  const contents = `${base}/contents/plugins/mattpocock-skills`;
  assert.deepEqual(requested, [
    `${base}/commits/main`,
    `${contents}/.claude-plugin/plugin.json?ref=main`,
    `${contents}/skills/engineering/grill-with-docs/SKILL.md?ref=main`,
    `${contents}/skills/productivity/grill-me/SKILL.md?ref=main`,
    `${contents}/LICENSE?ref=main`,
    `${contents}/THIRD_PARTY_NOTICES.md?ref=main`,
  ]);
});

test("validateLocalPlugins accepts Matt's native layout and requires the published skills to exist", async (t) => {
  const catalog = await loadCanonicalCatalog();
  const entry = catalog.plugins.find(({ name }) => name === "mattpocock-skills");
  const root = await catalogFixture(t, [entry]);
  const plugin = path.join(root, entry.source.path);
  const manifestPath = path.join(plugin, ".claude-plugin/plugin.json");
  const skill = "./skills/engineering/example";
  const handoff = "./skills/productivity/handoff";
  const skillFile = path.join(plugin, skill, "SKILL.md");
  const manifest = { name: entry.name, skills: [skill] };
  await mkdir(path.dirname(manifestPath), { recursive: true });
  await mkdir(path.dirname(skillFile), { recursive: true });
  await writeFile(manifestPath, JSON.stringify(manifest));
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    await writeFile(path.join(plugin, name), "Fixture\n");
  }
  await writeFile(skillFile, "---\nname: example\ndescription: Fixture skill.\n---\n");

  const validate = () => validateLocalPlugins(root, { plugins: [entry] });
  await validate();

  await t.test("missing listed SKILL.md", async () => {
    await writeFile(manifestPath, JSON.stringify({ ...manifest, skills: [skill, "./skills/engineering/missing"] }));
    await assert.rejects(validate, /missing.*SKILL\.md/);
  });
  await t.test("handoff listed in the manifest", async () => {
    await writeFile(manifestPath, JSON.stringify({ ...manifest, skills: [skill, handoff] }));
    await assert.rejects(validate, /manifest must exclude skills\/productivity\/handoff/);
  });
  await t.test("unlisted handoff directory in the stored tree", async () => {
    await writeFile(manifestPath, JSON.stringify(manifest));
    await mkdir(path.join(plugin, handoff), { recursive: true });
    await assert.rejects(validate, /package must exclude skills\/productivity\/handoff/);
  });
});

test("kaleb-skills rejects packaged hooks and manifest hook declarations", async (t) => {
  const fixture = await mkdtemp(path.join(os.tmpdir(), "kaleb-no-hooks-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const plugin = path.join(fixture, "plugins", "kaleb-skills");
  await mkdir(path.join(fixture, "schemas"), { recursive: true });
  await cp(
    path.join(import.meta.dirname, "../schemas/agent-plugin-1.0.schema.json"),
    path.join(fixture, "schemas/agent-plugin-1.0.schema.json"),
  );
  await mkdir(path.join(plugin, "skills", "example"), { recursive: true });
  const manifest = {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "kaleb-skills",
  };
  await writeFile(path.join(plugin, "plugin.json"), JSON.stringify(manifest));
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    await writeFile(path.join(plugin, name), "Fixture\n");
  }
  await writeFile(
    path.join(plugin, "skills/example/SKILL.md"),
    "---\nname: example\ndescription: Example skill.\n---\nBody.\n",
  );
  const catalog = { plugins: [{
    name: "kaleb-skills",
    source: { source: "local", path: "./plugins/kaleb-skills" },
  }] };
  await validateLocalPlugins(fixture, catalog);

  for (const relative of ["hooks/hooks.json", "skills/example/hooks.json"]) {
    await t.test(relative, async () => {
      const target = path.join(plugin, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, '{"hooks":{}}');
      await assert.rejects(() => validateLocalPlugins(fixture, catalog), /must not include hooks/);
      await rm(relative.startsWith("hooks/") ? path.dirname(target) : target, { recursive: true });
    });
  }
  await t.test("manifest extension", async () => {
    await writeFile(path.join(plugin, "plugin.json"), JSON.stringify({
      ...manifest, extensions: { claude: { hooks: "./startup.json" } },
    }));
    await assert.rejects(() => validateLocalPlugins(fixture, catalog), /must not declare hooks/);
  });
});
