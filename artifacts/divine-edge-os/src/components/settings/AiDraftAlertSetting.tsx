import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { STAFF_ALERTS_KEY, type StaffAlertsPayload } from '@/components/layout/StaffAlertPopup';
import { Bell } from 'lucide-react';

export function AiDraftAlertSetting() {
  const queryClient = useQueryClient();
  const alerts = useQuery({
    queryKey: STAFF_ALERTS_KEY,
    queryFn: () => customFetch<StaffAlertsPayload>('/api/staff-alerts'),
  });
  const enabled = alerts.data?.aiDraftAlertPopup !== false;
  const save = useMutation({
    mutationFn: (next: boolean) => customFetch('/api/staff-alerts/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiDraftAlertPopup: next }),
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STAFF_ALERTS_KEY });
    },
  });

  return (
    <Card data-testid="ai-draft-alert-setting">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Bell className="w-5 h-5" /> AI draft alerts</CardTitle>
        <CardDescription>
          Pending AI employee drafts show in the top banner on every page until they are approved or rejected.
          Choose whether the review popup appears for you. The banner still opens the draft when the popup is off.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div>
            <p className="font-medium">Show popup for AI drafts</p>
            <p className="text-sm text-muted-foreground">
              {enabled ? 'A new draft opens a popup with Review, Approve, and Later.' : 'Drafts stay on the top banner. Click it to review.'}
            </p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => save.mutate(checked)}
            data-testid="ai-draft-alert-popup"
          />
        </div>
      </CardContent>
    </Card>
  );
}
