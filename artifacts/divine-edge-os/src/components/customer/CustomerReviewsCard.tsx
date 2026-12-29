import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';

export type CustomerReviewDraft = {
  googleReviewLeft: boolean;
  googleReviewLeftAt: string;
  facebookReviewLeft: boolean;
  facebookReviewLeftAt: string;
  lastReviewRequestSentAt: string;
  lastReviewRequestChannel: string;
};

type CustomerReviews = {
  googleReviewLeft?: boolean;
  googleReviewLeftAt?: string | null;
  facebookReviewLeft?: boolean;
  facebookReviewLeftAt?: string | null;
  lastReviewRequestSentAt?: string | null;
  lastReviewRequestChannel?: string | null;
};

function dateInput(value: string | null | undefined): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return parsed.toISOString().slice(0, 10);
}

function todayInput(): string {
  return new Date().toISOString().slice(0, 10);
}

function toIsoDate(value: string): string | null {
  if (!value) return null;
  const parsed = new Date(`${value}T12:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function channelLabel(value: string | null | undefined): string {
  if (value === 'sms') return 'SMS';
  if (value === 'email') return 'Email';
  if (value === 'both') return 'Email and SMS';
  return 'Not recorded';
}

export function draftFromCustomer(customer: CustomerReviews): CustomerReviewDraft {
  return {
    googleReviewLeft: customer.googleReviewLeft === true,
    googleReviewLeftAt: dateInput(customer.googleReviewLeftAt),
    facebookReviewLeft: customer.facebookReviewLeft === true,
    facebookReviewLeftAt: dateInput(customer.facebookReviewLeftAt),
    lastReviewRequestSentAt: dateInput(customer.lastReviewRequestSentAt),
    lastReviewRequestChannel: customer.lastReviewRequestChannel ?? '',
  };
}

export function CustomerReviewsCard({
  customer,
  canEdit,
  saving,
  onSave,
}: {
  customer: CustomerReviews;
  canEdit: boolean;
  saving: boolean;
  onSave: (draft: CustomerReviewDraft) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => draftFromCustomer(customer));

  useEffect(() => {
    setDraft(draftFromCustomer(customer));
  }, [
    customer.googleReviewLeft,
    customer.googleReviewLeftAt,
    customer.facebookReviewLeft,
    customer.facebookReviewLeftAt,
    customer.lastReviewRequestSentAt,
    customer.lastReviewRequestChannel,
  ]);

  const save = async () => {
    try {
      await onSave(draft);
      toast.success('Reviews saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save reviews');
    }
  };

  return (
    <Card data-testid="customer-reviews-card" className="max-w-3xl">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Star className="w-3.5 h-3.5" /> Reviews
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex items-start gap-2">
            <Checkbox
              id="google-review-left"
              data-testid="google-review-left"
              className="mt-0.5"
              checked={draft.googleReviewLeft}
              disabled={!canEdit}
              onCheckedChange={(checked) => {
                const on = checked === true;
                setDraft((current) => ({
                  ...current,
                  googleReviewLeft: on,
                  googleReviewLeftAt: on ? (current.googleReviewLeftAt || todayInput()) : '',
                }));
              }}
            />
            <div className="space-y-1 flex-1 min-w-0">
              <Label htmlFor="google-review-left" className="text-xs">Google review left</Label>
              <Input
                type="date"
                className="h-8 text-xs"
                data-testid="google-review-left-at"
                value={draft.googleReviewLeftAt}
                disabled={!canEdit || !draft.googleReviewLeft}
                onChange={(event) => setDraft((current) => ({ ...current, googleReviewLeftAt: event.target.value }))}
              />
            </div>
          </div>

          <div className="flex items-start gap-2">
            <Checkbox
              id="facebook-review-left"
              data-testid="facebook-review-left"
              className="mt-0.5"
              checked={draft.facebookReviewLeft}
              disabled={!canEdit}
              onCheckedChange={(checked) => {
                const on = checked === true;
                setDraft((current) => ({
                  ...current,
                  facebookReviewLeft: on,
                  facebookReviewLeftAt: on ? (current.facebookReviewLeftAt || todayInput()) : '',
                }));
              }}
            />
            <div className="space-y-1 flex-1 min-w-0">
              <Label htmlFor="facebook-review-left" className="text-xs">Facebook review left</Label>
              <Input
                type="date"
                className="h-8 text-xs"
                data-testid="facebook-review-left-at"
                value={draft.facebookReviewLeftAt}
                disabled={!canEdit || !draft.facebookReviewLeft}
                onChange={(event) => setDraft((current) => ({ ...current, facebookReviewLeftAt: event.target.value }))}
              />
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="last-review-request-sent" className="text-xs">Last review request sent</Label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input
              id="last-review-request-sent"
              type="date"
              className="h-8 text-xs"
              data-testid="last-review-request-sent-at"
              value={draft.lastReviewRequestSentAt}
              disabled={!canEdit}
              onChange={(event) => setDraft((current) => ({ ...current, lastReviewRequestSentAt: event.target.value }))}
            />
            <Select
              value={draft.lastReviewRequestChannel || 'none'}
              disabled={!canEdit}
              onValueChange={(value) => setDraft((current) => ({
                ...current,
                lastReviewRequestChannel: value === 'none' ? '' : value,
              }))}
            >
              <SelectTrigger className="h-8 text-xs" data-testid="last-review-request-channel" title="Channel used for the last review request">
                <SelectValue placeholder="Channel" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not recorded</SelectItem>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="sms">SMS</SelectItem>
                <SelectItem value="both">Email and SMS</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {!canEdit && (
            <p className="text-xs text-muted-foreground">
              {draft.lastReviewRequestSentAt
                ? `${draft.lastReviewRequestSentAt} · ${channelLabel(draft.lastReviewRequestChannel)}`
                : 'No review request recorded'}
            </p>
          )}
        </div>

        {canEdit && (
          <Button
            type="button"
            size="sm"
            data-testid="customer-reviews-save"
            disabled={saving}
            onClick={() => void save()}
          >
            Save reviews
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export function reviewSavePayload(draft: CustomerReviewDraft) {
  return {
    googleReviewLeft: draft.googleReviewLeft,
    googleReviewLeftAt: draft.googleReviewLeft ? toIsoDate(draft.googleReviewLeftAt) : null,
    facebookReviewLeft: draft.facebookReviewLeft,
    facebookReviewLeftAt: draft.facebookReviewLeft ? toIsoDate(draft.facebookReviewLeftAt) : null,
    lastReviewRequestSentAt: toIsoDate(draft.lastReviewRequestSentAt),
    lastReviewRequestChannel: draft.lastReviewRequestChannel || null,
  };
}
