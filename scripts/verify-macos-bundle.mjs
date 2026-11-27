import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function verifyMacosIdentity(details, identity) {
  const fields = new Set(details.split(/\r?\n/));
  if (identity === "-") {
    if (!fields.has("Signature=adhoc")) throw new Error("Expected an ad-hoc QA signature.");
    return;
  }
  const team = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(identity)?.[1];
  if (!team || fields.has("Signature=adhoc")
    || !fields.has(`Authority=${identity}`) || !fields.has(`TeamIdentifier=${team}`)) {
    throw new Error("App and bundled libraries must use the selected Developer ID authority and team.");
  }
}

export function verifyMacosBundle(app, identity, run = spawnSync) {
  function codesign(args) {
    const result = run("/usr/bin/codesign", args, { encoding: "utf8" });
    if (result.error || result.status !== 0) throw new Error(`macOS signature verification failed: ${args.at(-1)}`);
    return `${result.stdout || ""}\n${result.stderr || ""}`;
  }
  codesign(["--verify", "--deep", "--strict", app]);
  const paths = [app, ...["libftd3xx.dylib", "leechcore_ft601_driver_macos.dylib"]
    .map(name => resolve(app, "Contents/Frameworks", name))];
  for (const path of paths) {
    codesign(["--verify", "--strict", path]);
    verifyMacosIdentity(codesign(["--display", "--verbose=4", path]), identity);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.platform !== "darwin" || process.argv.length !== 3) throw new Error("Usage on macOS: node scripts/verify-macos-bundle.mjs APP_PATH");
    const identity = (process.env.APPLE_SIGNING_IDENTITY || "").trim();
    if (!identity) throw new Error("Select APPLE_SIGNING_IDENTITY explicitly; use '-' only for ad-hoc QA builds.");
    verifyMacosBundle(resolve(process.argv[2]), identity);
    console.log("Verified the app and both nested library signatures with the selected identity.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
