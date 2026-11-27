// Shared release format: standard Tauri fields plus installer links for the website.
export const repository = "forensicxlab/thanatology";
export const platformExtensions = {
  "darwin-aarch64": ".app.tar.gz",
  "windows-x86_64": "-setup.exe",
  "linux-x86_64": ".AppImage",
};
export const downloadExtensions = { macos: ".dmg", windows: "-setup.exe", appimage: ".AppImage", deb: ".deb" };

export function numericVersion(version) {
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error("Use a numeric application version such as 26.1.1.");
  }
  return version;
}

export function compareVersions(left, right) {
  const a = numericVersion(left).split(".").map(BigInt);
  const b = numericVersion(right).split(".").map(BigInt);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1; }
  return 0;
}

export function validateSignature(signature) {
  // Tauri signatures are base64-encoded minisign text, not URLs or file paths.
  if (typeof signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature.trim())) {
    throw new Error("Missing or malformed updater signature.");
  }
  const lines = Buffer.from(signature.trim(), "base64").toString("utf8").trim().split(/\r?\n/);
  if (lines.length !== 4 || !lines[0].startsWith("untrusted comment:") ||
      !lines[2].startsWith("trusted comment:") || Buffer.from(lines[1], "base64").length !== 74 ||
      Buffer.from(lines[3], "base64").length !== 64) {
    throw new Error("Invalid minisign updater signature.");
  }
  return signature.trim();
}

export function validatePublicKey(pubkey) {
  const lines = Buffer.from(pubkey ?? "", "base64").toString("utf8").trim().split(/\r?\n/);
  if (!pubkey || lines.length !== 2 || !lines[0].startsWith("untrusted comment:") || Buffer.from(lines[1], "base64").length !== 42) {
    throw new Error("Set TAURI_UPDATER_PUBLIC_KEY to the contents of the Tauri .pub file.");
  }
  return Buffer.from(lines[1], "base64");
}

export function validateManifest(manifest) {
  const version = numericVersion(manifest.version);
  if (typeof manifest.notes !== "string" || !manifest.notes.trim()) throw new Error("Release notes are required.");
  if (typeof manifest.pub_date !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(manifest.pub_date) || !Number.isFinite(Date.parse(manifest.pub_date))) {
    throw new Error("A valid RFC 3339 publication date is required.");
  }
  const prefix = `https://github.com/${repository}/releases/download/v${version}/`;
  function asset(entry, extension) {
    if (!entry || typeof entry.url !== "string" || !entry.url.startsWith(prefix)) throw new Error("Assets must use this release's version-specific GitHub URL.");
    const name = entry.url.slice(prefix.length);
    if (!/^[A-Za-z0-9._+-]+$/.test(name) || !name.endsWith(extension)) throw new Error(`Invalid ${extension} download filename.`);
    return name;
  }
  if (JSON.stringify(Object.keys(manifest.platforms ?? {}).sort()) !== JSON.stringify(Object.keys(platformExtensions).sort())) {
    throw new Error("The manifest must contain exactly the three supported updater platforms.");
  }
  for (const [platform, extension] of Object.entries(platformExtensions)) {
    asset(manifest.platforms[platform], extension);
    validateSignature(manifest.platforms[platform].signature);
  }
  for (const [platform, extension] of Object.entries(downloadExtensions)) {
    const entry = manifest.downloads?.[platform];
    if (asset(entry, extension) !== entry.filename) throw new Error("Installer filename does not match its URL.");
  }
  for (const [platform, download] of [["windows-x86_64", "windows"], ["linux-x86_64", "appimage"]]) {
    if (manifest.platforms[platform].url !== manifest.downloads[download].url) throw new Error("Updater and website installer URLs disagree.");
  }
  return manifest;
}
