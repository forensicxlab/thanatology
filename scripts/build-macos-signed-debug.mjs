import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyMacosBundle } from "./verify-macos-bundle.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundleIdentifier = "com.thanatology.app";
const target = "aarch64-apple-darwin";

export function selectSigningIdentity(requested, listing) {
  const name = (requested || "").trim();
  const match = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(name);
  if (!match) {
    throw new Error("Set APPLE_SIGNING_IDENTITY to the full name of an installed Developer ID Application certificate. Ad-hoc signing is not supported by this command.");
  }
  const identities = [...listing.matchAll(/^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"\r\n]+)"\s*$/gm)]
    .filter((entry) => entry[2] === name);
  if (identities.length !== 1) {
    throw new Error(`The requested signing identity must match exactly one valid installed certificate; found ${identities.length}. No build was started.`);
  }
  return { name, team: match[1] };
}

export function verifySigningIdentity(details, identity) {
  const fields = new Set(details.split(/\r?\n/));
  if (!fields.has(`Identifier=${bundleIdentifier}`)
    || !fields.has(`TeamIdentifier=${identity.team}`)
    || !fields.has(`Authority=${identity.name}`)
    || fields.has("Signature=adhoc")) {
    throw new Error("The built app does not have the expected bundle identifier, Developer ID authority, and team. Do not use this artifact for the Keychain validation.");
  }
  const requirement = /^designated => (.+)$/m.exec(details)?.[1];
  // A team mentioned inside an alternative or negated expression does not bind
  // the app's identity. Accept the ordinary conjunctive Apple-generated form.
  const bindsTeam = requirement?.split(/\s+and\s+/).some((clause) => {
    const team = /^certificate leaf\[subject\.OU\]\s*=\s*(?:"([A-Z0-9]{10})"|([A-Z0-9]{10}))$/.exec(clause.trim());
    return team && (team[1] || team[2]) === identity.team;
  });
  if (!requirement
    || !requirement.includes(`identifier "${bundleIdentifier}"`)
    || !requirement.includes("anchor apple generic")
    || !bindsTeam
    || /\b(?:cdhash|or|not)\b|!/.test(requirement)) {
    throw new Error("The built app does not have the expected certificate-based designated requirement. Do not use this artifact for the Keychain validation.");
  }
}

export function buildSignedDebug({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  run = spawnSync,
  root = repositoryRoot,
} = {}) {
  if (platform !== "darwin" || arch !== "arm64") {
    throw new Error("This command supports Apple Silicon macOS, matching the currently packaged native resources.");
  }
  // Reject a missing/invalid setting before even querying public certificate metadata.
  const requested = (env.APPLE_SIGNING_IDENTITY || "").trim();
  if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(requested)) {
    selectSigningIdentity(requested, "");
  }
  const buildEnv = { ...env };
  for (const key of Object.keys(buildEnv)) {
    if (key.startsWith("APPLE_") || key.startsWith("TAURI_SIGNING_")) delete buildEnv[key];
  }
  delete buildEnv.TAURI_CONFIG;
  buildEnv.APPLE_SIGNING_IDENTITY = requested;
  buildEnv.CARGO_TARGET_DIR = resolve(root, "src-tauri/target/signed-debug");

  function execute(label, command, args, stdio = "pipe") {
    const result = run(command, args, { cwd: root, env: buildEnv, encoding: "utf8", stdio });
    if (result.error || result.status !== 0) {
      throw new Error(`${label} failed${result.signal ? ` (${result.signal})` : ""}. No verified artifact is available from this run.`);
    }
    return `${result.stdout || ""}\n${result.stderr || ""}`;
  }

  const listing = execute("Signing identity lookup", "/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]);
  const identity = selectSigningIdentity(requested, listing);
  const config = {
    identifier: bundleIdentifier,
    productName: "thanatology",
    bundle: { createUpdaterArtifacts: false, macOS: { signingIdentity: identity.name } },
  };
  execute("Signed debug build", process.execPath, [
    resolve(root, "node_modules/@tauri-apps/cli/tauri.js"),
    "build", "--debug", "--target", target, "--bundles", "app",
    "--config", JSON.stringify(config), "--", "--locked",
  ], "inherit");

  const app = resolve(buildEnv.CARGO_TARGET_DIR, target, "debug/bundle/macos/thanatology.app");
  const details = execute("App identity inspection", "/usr/bin/codesign", ["--display", "--verbose=4", "-r-", app]);
  verifySigningIdentity(details, identity);
  verifyMacosBundle(app, identity.name, (command, args, options) => run(command, args, {
    ...options, cwd: root, env: buildEnv,
  }));
  return { app, team: identity.team, identifier: bundleIdentifier };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error("This command accepts no arguments; select the certificate with APPLE_SIGNING_IDENTITY.");
    const result = buildSignedDebug();
    console.log(`Verified local debug app: ${result.app}\nIdentifier: ${result.identifier}\nTeam: ${result.team}\nThe app was not launched or notarized. Keychain access can still require initial approval.`);
  } catch (error) {
    console.error(`Signed debug build: ${error.message}`);
    process.exitCode = 1;
  }
}
