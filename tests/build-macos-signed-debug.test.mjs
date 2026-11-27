import assert from "node:assert/strict";
import test from "node:test";
import { buildSignedDebug, selectSigningIdentity, verifySigningIdentity } from "../scripts/build-macos-signed-debug.mjs";

const name = "Developer ID Application: Example Developer (ABCDEFGHIJ)";
const listing = `  1) ${"A".repeat(40)} "${name}"\n     1 valid identities found`;
const details = `Identifier=com.thanatology.app\nAuthority=${name}\nTeamIdentifier=ABCDEFGHIJ\ndesignated => identifier "com.thanatology.app" and anchor apple generic and certificate leaf[subject.OU] = "ABCDEFGHIJ"`;
const identity = { name, team: "ABCDEFGHIJ" };

test("requires an exact, unambiguous valid installed identity", () => {
  assert.deepEqual(selectSigningIdentity(name, listing), identity);
  assert.throws(() => selectSigningIdentity("-", listing), /Ad-hoc/);
  assert.throws(() => selectSigningIdentity(name, "0 valid identities found"), /found 0/);
  assert.throws(() => selectSigningIdentity(name, `${listing}\n${listing}`), /found 2/);
  assert.throws(() => selectSigningIdentity(name, listing.replace(name, `${name} extra`)), /found 0/);
});

test("missing, failed, or ambiguous identity stops before build", () => {
  for (const [requested, result, expectedCalls] of [
    [undefined, { status: 0, stdout: listing }, 0],
    ["-", { status: 0, stdout: listing }, 0],
    [name, { status: 1, stdout: listing }, 1],
    [name, { status: 0, stdout: "0 valid identities found" }, 1],
    [name, { status: 0, stdout: `${listing}\n${listing}` }, 1],
  ]) {
    const calls = [];
    assert.throws(() => buildSignedDebug({
      platform: "darwin", arch: "arm64", env: { APPLE_SIGNING_IDENTITY: requested },
      run: (command, args) => { calls.push([command, args]); return result; },
    }));
    assert.equal(calls.length, expectedCalls);
    assert.ok(calls.every(([command]) => command === "/usr/bin/security"));
  }
});

test("build is isolated, suppresses import/notarization, and verifies before success", () => {
  const calls = [];
  const env = {
    APPLE_SIGNING_IDENTITY: name, APPLE_CERTIFICATE: "synthetic-certificate",
    APPLE_CERTIFICATE_PASSWORD: "synthetic-password", APPLE_ID: "synthetic-id",
    APPLE_API_KEY: "synthetic-api-key", APPLE_API_ISSUER: "synthetic-issuer",
    TAURI_SIGNING_PRIVATE_KEY: "synthetic-updater-key", TAURI_CONFIG: "{}",
    CARGO_TARGET_DIR: "/some/other/build", PATH: "/usr/bin",
  };
  const result = buildSignedDebug({
    platform: "darwin", arch: "arm64", env, root: "/synthetic/project",
    run: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, stdout: calls.length === 1 ? listing : args.includes("--display") ? details : "" };
    },
  });
  assert.equal(calls.length, 10);
  assert.equal(calls[0].command, "/usr/bin/security");
  assert.ok(calls[1].args.includes("--debug"));
  assert.deepEqual(calls[2].args.slice(0, 3), ["--display", "--verbose=4", "-r-"]);
  assert.equal(calls.filter(call => call.args.includes("--deep")).length, 1);
  assert.ok(calls.some(call => call.args.includes("--display")
    && call.args.at(-1).endsWith("/Contents/Frameworks/leechcore_ft601_driver_macos.dylib")));
  for (const { options } of calls) {
    assert.equal(options.env.APPLE_SIGNING_IDENTITY, name);
    assert.equal(options.env.PATH, "/usr/bin");
    assert.equal(options.env.CARGO_TARGET_DIR, "/synthetic/project/src-tauri/target/signed-debug");
    assert.equal(options.env.TAURI_CONFIG, undefined);
    assert.equal(options.env.TAURI_SIGNING_PRIVATE_KEY, undefined);
    assert.deepEqual(Object.keys(options.env).filter((key) => key.startsWith("APPLE_")), ["APPLE_SIGNING_IDENTITY"]);
  }
  const config = JSON.parse(calls[1].args[calls[1].args.indexOf("--config") + 1]);
  assert.equal(config.bundle.createUpdaterArtifacts, false);
  assert.equal(config.bundle.macOS.signingIdentity, name);
  assert.equal(result.app, "/synthetic/project/src-tauri/target/signed-debug/aarch64-apple-darwin/debug/bundle/macos/thanatology.app");
  assert.equal(env.APPLE_CERTIFICATE, "synthetic-certificate");
});

test("failed build or signature verification cannot report success", () => {
  for (const failAt of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    let calls = 0;
    assert.throws(() => buildSignedDebug({
      platform: "darwin", arch: "arm64", env: { APPLE_SIGNING_IDENTITY: name },
      run: (_command, args) => {
        calls += 1;
        return { status: calls === failAt ? 1 : 0, stdout: calls === 1 ? listing : args.includes("--display") ? details : "" };
      },
    }), /failed/);
    assert.equal(calls, failAt);
  }
});

test("rejects wrong team, authority, bundle identity, or unstable designated requirement", () => {
  verifySigningIdentity(details, identity);
  for (const changed of [
    details.replace("TeamIdentifier=ABCDEFGHIJ", "TeamIdentifier=OTHERTEAM1"),
    details.replace(`Authority=${name}`, "Signature=adhoc"),
    details.replace("Identifier=com.thanatology.app", "Identifier=other.app"),
    details.replace("designated =>", "missing =>"),
    details.replace("anchor apple generic", "cdhash H\"001122\""),
  ]) assert.throws(() => verifySigningIdentity(changed, identity));
});

test("designated requirement must bind the expected team, including unquoted codesign output", () => {
  const teamClause = 'certificate leaf[subject.OU] = "ABCDEFGHIJ"';
  verifySigningIdentity(details.replace(teamClause, "certificate leaf[subject.OU] = ABCDEFGHIJ"), identity);
  for (const changed of [
    details.replace(` and ${teamClause}`, ""),
    details.replace(teamClause, 'certificate leaf[subject.OU] = "OTHERTEAM1"'),
    `${details} or true`,
    details.replace(teamClause, `not ${teamClause}`),
  ]) assert.throws(() => verifySigningIdentity(changed, identity), /designated requirement/);
});

test("unsupported hosts fail before any external command", () => {
  for (const [platform, arch] of [["linux", "arm64"], ["darwin", "x64"]]) {
    assert.throws(() => buildSignedDebug({ platform, arch, run: () => assert.fail("unexpected command") }), /Apple Silicon/);
  }
});
