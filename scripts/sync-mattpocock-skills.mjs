#!/usr/bin/env node

import { execFile } from "node:child_process";
import { cp, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");
const sourceRepository = "https://github.com/mattpocock/skills";
const sourceBranch = "main";
export const mattPluginPath = "plugins/mattpocock-skills";
export const mattManifestPath = ".claude-plugin/plugin.json";
export const excludedSkillPaths = Object.freeze(["skills/productivity/handoff"]);

export function nativeSkillPath(entry) {
  const relative = typeof entry === "string" ? entry.replace(/^\.\//, "").replace(/\/$/, "") : "";
  if (!/^skills(?:\/[a-z0-9][a-z0-9._-]*)+$/.test(relative)) {
    throw new Error(`Invalid native skill path: ${JSON.stringify(entry)}`);
  }
  return relative;
}

function renderNotices(commit, license) {
  const copyright = license.toString("utf8").match(/^Copyright .+$/m)?.[0];
  if (!copyright) throw new Error("Missing copyright notice in Matt Pocock's upstream LICENSE");
  return `# Third-party notices

This is a filtered copy of Matt Pocock's published plugin. The \`handoff\` skill
(\`${excludedSkillPaths[0]}\`) is intentionally excluded because \`kaleb-skills\`
provides its replacement.

- Source repository: \`${sourceRepository}\`
- Source branch: \`${sourceBranch}\`
- Reviewed commit: \`${commit}\`
- ${copyright}
- License: MIT (see [LICENSE](LICENSE))
`;
}

async function statIfPresent(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function sameTree(expected, stored) {
  const actual = await statIfPresent(stored);
  if (!actual) return false;
  const desired = await lstat(expected);
  if (desired.isDirectory()) {
    if (!actual.isDirectory()) return false;
    const entries = (await readdir(expected)).sort();
    if (JSON.stringify(entries) !== JSON.stringify((await readdir(stored)).sort())) return false;
    for (const entry of entries) {
      if (!(await sameTree(path.join(expected, entry), path.join(stored, entry)))) return false;
    }
    return true;
  }
  return actual.isFile()
    && (desired.mode & 0o111) === (actual.mode & 0o111)
    && (await readFile(expected)).equals(await readFile(stored));
}

async function readUpstreamFile(checkout, relative) {
  const file = path.join(checkout, relative);
  if (await realpath(file) !== file || !(await lstat(file)).isFile()) {
    throw new Error(`Expected a regular upstream file: ${relative}`);
  }
  return readFile(file);
}

async function copySkill(checkout, packageRoot, relative) {
  const source = path.join(checkout, relative);
  const skillFile = path.join(source, "SKILL.md");
  if (await realpath(source) !== source || !(await lstat(skillFile)).isFile()) {
    throw new Error(`Expected an upstream skill directory with SKILL.md: ${relative}`);
  }
  await cp(source, path.join(packageRoot, relative), {
    recursive: true,
    filter: async (file) => {
      const filePath = path.relative(checkout, file).split(path.sep).join("/");
      if (excludedSkillPaths.includes(filePath)) return false;
      const item = await lstat(file);
      if (!item.isFile() && !item.isDirectory()) {
        throw new Error(`Unsupported upstream file: ${filePath}`);
      }
      return true;
    },
  });
}

export async function syncMattPocockSkills({
  repoRoot = root,
  upstream = `${sourceRepository}.git`,
  dryRun = false,
} = {}) {
  const stored = path.join(repoRoot, mattPluginPath);
  const tempRoot = await mkdtemp(path.join(tmpdir(), "kaleb-mattpocock-sync-"));
  try {
    const checkout = path.join(await realpath(tempRoot), "upstream");
    const filtered = path.join(tempRoot, "filtered");
    await run("git", [
      "-c", "core.autocrlf=false", "-c", "core.eol=lf",
      "clone", "--quiet", "--depth", "1", "--single-branch", "--branch", sourceBranch,
      "--", upstream, checkout,
    ]);

    const { stdout } = await run("git", ["-C", checkout, "rev-parse", "HEAD"]);
    const commit = stdout.trim();
    const license = await readUpstreamFile(checkout, "LICENSE");
    const existing = await statIfPresent(stored);
    if (existing) {
      const storedLicensePath = path.join(stored, "LICENSE");
      if (!existing.isDirectory() || !(await statIfPresent(storedLicensePath))?.isFile()
        || !license.equals(await readFile(storedLicensePath))) {
        throw new Error("Matt Pocock's upstream LICENSE differs from the stored copy; review it manually before syncing");
      }
    }

    const manifest = JSON.parse(await readUpstreamFile(checkout, mattManifestPath));
    if (manifest.name !== "mattpocock-skills" || !Array.isArray(manifest.skills)) {
      throw new Error("Expected the upstream mattpocock-skills manifest to list its published skills");
    }
    manifest.skills = manifest.skills.filter((entry) => !excludedSkillPaths.includes(nativeSkillPath(entry)));
    if (!manifest.skills.length) throw new Error("No published skills remain after filtering");

    const manifestPath = path.join(filtered, mattManifestPath);
    await mkdir(path.dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(path.join(filtered, "LICENSE"), license);
    await writeFile(path.join(filtered, "THIRD_PARTY_NOTICES.md"), renderNotices(commit, license));
    for (const entry of manifest.skills) {
      await copySkill(checkout, filtered, nativeSkillPath(entry));
    }

    const changed = !(await sameTree(filtered, stored));
    if (changed && !dryRun) {
      await rm(stored, { recursive: true, force: true });
      await cp(filtered, stored, { recursive: true });
    }
    return { commit, changed, skills: manifest.skills.length };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  Promise.resolve().then(() => {
    const { values } = parseArgs({ options: { "dry-run": { type: "boolean" } } });
    return syncMattPocockSkills({ dryRun: values["dry-run"] });
  })
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
