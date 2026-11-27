/** Match MapLibre's custom-protocol response contract, not the Rust IPC encoding. */
export function decodeMapAsset(
  bytes: readonly number[],
  responseType?: string,
): ArrayBuffer | Record<string, unknown> {
  const data = Uint8Array.from(bytes);
  if (responseType !== "json") return data.buffer;

  const decoded: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new Error("Local map JSON asset must contain an object.");
  }
  return decoded as Record<string, unknown>;
}
