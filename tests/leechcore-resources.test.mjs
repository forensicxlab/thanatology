import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const validator = join(root, "scripts/verify-leechcore-resources.mjs");
const run = script => spawnSync(process.execPath, [script, "aarch64-apple-darwin"], { encoding: "utf8" });

test("the pinned replacement macOS runtime passes resource validation", () => {
  const result = run(validator);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified 4 LeechCore resources/);
});

test("resource validation rejects modified driver bytes before packaging", async t => {
  const fixture = await mkdtemp(join(tmpdir(), "thanatology-runtime-check-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(join(fixture, "scripts"));
  await cp(join(root, "src-tauri/resources/leechcore/aarch64-apple-darwin"),
    join(fixture, "src-tauri/resources/leechcore/aarch64-apple-darwin"), { recursive: true });
  await copyFile(join(root, "src-tauri/tauri.macos.conf.json"), join(fixture, "src-tauri/tauri.macos.conf.json"));
  const script = join(fixture, "scripts/verify-leechcore-resources.mjs");
  await copyFile(validator, script);
  const driver = join(fixture, "src-tauri/resources/leechcore/aarch64-apple-darwin/leechcore_ft601_driver_macos.dylib");
  const bytes = await readFile(driver);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(driver, bytes);
  const result = run(script);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHA-256 is .* expected /);
});

test("macOS libraries must be in the signed framework set, not ordinary resources", async t => {
  const fixture = await mkdtemp(join(tmpdir(), "thanatology-framework-check-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(join(fixture, "scripts"));
  await mkdir(join(fixture, "src-tauri"));
  const script = join(fixture, "scripts/verify-leechcore-resources.mjs");
  await copyFile(validator, script);
  const config = JSON.parse(await readFile(join(root, "src-tauri/tauri.macos.conf.json"), "utf8"));
  const driver = config.bundle.macOS.frameworks.pop();
  config.bundle.resources[driver] = "leechcore-runtime/leechcore_ft601_driver_macos.dylib";
  await writeFile(join(fixture, "src-tauri/tauri.macos.conf.json"), JSON.stringify(config));
  const result = run(script);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected signed framework set/);
});
