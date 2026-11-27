import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { validatePublicKey, validateSignature } from "./updater-manifest.mjs";

/** Verify the prehashed minisign format emitted by Tauri's updater signer. */
export async function verifyUpdaterPayload(path, encodedKey, encodedSignature) {
  const keyRecord = validatePublicKey(encodedKey);
  const lines = Buffer.from(validateSignature(encodedSignature), "base64").toString("utf8").trim().split(/\r?\n/);
  const signatureRecord = Buffer.from(lines[1], "base64");
  if (keyRecord.subarray(0, 2).toString() !== "Ed" || signatureRecord.subarray(0, 2).toString() !== "ED") {
    throw new Error("Unsupported updater signature algorithm.");
  }
  if (!signatureRecord.subarray(2, 10).equals(keyRecord.subarray(2, 10))) {
    throw new Error("A release signature was made with a different key.");
  }
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), keyRecord.subarray(10)]),
    format: "der", type: "spki",
  });
  const hash = createHash("blake2b512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const signature = signatureRecord.subarray(10);
  const globalMessage = Buffer.concat([signature, Buffer.from(lines[2].slice("trusted comment: ".length))]);
  if (!verify(null, hash.digest(), key, signature) ||
      !verify(null, globalMessage, key, Buffer.from(lines[3], "base64"))) {
    throw new Error("Updater payload or trusted comment signature verification failed.");
  }
}
