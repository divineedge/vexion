import * as React from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Bell, BellOff } from 'lucide-react';

type PushState = 'checking' | 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on';

const BASE = import.meta.env.BASE_URL;
const SW_URL = `${BASE}staff-push-sw.js`;

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function existingSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration(BASE);
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Ask before sending. Never prompts on page load. */
export function StaffPhoneAlerts() {
  const [state, setState] = React.useState<PushState>('checking');
  const [busy, setBusy] = React.useState(false);
  const [hint, setHint] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    if (!pushSupported()) {
      setState(isIos() && !isStandalone() ? 'needs-install' : 'unsupported');
      return;
    }
    if (Notification.permission === 'denied') {
      setState('denied');
      return;
    }
    try {
      const sub = await existingSubscription();
      setState(sub && Notification.permission === 'granted' ? 'on' : 'off');
    } catch {
      setState('off');
    }
  }, []);

  React.useEffect(() => { void refresh(); }, [refresh]);

  const enable = async () => {
    setHint(null);
    setBusy(true);
    try {
      if (isIos() && !isStandalone()) {
        setState('needs-install');
        setHint('On iPhone and iPad, add this app to the Home Screen, open it from there, then allow notifications.');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'off');
        return;
      }
      const reg = await navigator.serviceWorker.register(SW_URL, { scope: BASE });
      await navigator.serviceWorker.ready;
      const { publicKey } = await customFetch<{ publicKey: string }>('/api/staff-alerts/push-key');
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
      }
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('This browser returned an incomplete subscription.');
      }
      await customFetch('/api/staff-alerts/push-subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }),
      });
      setState('on');
    } catch (error) {
      setHint(error instanceof Error && error.message ? error.message : 'Could not enable phone alerts.');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setHint(null);
    setBusy(true);
    try {
      const sub = await existingSubscription();
      if (sub) {
        await customFetch('/api/staff-alerts/push-subscription', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState('off');
    } catch {
      setHint('Could not turn off phone alerts.');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'checking' || state === 'unsupported') return null;

  return (
    <div className="flex items-center gap-2" data-testid="staff-phone-alerts">
      {state === 'on' ? (
        <Button size="sm" variant="ghost" onClick={disable} disabled={busy} className="gap-1.5" data-testid="button-disable-staff-push">
          <BellOff className="w-3.5 h-3.5" /> Phone alerts on
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={enable} disabled={busy} className="gap-1.5" data-testid="button-enable-staff-push">
          <Bell className="w-3.5 h-3.5" /> Allow phone alerts
        </Button>
      )}
      {(state === 'denied' || state === 'needs-install' || hint) && (
        <p className="max-w-xs text-xs text-muted-foreground" data-testid="staff-phone-alerts-hint">
          {hint
            ?? (state === 'denied'
              ? 'Notifications are blocked. Allow them in the phone or browser settings, then reload.'
              : 'On iPhone and iPad, add this app to the Home Screen, open it from there, then allow notifications.')}
        </p>
      )}
    </div>
  );
}
