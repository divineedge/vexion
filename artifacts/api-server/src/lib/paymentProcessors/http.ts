export type FetchLike = typeof fetch;

let currentFetch: FetchLike = fetch;

export function setProcessorFetch(next: FetchLike | null): void {
  currentFetch = next ?? fetch;
}

export function processorFetch(): FetchLike {
  return currentFetch;
}

export function mockProcessorsEnabled(): boolean {
  return process.env.PAYMENT_PROCESSOR_MOCK === "1" || process.env.PAYMENT_PROCESSOR_MOCK === "true";
}
