export interface SignInRequest { requestId: string }

export function trackPendingSignIn(
  ready: Promise<SignInRequest>,
  cancelRequest: (requestId: string) => Promise<boolean>,
) {
  let cancellation: Promise<boolean> | undefined;
  return {
    ready,
    // Setup may still be opening the browser. Wait for its request ID before
    // claiming cancellation, and share cleanup across cancel/unmount handlers.
    cancel: () => cancellation ??= ready.then(
      ({ requestId }) => cancelRequest(requestId),
      () => true, // Failed setup leaves no pending backend request.
    ),
  };
}
