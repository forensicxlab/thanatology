import assert from "node:assert/strict";
import test from "node:test";
import { verifyMacosBundle, verifyMacosIdentity } from "../scripts/verify-macos-bundle.mjs";

const identity = "Developer ID Application: Example (ABCDEFGHIJ)";
const signed = `Authority=${identity}\nTeamIdentifier=ABCDEFGHIJ\n`;

test("distribution signing rejects ad-hoc and different-team nested libraries", () => {
  verifyMacosIdentity(signed, identity);
  assert.throws(() => verifyMacosIdentity("Signature=adhoc\n", identity));
  assert.throws(() => verifyMacosIdentity(signed.replace("ABCDEFGHIJ", "1234567890"), identity));
  assert.throws(() => verifyMacosIdentity(signed.replace("TeamIdentifier=ABCDEFGHIJ", "TeamIdentifier=1234567890"), identity));
  assert.throws(() => verifyMacosIdentity(signed, ""));
  verifyMacosIdentity("Signature=adhoc\n", "-");
  assert.throws(() => verifyMacosIdentity(signed, "-"));
});

test("a valid outer signature cannot conceal an invalid nested library", () => {
  const checked = [];
  const run = (_command, args) => {
    checked.push(args.at(-1));
    return args.at(-1).endsWith("libftd3xx.dylib")
      ? { status: 1, stderr: "invalid signature" } : { status: 0, stderr: signed };
  };
  assert.throws(() => verifyMacosBundle("/QA.app", identity, run), /libftd3xx/);
  assert.ok(checked.includes("/QA.app/Contents/Frameworks/libftd3xx.dylib"));
});
