import { useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Send } from 'lucide-react';

/** A person sends this. Changing the schedule does not send it. */
export function ScheduleNoticeButton() {
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<'email' | 'sms'>('email');
  const [subject, setSubject] = useState('Schedule change');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  async function send() {
    if (!body.trim()) { toast.error('Write the notice first'); return; }
    setBusy(true);
    try {
      const result = await customFetch<{ message?: string | null; providerState?: string }>('/api/broadcasts/send', {
        method: 'POST',
        body: JSON.stringify({ channel, subject, body, purpose: 'schedule_change', audience: 'customers', filter: { allCustomers: true } }),
      });
      toast.success(result.message || 'Schedule notice recorded');
      setOpen(false);
      setBody('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The notice was not sent');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="outline" size="sm" className="h-8 text-xs px-3 gap-1.5" onClick={() => setOpen(true)} data-testid="button-schedule-notice">
        <Send className="w-3.5 h-3.5" /> Schedule notice
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="dialog-schedule-notice">
          <DialogHeader>
            <DialogTitle>Send a schedule-change notice</DialogTitle>
            <DialogDescription>This goes to customers who already have a phone or email. It is not sent when the schedule changes. Marketing opt-outs do not apply. Technicians cannot send it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex gap-2">
              <Button size="sm" variant={channel === 'email' ? 'default' : 'outline'} onClick={() => setChannel('email')}>Email</Button>
              <Button size="sm" variant={channel === 'sms' ? 'default' : 'outline'} onClick={() => setChannel('sms')}>Text</Button>
            </div>
            {channel === 'email' && <Input value={subject} onChange={e => setSubject(e.target.value)} aria-label="Subject" />}
            <Textarea value={body} onChange={e => setBody(e.target.value)} rows={4} placeholder="What changed on the schedule" data-testid="input-schedule-notice" />
            <Button onClick={() => void send()} disabled={busy} data-testid="button-send-schedule-notice">{busy ? 'Sending…' : 'Send notice'}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
