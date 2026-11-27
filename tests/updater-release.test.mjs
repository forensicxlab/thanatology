import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("../scripts/assemble-updater-release.mjs", import.meta.url));
const version = "26.1.1";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keyId = Buffer.alloc(8);
const keyRecord = Buffer.concat([Buffer.from("Ed"), keyId, publicKey.export({ format: "der", type: "spki" }).subarray(-32)]);
const pubkey = Buffer.from(`untrusted comment: fixture\n${keyRecord.toString("base64")}\n`).toString("base64");
function signedFixture(bytes) {
  const signature = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
  const packet = Buffer.concat([Buffer.from("ED"), keyId, signature]);
  const comment = "fixture";
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
  return Buffer.from(`untrusted comment: fixture\n${packet.toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`).toString("base64");
}
const signature = signedFixture(Buffer.from("fixture"));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "thanatology-release-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "package.json"), JSON.stringify({ version }));
  await writeFile(join(root, "notes.md"), "Alpha fixes");
  const assets = ["thanatology.app.tar.gz", `thanatology_${version}_x64-setup.exe`, `thanatology_${version}_amd64.AppImage`, `thanatology_${version}_aarch64.dmg`, `thanatology_${version}_amd64.deb`];
  for (const [index, name] of assets.entries()) {
    await writeFile(join(root, "assets", name), "fixture");
    if (index < 3) await writeFile(join(root, "assets", `${name}.sig`), signature);
  }
  return { root, assets, run: (extra = {}) => spawnSync(process.execPath, [script, "assets", "out", "notes.md"], {
    cwd: root, encoding: "utf8", env: { ...process.env, RELEASE_TAG: `v${version}`, TAURI_UPDATER_PUBLIC_KEY: pubkey, ...extra },
  }) };
}

test("all three signed targets produce one manifest and four website installers", async (t) => {
  const f = await fixture(t); const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(await readFile(join(f.root, "out/latest.json")));
  assert.equal(Object.keys(manifest.platforms).length, 3);
  assert.equal(Object.keys(manifest.downloads).length, 4);
  assert.equal((await readdir(join(f.root, "out"))).length, 9);
  assert.match(manifest.platforms["darwin-aarch64"].url, /\/v26\.1\.1\/thanatology\.app\.tar\.gz$/);
  assert.match(manifest.downloads.macos.url, /\.dmg$/);
});

test("a failed platform build cannot produce a partial release", async (t) => {
  const f = await fixture(t);
  await rm(join(f.root, "assets", f.assets[2]));
  assert.notEqual(f.run().status, 0);
  await assert.rejects(readFile(join(f.root, "out/latest.json")), { code: "ENOENT" });
});

test("signatures from another key and mismatched tags are rejected", async (t) => {
  const f = await fixture(t);
  const other = Buffer.from(keyRecord); other[2] = 1;
  const mismatched = Buffer.from(`untrusted comment: fixture\n${other.toString("base64")}\n`).toString("base64");
  assert.match(f.run({ TAURI_UPDATER_PUBLIC_KEY: mismatched }).stderr, /different key/);
  assert.match(f.run({ RELEASE_TAG: "v26.1.2" }).stderr, /tag does not match/);
});

test("payload changes under the same signing key are rejected", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.root, "assets", f.assets[0]), "tampered");
  assert.notEqual(f.run().status, 0);
  await assert.rejects(readFile(join(f.root, "out/latest.json")), { code: "ENOENT" });
});

test("streaming verifier accepts the independent minisign-verify prehashed test vector", async (t) => {
  const { verifyUpdaterPayload } = await import("../scripts/verify-updater-signature.mjs");
  const root = await mkdtemp(join(tmpdir(), "minisign-vector-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "payload");
  await writeFile(path, "test");
  // Public verification vector from minisign-verify's verify_prehashed test.
  const publicKey = Buffer.from("untrusted comment: fixture\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n").toString("base64");
  const signature = Buffer.from("untrusted comment: signature from minisign secret key\nRUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\ntrusted comment: timestamp:1556193335\tfile:test\ny/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==\n").toString("base64");
  await verifyUpdaterPayload(path, publicKey, signature);
  await writeFile(path, "Test");
  await assert.rejects(verifyUpdaterPayload(path, publicKey, signature), /verification failed/);
});
