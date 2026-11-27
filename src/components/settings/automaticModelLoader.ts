import type { AiConfig } from "../../store/aiConfigStore";

// Share only pending automatic requests. Explicit credential-access requests
// bypass this loader, and each consumer remains responsible for stale UI guards.
export function createAutomaticModelLoader<T>(load: (connection: AiConfig) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (connection: AiConfig, connectionRevision: number): Promise<T> => {
    const snapshot = { ...connection };
    const key = JSON.stringify([
      snapshot.provider, snapshot.auth_mode, snapshot.account_id,
      snapshot.endpoint, snapshot.api_key, connectionRevision,
    ]);
    const existing = pending.get(key);
    if (existing) return existing;
    // Deferring the callback also turns synchronous failures into rejections.
    const request: Promise<T> = Promise.resolve().then(() => load(snapshot)).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    pending.set(key, request);
    return request;
  };
}
