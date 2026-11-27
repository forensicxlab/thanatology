import { readFile, writeFile } from "node:fs/promises";
import { numericVersion, validatePublicKey } from "./updater-manifest.mjs";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const cargo = await readFile("src-tauri/Cargo.toml", "utf8");
const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const version = numericVersion(pkg.version);
if (config.version !== version || cargoVersion !== version || process.env.RELEASE_TAG !== `v${version}`) {
  throw new Error("The release tag, package.json, Cargo.toml and tauri.conf.json versions must match.");
}
const pubkey = process.env.TAURI_UPDATER_PUBLIC_KEY?.trim();
validatePublicKey(pubkey);
if (!process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) throw new Error("TAURI_SIGNING_PRIVATE_KEY is not configured.");
await writeFile("src-tauri/tauri.updater.conf.json", JSON.stringify({
  bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey } },
}, null, 2) + "\n");
console.log(`Prepared signed updater build ${version}.`);
