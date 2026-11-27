import { verifyUpdaterPayload } from "./verify-updater-signature.mjs";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { downloadExtensions, numericVersion, platformExtensions, repository, validateManifest } from "./updater-manifest.mjs";

const [artifacts, destination, notesFile] = process.argv.slice(2);
if (!artifacts || !destination || !notesFile) throw new Error("Usage: node scripts/assemble-updater-release.mjs <artifacts> <output> <release-notes.md>");
const { version } = JSON.parse(await readFile("package.json", "utf8"));
numericVersion(version);
if (process.env.RELEASE_TAG !== `v${version}`) throw new Error("Release tag does not match the application version.");
async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => entry.isDirectory()
    ? walk(join(directory, entry.name)) : [join(directory, entry.name)]))).flat();
}
const files = await walk(resolve(artifacts));
const selected = new Set();
async function select(extension) {
  const matches = files.filter((file) => file.endsWith(extension));
  if (matches.length !== 1) throw new Error(`Expected one ${extension} asset, found ${matches.length}.`);
  const path = matches[0];
  if ((await stat(path)).size === 0) throw new Error(`Empty release asset: ${path}`);
  selected.add(path);
  return { path, filename: basename(path), url: `https://github.com/${repository}/releases/download/v${version}/${basename(path)}` };
}
const platforms = {};
for (const [platform, extension] of Object.entries(platformExtensions)) {
  const item = await select(extension);
  const signaturePath = `${item.path}.sig`;
  platforms[platform] = { url: item.url, signature: (await readFile(signaturePath, "utf8")).trim() };
  selected.add(signaturePath);
  await verifyUpdaterPayload(item.path, process.env.TAURI_UPDATER_PUBLIC_KEY?.trim(), platforms[platform].signature);
}
const downloads = {};
for (const [platform, extension] of Object.entries(downloadExtensions)) {
  const { filename, url } = await select(extension);
  if (!filename.includes(version)) throw new Error(`Installer does not match version ${version}: ${filename}`);
  downloads[platform] = { filename, url };
}
const manifest = validateManifest({ version, notes: (await readFile(notesFile, "utf8")).trim(),
  pub_date: new Date().toISOString(), platforms, downloads });
await mkdir(destination, { recursive: true });
for (const file of selected) await copyFile(file, join(destination, basename(file)));
await writeFile(join(destination, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`Assembled ${selected.size} assets and a complete update manifest for ${version}.`);
