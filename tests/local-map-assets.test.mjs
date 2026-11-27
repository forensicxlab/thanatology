import assert from "node:assert/strict";
import test from "node:test";
import { decodeMapAsset } from "../src/maps/localMapAssets.ts";

test("sprite JSON returns named sprite objects rather than one image for every byte", () => {
  const sprite = { "road-șosea": { width: 16, height: 12, x: 0, y: 0, pixelRatio: 2 } };
  const bytes = [...new TextEncoder().encode(JSON.stringify(sprite))];
  const decoded = decodeMapAsset(bytes, "json");
  assert.deepEqual(decoded, sprite);
  assert.equal(Object.keys(decoded).length, 1);
});

test("glyph and image resources are transferable ArrayBuffers with unchanged bytes", () => {
  for (const type of ["arrayBuffer", "image", undefined]) {
    const result = decodeMapAsset([0, 127, 128, 255], type);
    assert.ok(result instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(result)], [0, 127, 128, 255]);
    const transferred = structuredClone(result, { transfer: [result] });
    assert.equal(result.byteLength, 0);
    assert.equal(transferred.byteLength, 4);
  }
});

test("invalid sprite resources fail rather than becoming bogus style images", () => {
  for (const json of ["broken", "null", "[]", '"not a sprite dictionary"']) {
    assert.throws(() => decodeMapAsset([...new TextEncoder().encode(json)], "json"));
  }
  assert.throws(() => decodeMapAsset([255], "json"));
});
