import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const validator = new URL("../scripts/verify-release-sources.mjs", import.meta.url);

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function rejectsVerification(result, message) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "thanatology-source-pin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const exhume = join(root, "exhume");
  const desktop = join(root, "thanatology");
  const hooks = join(root, "no-hooks");
  await Promise.all([upstream, exhume, desktop, hooks].map(path => mkdir(path)));
  function configure(path) {
    git(path, "config", "user.name", "Source Pin Fixture");
    git(path, "config", "user.email", "fixture@example.test");
    git(path, "config", "commit.gpgsign", "false");
    git(path, "config", "core.hooksPath", hooks);
  }
  for (const path of [upstream, exhume]) {
    git(path, "init", "-q");
    configure(path);
    await writeFile(join(path, "source.txt"), "baseline\n");
    git(path, "add", "source.txt");
    git(path, "commit", "-qm", "Fixture baseline");
  }
  // File transport is enabled only for this owned temporary fixture.
  git(exhume, "-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "members/example");
  git(exhume, "commit", "-qm", "Pin fixture module");
  const module = join(exhume, "members/example");
  configure(module);
  const revision = git(exhume, "rev-parse", "HEAD");
  await writeFile(join(desktop, "release-sources.json"), JSON.stringify({ exhumeRevision: revision }));
  const script = join(desktop, "verify.mjs");
  await copyFile(validator, script);
  return { exhume, desktop, module, revision,
    run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd: desktop, encoding: "utf8" }) };
}

test("a clean pinned graph passes; release mode rejects local changes", async t => {
  const f = await fixture(t);
  const clean = f.run("--release");
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(JSON.parse(clean.stdout), { exhumeRevision: f.revision, localChanges: false });
  await writeFile(join(f.exhume, "local-only.txt"), "unpublished\n");
  rejectsVerification(f.run("--release"), /local changes/);
  const development = f.run();
  assert.equal(development.status, 0, development.stderr);
  assert.equal(JSON.parse(development.stdout).localChanges, true);
});

test("a different toolkit revision cannot satisfy the release pin", async t => {
  const f = await fixture(t);
  await writeFile(join(f.desktop, "release-sources.json"), JSON.stringify({ exhumeRevision: "0".repeat(40) }));
  const result = f.run("--release");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /revision differs/);
});

test("edited, drifting and uninitialized modules cannot pass release verification", async t => {
  const f = await fixture(t);
  await writeFile(join(f.module, "source.txt"), "unpublished changes\n");
  rejectsVerification(f.run("--release"), /local changes/);
  git(f.module, "commit", "-qam", "Different module revision");
  rejectsVerification(f.run("--release"), /gitlinks/);
  git(f.exhume, "submodule", "deinit", "-f", "members/example");
  rejectsVerification(f.run("--release"), /gitlinks/);
});
