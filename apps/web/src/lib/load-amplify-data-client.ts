import type { client as AmplifyDataClient } from "./amplify";

let clientPromise: Promise<typeof AmplifyDataClient> | undefined;

export function loadAmplifyDataClient(): Promise<typeof AmplifyDataClient> {
  if (!clientPromise) {
    clientPromise = import("./amplify")
      .then((module) => module.client)
      .catch((error: unknown) => {
        clientPromise = undefined;
        throw error;
      });
  }
  return clientPromise;
}
