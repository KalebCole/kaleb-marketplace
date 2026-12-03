import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { syncMattPocockSkills } from "../scripts/sync-mattpocock-skills.mjs";
import { run } from "./fixtures.mjs";

const manifestPath = ".claude-plugin/plugin.json";
const handoffPath = "skills/productivity/handoff";
const retainedSkills = ["./skills/engineering/example", "./skills/productivity/another"];
const license = "MIT License\n\nCopyright (c) 2026 Matt Pocock\nFixture terms.\n";

async function write(root, file, content) {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function commit(upstream) {
  await run("git", ["-C", upstream, "add", "."]);
  await run("git", [
    "-C", upstream, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
    "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Update fixture",
  ]);
  const { stdout } = await run("git", ["-C", upstream, "rev-parse", "HEAD"]);
  return stdout.trim();
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "kaleb-matt-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const upstream = path.join(root, "upstream");
  const repoRoot = path.join(root, "marketplace");
  const stored = path.join(repoRoot, "plugins/mattpocock-skills");
  await run("git", ["init", "--quiet", "--initial-branch=main", upstream]);
  await write(upstream, "LICENSE", license);
  const manifest = { name: "mattpocock-skills", version: "1.3.2", skills: [...retainedSkills, `./${handoffPath}`] };
  await write(upstream, manifestPath, JSON.stringify(manifest));
  for (const skill of [...manifest.skills, "skills/in-progress/claude-handoff", "skills/misc/unlisted"]) {
    await write(upstream, `${skill}/SKILL.md`, `---\nname: ${path.basename(skill)}\ndescription: Fixture skill.\n---\n`);
  }
  await write(upstream, `${retainedSkills[0]}/agents/openai.yaml`, "interface: {}\n");
  await write(upstream, ".claude-plugin/marketplace.json", "Not part of the stored plugin\n");
  await write(upstream, "docs/upstream.md", "Not part of the stored plugin\n");
  await write(upstream, ".changeset/upstream.md", "Not part of the stored plugin\n");
  await write(repoRoot, "outside.txt", "Keep this file\n");
  const sync = (options = {}) => syncMattPocockSkills({ repoRoot, upstream, ...options });
  return { upstream, stored, repoRoot, sync, manifest, firstCommit: await commit(upstream) };
}

async function assertFiltered(stored, commitSha) {
  const manifest = JSON.parse(await readFile(path.join(stored, manifestPath), "utf8"));
  assert.deepEqual(manifest, { name: "mattpocock-skills", version: "1.3.2", skills: retainedSkills });
  assert.deepEqual((await readdir(stored)).sort(), [".claude-plugin", "LICENSE", "THIRD_PARTY_NOTICES.md", "skills"]);
  assert.deepEqual(await readdir(path.join(stored, ".claude-plugin")), ["plugin.json"]);
  assert.deepEqual((await readdir(path.join(stored, "skills"))).sort(), ["engineering", "productivity"]);
  assert.deepEqual(await readdir(path.join(stored, "skills/productivity")), ["another"]);
  assert.equal(await readFile(path.join(stored, retainedSkills[0], "agents/openai.yaml"), "utf8"), "interface: {}\n");
  assert.equal(await readFile(path.join(stored, "LICENSE"), "utf8"), license);
  const notices = await readFile(path.join(stored, "THIRD_PARTY_NOTICES.md"), "utf8");
  assert.ok(notices.includes(`- Reviewed commit: \`${commitSha}\``));
  assert.match(notices, /Copyright \(c\) 2026 Matt Pocock/);
}

test("sync copies the native published skills and support files except handoff", async (t) => {
  const { stored, repoRoot, sync, firstCommit } = await fixture(t);
  const expected = { commit: firstCommit, changed: true, skills: 2 };
  assert.deepEqual(await sync({ dryRun: true }), expected);
  await assert.rejects(() => readdir(stored), { code: "ENOENT" });
  assert.deepEqual(await sync(), expected);
  await assertFiltered(stored, firstCommit);
  assert.deepEqual(await sync(), { ...expected, changed: false });
  assert.equal(await readFile(path.join(repoRoot, "outside.txt"), "utf8"), "Keep this file\n");
});

test("sync excludes a reintroduced upstream handoff and repairs stored drift at the same commit", async (t) => {
  const { upstream, stored, sync, manifest } = await fixture(t);
  await write(upstream, manifestPath, JSON.stringify({ ...manifest, skills: retainedSkills }));
  const withoutHandoff = await commit(upstream);
  await sync();
  await assertFiltered(stored, withoutHandoff);

  // The upstream directory was always present; only its manifest entry returns.
  await write(upstream, manifestPath, JSON.stringify({ ...manifest, skills: [...retainedSkills, `${handoffPath}/`] }));
  const withHandoff = await commit(upstream);
  assert.deepEqual(await sync(), { commit: withHandoff, changed: true, skills: 2 });
  await assertFiltered(stored, withHandoff);

  await write(stored, `${handoffPath}/SKILL.md`, "Unexpected copy\n");
  assert.equal((await sync({ dryRun: true })).changed, true);
  assert.equal(await readFile(path.join(stored, handoffPath, "SKILL.md"), "utf8"), "Unexpected copy\n");
  assert.deepEqual(await sync(), { commit: withHandoff, changed: true, skills: 2 });
  await assertFiltered(stored, withHandoff);
});

test("sync stops on an upstream LICENSE change before touching the stored plugin", async (t) => {
  const { upstream, stored, sync, firstCommit } = await fixture(t);
  await sync();
  await write(upstream, "LICENSE", `${license}\nNew terms.\n`);
  await commit(upstream);
  await assert.rejects(() => sync(), /upstream LICENSE.*review it manually/);
  await assertFiltered(stored, firstCommit);
});
