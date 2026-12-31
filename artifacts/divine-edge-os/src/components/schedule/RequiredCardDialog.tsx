import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle, CreditCard } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react';
import { toast } from 'sonner';

export function isRequiredCardError(message: string) {
  return /saved credit card is required/i.test(message);
}

export function RequiredCardDialog({
  open,
  customerId,
  customerName,
  canBypass,
  pending,
  onCancel,
  onBypass,
}: {
  open: boolean;
  customerId: number | null;
  customerName: string;
  canBypass: boolean;
  pending?: boolean;
  onCancel: () => void;
  onBypass: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const sendPaymentLink = async () => {
    if (!customerId) return;
    setSending(true);
    try {
      const result = await customFetch<{ success?: boolean; url?: string; sent?: string[] }>(`/api/customers/${customerId}/send-card-link`, { method: 'POST' });
      if (result.url) setLink(result.url);
      const channels = result.sent?.length ? result.sent.join(' and ') : 'the customer';
      toast.success(`Payment link sent by ${channels}`);
    } catch (error) {
      const url = (error as { data?: { url?: string } })?.data?.url;
      if (url) setLink(url);
      toast.error((error as Error).message || 'Could not send the payment link');
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) { setLink(null); onCancel(); } }}>
      <DialogContent data-testid="dialog-required-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-500" />
            Credit card required
          </DialogTitle>
          <DialogDescription>
            <span className="font-medium">{customerName}</span> needs a valid saved credit card before this job can be scheduled.
            {canBypass
              ? ' You can bypass that requirement and schedule the job, and send a payment link so the customer can save a card on their profile.'
              : ' Ask an admin to bypass the card requirement or collect a card before scheduling.'}
          </DialogDescription>
        </DialogHeader>
        {link && (
          <p className="text-xs break-all rounded-md border bg-muted/40 p-2" data-testid="text-card-payment-link">{link}</p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => { setLink(null); onCancel(); }}>Cancel</Button>
          {customerId && (
            <Button variant="outline" onClick={sendPaymentLink} disabled={sending} data-testid="button-send-card-payment-link">
              <CreditCard className="w-3.5 h-3.5 mr-1.5" />
              {sending ? 'Sending…' : 'Send payment link'}
            </Button>
          )}
          {canBypass && (
            <Button onClick={onBypass} disabled={pending} data-testid="button-bypass-card-requirement">
              {pending ? 'Scheduling…' : 'Bypass and schedule'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
