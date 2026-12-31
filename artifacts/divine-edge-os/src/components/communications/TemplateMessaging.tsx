import React, { useEffect, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Mail, MessageSquare, Send } from 'lucide-react';

interface CommunicationTemplate {
  id: number;
  name: string;
  channel: 'sms' | 'email';
  category: string;
  subject: string | null;
  body: string;
}

export interface AudienceFilter {
  customerIds?: number[];
  tag?: string;
  serviceId?: number;
  crewId?: number;
  routeId?: number;
  scheduledFrom?: string;
  scheduledTo?: string;
}

export function TemplateSendButton({ audience, label = 'Send template' }: { audience: AudienceFilter; label?: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<CommunicationTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [local, setLocal] = useState<AudienceFilter>(audience);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => { if (open) { setLocal(audience); customFetch<CommunicationTemplate[]>('/api/communication-templates').then(setRows).catch(() => {}); } }, [open]);
  const selected = rows.find(row => String(row.id) === templateId);
  const preview = async () => {
    if (!selected) return;
    const result = await customFetch<{ count: number }>('/api/communication-templates/preview', { method: 'POST', body: JSON.stringify({ channel: selected.channel, audience: local }) });
    setCount(result.count);
  };
  const send = async () => {
    try {
      const result = await customFetch<{ sent: number; failed: number }>(`/api/communication-templates/${templateId}/send`, { method: 'POST', body: JSON.stringify({ audience: local }) });
      toast.success(`Sent ${result.sent}${result.failed ? `, ${result.failed} failed` : ''}`);
      setOpen(false);
    } catch (error) {
      toast.error((error as { data?: { error?: string } })?.data?.error ?? 'Could not send');
    }
  };
  return (
    <>
      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setOpen(true)}><Send className="w-3.5 h-3.5" />{label}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Send a communication template</DialogTitle></DialogHeader>
          <Select value={templateId} onValueChange={setTemplateId}>
            <SelectTrigger><SelectValue placeholder="Choose a template" /></SelectTrigger>
            <SelectContent>{rows.map(row => <SelectItem key={row.id} value={String(row.id)}>{row.channel === 'sms' ? 'SMS' : 'Email'} · {row.name}</SelectItem>)}</SelectContent>
          </Select>
          <div className="grid grid-cols-2 gap-2">
            <Input type="date" value={local.scheduledFrom ?? ''} onChange={e => setLocal(f => ({ ...f, scheduledFrom: e.target.value || undefined }))} title="Customers scheduled from" />
            <Input type="date" value={local.scheduledTo ?? ''} onChange={e => setLocal(f => ({ ...f, scheduledTo: e.target.value || undefined }))} title="Customers scheduled through" />
            <Input placeholder="Tag" value={local.tag ?? ''} onChange={e => setLocal(f => ({ ...f, tag: e.target.value || undefined }))} />
            <Input placeholder="Service id" value={local.serviceId ?? ''} onChange={e => setLocal(f => ({ ...f, serviceId: e.target.value ? Number(e.target.value) : undefined }))} />
            <Input placeholder="Crew id" value={local.crewId ?? ''} onChange={e => setLocal(f => ({ ...f, crewId: e.target.value ? Number(e.target.value) : undefined }))} />
            <Input placeholder="Route id" value={local.routeId ?? ''} onChange={e => setLocal(f => ({ ...f, routeId: e.target.value ? Number(e.target.value) : undefined }))} />
          </div>
          {selected && <p className="text-xs text-muted-foreground flex items-center gap-1">{selected.channel === 'sms' ? <MessageSquare className="w-3 h-3" /> : <Mail className="w-3 h-3" />}{selected.body}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={preview} disabled={!selected}>Preview {count == null ? '' : `(${count})`}</Button>
            <Button onClick={send} disabled={!selected}>Send</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
