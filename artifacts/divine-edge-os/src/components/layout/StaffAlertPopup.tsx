import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { useLocation } from 'wouter';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { StaffPhoneAlerts } from './StaffPhoneAlerts';

export type StaffAlert = {
  kind: 'portal_message' | 'staff_message' | 'estimate_accepted' | 'information_request';
  source: string;
  sourceId: number;
  title: string;
  detail: string;
  href: string;
  createdAt: string;
  handleHint: string;
};

export type StaffAlertsPayload = {
  alerts: StaffAlert[];
  whiteboardUnread: number;
};

export const STAFF_ALERTS_KEY = ['staff-alerts'] as const;

export function useStaffAlerts() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: STAFF_ALERTS_KEY,
    queryFn: () => customFetch<StaffAlertsPayload>('/api/staff-alerts'),
    enabled: isAuthenticated,
    refetchInterval: 10000,
  });
}

export function StaffAlertPopup() {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const alertsQuery = useStaffAlerts();
  const alerts = alertsQuery.data?.alerts ?? [];
  const current = alerts[0];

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

  if (!current) return null;

  const canMarkHandled = current.source !== 'portal_request';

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
        <h2 id="staff-alert-title" className="mt-1 text-lg font-semibold" data-testid="staff-alert-title">{current.title}</h2>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="staff-alert-detail">{current.detail}</p>
        <p className="mt-3 text-sm">{current.handleHint}</p>
        {alerts.length > 1 && (
          <p className="mt-2 text-xs text-muted-foreground">{alerts.length} alerts waiting. This one stays until it is handled.</p>
        )}
        {handle.isError && (
          <p className="mt-2 text-sm text-destructive">
            {(handle.error as { data?: { error?: string } })?.data?.error ?? 'That alert was not handled.'}
          </p>
        )}
        <div className="mt-4">
          <StaffPhoneAlerts />
        </div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            data-testid="staff-alert-open"
            onClick={() => setLocation(current.href)}
          >
            Open
          </Button>
          {canMarkHandled && (
            <Button
              data-testid="staff-alert-handle"
              disabled={handle.isPending}
              onClick={() => handle.mutate(current)}
            >
              {handle.isPending ? 'Saving…' : 'Handled'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
