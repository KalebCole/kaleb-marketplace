#!/usr/bin/env node

import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import Ajv2020 from "ajv/dist/2020.js";
import yaml from "js-yaml";

import { checkGeneratedFiles, loadCanonicalCatalog } from "./catalog.mjs";
import { excludedSkillPaths, mattManifestPath, mattPluginPath, nativeSkillPath } from "./sync-mattpocock-skills.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = promisify(execFile);
const packageMarkers = {
  "kaleb-skills": [
    "plugins/kaleb-skills/plugin.json",
    "plugins/kaleb-skills/skills/bro/SKILL.md",
    "plugins/kaleb-skills/LICENSE",
    "plugins/kaleb-skills/THIRD_PARTY_NOTICES.md",
  ],
  humanizer: [".claude-plugin/plugin.json", "SKILL.md", "LICENSE"],
  "visual-explainer": [
    "plugins/visual-explainer/.claude-plugin/plugin.json",
    "plugins/visual-explainer/SKILL.md",
    "LICENSE",
  ],
  "show-me": [
    "plugins/show-me/.claude-plugin/plugin.json",
    "plugins/show-me/skills/show-me/SKILL.md",
    "LICENSE",
  ],
  "mattpocock-skills": [
    mattManifestPath,
    "skills/engineering/grill-with-docs/SKILL.md",
    "skills/productivity/grill-me/SKILL.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
  ].map((marker) => `${mattPluginPath}/${marker}`),
};

function githubRepo(url) {
  const parsed = new URL(url);
  const parts = parsed.pathname.replace(/^\/|\/$/g, "").split("/");
  if (parsed.hostname !== "github.com" || parts.length !== 2) {
    throw new Error(`Unsupported GitHub source URL: ${url}`);
  }
  return `${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
}

function parseSkillFrontmatter(document, filePath) {
  const match = document.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    throw new Error(`${filePath} must start with YAML frontmatter`);
  }
  return yaml.load(match[1]);
}

export async function validateSkill(filePath) {
  const document = await readFile(filePath, "utf8");
  const metadata = parseSkillFrontmatter(document, filePath);
  const directoryName = path.basename(path.dirname(filePath));
  if (metadata?.name !== directoryName) {
    throw new Error(
      `${filePath} frontmatter name must match directory ${directoryName}`,
    );
  }
  if (typeof metadata.description !== "string" || metadata.description.length === 0) {
    throw new Error(`${filePath} must define a non-empty description`);
  }
}

async function assertContained(rootPath, candidatePath) {
  const [resolvedRoot, resolvedCandidate] = await Promise.all([
    realpath(rootPath),
    realpath(candidatePath),
  ]);
  if (
    resolvedCandidate !== resolvedRoot &&
    !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new Error(`${candidatePath} resolves outside its plugin root`);
  }
}

async function validateMattPlugin(pluginRoot) {
  const manifest = JSON.parse(await readFile(path.join(pluginRoot, mattManifestPath), "utf8"));
  if (manifest.name !== "mattpocock-skills" || !Array.isArray(manifest.skills) || !manifest.skills.length) {
    throw new Error("mattpocock-skills must have a native manifest listing its skills");
  }

  const skills = manifest.skills.map(nativeSkillPath);
  for (const excluded of excludedSkillPaths) {
    if (skills.includes(excluded)) {
      throw new Error(`mattpocock-skills manifest must exclude ${excluded}`);
    }
    const excludedItem = await lstat(path.join(pluginRoot, excluded)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (excludedItem) throw new Error(`mattpocock-skills package must exclude ${excluded}`);
  }
  for (const skill of skills) {
    if (excludedSkillPaths.some((excluded) => path.posix.basename(excluded) === path.posix.basename(skill))) {
      throw new Error(`mattpocock-skills must not publish the excluded skill at ${skill}`);
    }
    const skillFile = path.join(pluginRoot, skill, "SKILL.md");
    await assertContained(pluginRoot, skillFile);
    await validateSkill(skillFile);
  }
}

export async function validateLocalPlugins(repoRoot, catalog) {
  const schema = JSON.parse(
    await readFile(path.join(repoRoot, "schemas", "agent-plugin-1.0.schema.json"), "utf8"),
  );
  const validateManifest = new Ajv2020({ allErrors: true }).compile(schema);

  for (const entry of catalog.plugins.filter(
    (plugin) => plugin.source.source === "local"
      || (plugin.source.source === "git-subdir"
        && plugin.source.url === "https://github.com/KalebCole/kaleb-marketplace.git"),
  )) {
    const pluginRoot = path.resolve(repoRoot, entry.source.path);
    await assertContained(repoRoot, pluginRoot);
    const nativeLayout = entry.name === "mattpocock-skills";
    const manifestFile = nativeLayout ? mattManifestPath : "plugin.json";
    for (const required of [manifestFile, "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
      const requiredPath = path.join(pluginRoot, required);
      await assertContained(pluginRoot, requiredPath);
      if (!(await lstat(requiredPath)).isFile()) {
        throw new Error(`${entry.name} must include ${required}`);
      }
    }

    if (nativeLayout) {
      await validateMattPlugin(pluginRoot);
      continue;
    }

    const manifest = JSON.parse(await readFile(path.join(pluginRoot, manifestFile), "utf8"));
    if (!validateManifest(manifest)) {
      throw new Error(
        `${entry.name} plugin.json is invalid: ${JSON.stringify(validateManifest.errors)}`,
      );
    }
    if (manifest.name !== entry.name) {
      throw new Error(`${entry.name} catalog and plugin manifest names differ`);
    }

    if (entry.name === "kaleb-skills") {
      const rejectHookKeys = (value) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
          if (key === "hooks") throw new Error("kaleb-skills must not declare hooks");
          rejectHookKeys(child);
        }
      };
      rejectHookKeys(manifest);
      const checkDirectory = async (directory) => {
        for (const item of await readdir(directory, { withFileTypes: true })) {
          if (item.name === "hooks" || item.name === "hooks.json") {
            throw new Error("kaleb-skills must not include hooks or hooks.json");
          }
          if (item.isDirectory()) await checkDirectory(path.join(directory, item.name));
        }
      };
      await checkDirectory(pluginRoot);
    }

    const skillsRoot = path.join(pluginRoot, "skills");
    const skills = (await readdir(skillsRoot, { withFileTypes: true })).filter(
      (item) => item.isDirectory(),
    );
    if (skills.length === 0) {
      throw new Error(`${entry.name} must include at least one skill`);
    }
    for (const skill of skills) {
      const skillFile = path.join(skillsRoot, skill.name, "SKILL.md");
      await assertContained(pluginRoot, skillFile);
      await validateSkill(skillFile);
    }
  }
}

function githubHeaders() {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "kaleb-marketplace-validator",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(process.env.GITHUB_TOKEN
      ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {}),
  };
}

async function requireResponse(response, entry, target) {
  if (!response.ok) {
    throw new Error(
      `${entry.name} at ${entry.source.ref}: ${target} is not available (${response.status} ${response.statusText})`,
    );
  }
}

export async function verifyExternalSource(entry, fetchImpl = fetch) {
  if (entry.source.source === "local") {
    return;
  }
  const revision = entry.source.ref;
  const repo = githubRepo(entry.source.url);
  const headers = githubHeaders();
  const commitUrl = `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(revision)}`;
  await requireResponse(await fetchImpl(commitUrl, { headers, signal: AbortSignal.timeout(30_000) }), entry, "commit");

  const markers = packageMarkers[entry.name];
  if (!markers) {
    throw new Error(`${entry.name} has no declared package marker validation`);
  }
  for (const marker of markers) {
    const markerUrl =
      `https://api.github.com/repos/${repo}/contents/${marker}` +
      `?ref=${encodeURIComponent(revision)}`;
    await requireResponse(await fetchImpl(markerUrl, { headers, signal: AbortSignal.timeout(30_000) }), entry, marker);
  }
}

export async function validateMarketplace(
  repoRoot = root,
) {
  const catalog = await loadCanonicalCatalog(repoRoot);
  await checkGeneratedFiles(repoRoot, catalog);
  await validateLineEndings(repoRoot);
  await validateLocalPlugins(repoRoot, catalog);
  console.log(
    `Validated ${catalog.plugins.length} catalog entries, local packages, and LF policy (offline)`,
  );
}

export async function validateLineEndings(repoRoot) {
  const { stdout } = await run("git", ["ls-files", "--eol", "-z"], {
    cwd: repoRoot,
    maxBuffer: 8 * 1024 * 1024,
  });
  const invalid = stdout.split("\0").filter((entry) => {
    const metadata = entry.split("\t")[0];
    return /\b(?:i|w)\/(?:crlf|mixed)\b/.test(metadata);
  });
  if (invalid.length) {
    throw new Error(
      `Repository text must use LF; normalize these files without changing their content:\n` +
      invalid.map((entry) => entry.slice(entry.indexOf("\t") + 1)).join("\n"),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  (async () => {
    const { values } = parseArgs({ options: { root: { type: "string" } } });
    await validateMarketplace(values.root ? path.resolve(values.root) : root);
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
