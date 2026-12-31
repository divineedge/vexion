import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { useLocation, useSearch } from 'wouter';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { StaffPhoneAlerts } from './StaffPhoneAlerts';
import { Inbox } from 'lucide-react';

export type StaffAlert = {
  kind: 'portal_message' | 'staff_message' | 'estimate_accepted' | 'information_request' | 'ai_draft' | 'vendor_bill_due';
  source: string;
  sourceId: number | string;
  title: string;
  detail: string;
  href: string;
  createdAt: string;
  handleHint: string;
  draftKind?: string;
};

export type StaffAlertsPayload = {
  alerts: StaffAlert[];
  whiteboardUnread: number;
  aiDraftAlertPopup?: boolean;
};

export const STAFF_ALERTS_KEY = ['staff-alerts'] as const;
const SEEN_KEY = 'staff-alert-banner-seen';
const DRAFT_POPUP_KEY = 'staff-alert-draft-popup-shown';

export function useStaffAlerts() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: STAFF_ALERTS_KEY,
    queryFn: () => customFetch<StaffAlertsPayload>('/api/staff-alerts'),
    enabled: isAuthenticated,
    refetchInterval: 10000,
  });
}

function alertKey(alert: StaffAlert) {
  return `${alert.source}:${alert.sourceId}`;
}

function readSeen(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SEEN_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((value) => typeof value === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeSeen(seen: Set<string>) {
  sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
}

function readDraftPopupShown(): string | null {
  try {
    return sessionStorage.getItem(DRAFT_POPUP_KEY);
  } catch {
    return null;
  }
}

function writeDraftPopupShown(key: string) {
  sessionStorage.setItem(DRAFT_POPUP_KEY, key);
}

export function alertSourceOpened(location: string, search: string, alert: StaffAlert): boolean {
  const [path, query = ''] = alert.href.split('?');
  if (path.startsWith('/portal-inbox/')) {
    return location === path || location.startsWith(`${path}/`);
  }
  if (location !== path && !location.startsWith(`${path}/`)) return false;
  if (!query) return true;
  const want = new URLSearchParams(query);
  const have = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const [key, value] of want) {
    if (key === 'tab') continue;
    if (have.get(key) !== value) return false;
  }
  return true;
}

type StaffAlertUi = {
  bannerAlerts: StaffAlert[];
  popupAlert: StaffAlert | null;
  popupOpen: boolean;
  openPopup: () => void;
  dismissPopup: () => void;
};

const StaffAlertUiContext = createContext<StaffAlertUi | null>(null);

export function StaffAlertUiProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const alertsQuery = useStaffAlerts();
  const alerts = alertsQuery.data?.alerts ?? [];
  const aiDraftAlertPopup = alertsQuery.data?.aiDraftAlertPopup !== false;
  const [seen, setSeen] = useState<Set<string>>(() => (typeof sessionStorage === 'undefined' ? new Set() : readSeen()));
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupDraft, setPopupDraft] = useState(false);

  useEffect(() => {
    const opened = alerts.filter((alert) => alert.source !== 'ai_draft' && alertSourceOpened(location, search, alert));
    if (!opened.length) return;
    setSeen((current) => {
      const next = new Set(current);
      let changed = false;
      for (const alert of opened) {
        const key = alertKey(alert);
        if (!next.has(key)) {
          next.add(key);
          changed = true;
        }
      }
      if (!changed) return current;
      writeSeen(next);
      return next;
    });
    setPopupOpen(false);
    setPopupDraft(false);
  }, [alerts, location, search]);

  const bannerAlerts = useMemo(
    () => alerts.filter((alert) => alert.source === 'ai_draft' || alert.source === 'vendor_bill_due' || !seen.has(alertKey(alert))),
    [alerts, seen],
  );
  const draftAlert = bannerAlerts.find((alert) => alert.source === 'ai_draft') ?? null;
  const popupAlert = popupDraft ? draftAlert : (bannerAlerts[0] ?? null);

  useEffect(() => {
    if (!bannerAlerts.length) {
      setPopupOpen(false);
      setPopupDraft(false);
    }
  }, [bannerAlerts.length]);

  useEffect(() => {
    if (!aiDraftAlertPopup || !draftAlert) return;
    const key = alertKey(draftAlert);
    if (readDraftPopupShown() === key) return;
    writeDraftPopupShown(key);
    setPopupDraft(true);
    setPopupOpen(true);
  }, [aiDraftAlertPopup, draftAlert]);

  const value: StaffAlertUi = {
    bannerAlerts,
    popupAlert: popupOpen ? popupAlert : null,
    popupOpen,
    openPopup: () => {
      if (!aiDraftAlertPopup && draftAlert && bannerAlerts[0]?.source === 'ai_draft') {
        setLocation(draftAlert.href);
        return;
      }
      setPopupDraft(bannerAlerts[0]?.source === 'ai_draft');
      setPopupOpen(true);
    },
    dismissPopup: () => {
      setPopupOpen(false);
      setPopupDraft(false);
    },
  };

  return <StaffAlertUiContext.Provider value={value}>{children}</StaffAlertUiContext.Provider>;
}

function useStaffAlertUi() {
  const value = useContext(StaffAlertUiContext);
  if (!value) throw new Error('Staff alerts need StaffAlertUiProvider');
  return value;
}

export function StaffAlertBanner() {
  const { bannerAlerts, openPopup } = useStaffAlertUi();
  const current = bannerAlerts[0];
  if (!current) return null;

  return (
    <button
      type="button"
      onClick={openPopup}
      className="flex w-full items-center gap-3 border-b border-primary/20 bg-primary/10 px-4 py-2.5 text-left text-sm text-primary hover:bg-primary/15"
      data-testid="staff-alert-banner"
    >
      <Inbox className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-semibold" data-testid="staff-alert-banner-title">
        {current.title}
      </span>
      {bannerAlerts.length > 1 && (
        <span className="shrink-0 text-xs font-medium">{bannerAlerts.length} alerts</span>
      )}
      <span className="shrink-0 text-xs font-medium underline">View</span>
    </button>
  );
}

export function StaffAlertPopup() {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { popupAlert, popupOpen, dismissPopup } = useStaffAlertUi();
  const alertsQuery = useStaffAlerts();
  const alerts = alertsQuery.data?.alerts ?? [];
  const aiDraftAlertPopup = alertsQuery.data?.aiDraftAlertPopup !== false;

  const handle = useMutation({
    mutationFn: (alert: StaffAlert) => customFetch<{ ok: boolean }>('/api/staff-alerts/handle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: alert.source, sourceId: alert.sourceId }),
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STAFF_ALERTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['operations-dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['portal-inbox-threads'] });
    },
  });

  const approveDraft = useMutation({
    mutationFn: (alert: StaffAlert) => customFetch(`/api/ai-employee-drafts/${alert.sourceId}/convert`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STAFF_ALERTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['operations-dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['ai-hub'] });
      void queryClient.invalidateQueries({ queryKey: ['ai-employee-drafts'] });
    },
  });

  const savePopupPref = useMutation({
    mutationFn: (enabled: boolean) => customFetch('/api/staff-alerts/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiDraftAlertPopup: enabled }),
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STAFF_ALERTS_KEY });
    },
  });

  if (!popupOpen || !popupAlert) return null;

  const isDraft = popupAlert.source === 'ai_draft';
  const canMarkHandled = popupAlert.source !== 'portal_request' && popupAlert.source !== 'vendor_bill_due' && !isDraft;

  return (
    <div
      className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/70 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="staff-alert-title"
      data-testid="staff-alert-popup"
    >
      <div className="w-full max-w-lg rounded-lg border bg-background p-6 shadow-lg">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs attention</p>
        <h2 id="staff-alert-title" className="mt-1 text-lg font-semibold" data-testid="staff-alert-title">{popupAlert.title}</h2>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="staff-alert-detail">{popupAlert.detail}</p>
        <p className="mt-3 text-sm">{popupAlert.handleHint}</p>
        {alerts.length > 1 && (
          <p className="mt-2 text-xs text-muted-foreground">{alerts.length} alerts waiting. This one stays until it is handled.</p>
        )}
        {(handle.isError || approveDraft.isError) && (
          <p className="mt-2 text-sm text-destructive">
            {(approveDraft.error as { data?: { error?: string } })?.data?.error
              ?? (handle.error as { data?: { error?: string } })?.data?.error
              ?? 'That alert was not handled.'}
          </p>
        )}
        <div className="mt-4">
          <StaffPhoneAlerts />
        </div>
        {isDraft && (
          <label className="mt-4 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={aiDraftAlertPopup}
              data-testid="staff-alert-draft-popup-setting"
              onChange={(event) => savePopupPref.mutate(event.target.checked)}
            />
            Show this popup for AI drafts
          </label>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            data-testid="staff-alert-dismiss"
            onClick={dismissPopup}
          >
            {isDraft ? 'Later' : 'Dismiss'}
          </Button>
          <Button
            variant="outline"
            data-testid="staff-alert-open"
            onClick={() => {
              dismissPopup();
              setLocation(popupAlert.href);
            }}
          >
            {isDraft ? (popupAlert.draftKind === 'property_measurement' ? 'Review measurements' : 'Review') : 'Open'}
          </Button>
          {isDraft && (
            <Button
              data-testid="staff-alert-approve"
              disabled={approveDraft.isPending}
              onClick={() => approveDraft.mutate(popupAlert)}
            >
              {approveDraft.isPending ? 'Saving…' : 'Approve'}
            </Button>
          )}
          {canMarkHandled && (
            <Button
              data-testid="staff-alert-handle"
              disabled={handle.isPending}
              onClick={() => handle.mutate(popupAlert)}
            >
              {handle.isPending ? 'Saving…' : 'Handled'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
