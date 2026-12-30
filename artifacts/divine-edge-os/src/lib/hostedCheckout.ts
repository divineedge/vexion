type CheckoutStart = {
  checkoutUrl?: string | null;
  checkoutToken?: string | null;
  sessionId?: string | null;
};

function loadHelcimPay(): Promise<void> {
  if ((window as unknown as { appendHelcimPayIframe?: unknown }).appendHelcimPayIframe) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://secure.helcim.app/helcim-pay/services/start.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('HelcimPay.js failed to load'));
    document.head.appendChild(script);
  });
}

function helcimPayload(eventMessage: unknown): { data: unknown; hash: unknown; rawDataResponse: string | null } {
  const parsed = typeof eventMessage === 'string'
    ? (() => { try { return JSON.parse(eventMessage) as Record<string, unknown>; } catch { return {}; } })()
    : (eventMessage ?? {}) as Record<string, unknown>;
  const data = parsed.data ?? parsed;
  const rawDataResponse = typeof parsed.data === 'string' ? parsed.data : typeof data === 'string' ? data : JSON.stringify(data);
  return { data, hash: parsed.hash, rawDataResponse };
}

/** Opens a processor-hosted page, or HelcimPay.js, then records the saved token. Staff never type payment details. */
export async function openHostedCheckout(started: CheckoutStart, apiBase: string): Promise<'redirect' | 'saved' | 'none'> {
  if (started.checkoutUrl) {
    window.location.href = started.checkoutUrl;
    return 'redirect';
  }
  if (!started.checkoutToken || !started.sessionId) return 'none';
  await loadHelcimPay();
  const checkoutToken = started.checkoutToken;
  const sessionId = started.sessionId;
  await new Promise<void>((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const payload = event.data as { eventName?: string; eventStatus?: string; eventMessage?: unknown };
      if (payload?.eventName !== `helcim-pay-js-${checkoutToken}`) return;
      if (payload.eventStatus === 'ABORTED') {
        window.removeEventListener('message', onMessage);
        reject(new Error('Payment was cancelled'));
        return;
      }
      if (payload.eventStatus !== 'SUCCESS') return;
      window.removeEventListener('message', onMessage);
      const body = helcimPayload(payload.eventMessage);
      void fetch(`${apiBase}/public/payments/helcim-complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, data: body.data, hash: body.hash, rawDataResponse: body.rawDataResponse }),
      }).then(async (response) => {
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          reject(new Error((err as { error?: string }).error ?? 'Could not save the payment method'));
          return;
        }
        resolve();
      }).catch(reject);
    };
    window.addEventListener('message', onMessage);
    (window as unknown as { appendHelcimPayIframe: (token: string) => void }).appendHelcimPayIframe(checkoutToken);
  });
  return 'saved';
}
