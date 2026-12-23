import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import { Copy, Download, ExternalLink, QrCode } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Channel = 'text' | 'email' | 'postcard' | 'billboard' | 'yard_sign' | 'other';
type Purpose = 'quote' | 'info';
interface QuoteLink {
  id: number;
  code: string;
  name: string;
  channel: Channel;
  channelLabel: string;
  purpose: Purpose;
  formTemplateId: number | null;
  active: boolean;
  openCount: number;
  shortPath: string;
}
interface FormTemplate { id: number; name: string; purpose: 'quote' | 'hiring'; published: boolean }

const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'text', label: 'Text' },
  { id: 'email', label: 'Email' },
  { id: 'postcard', label: 'Postcard' },
  { id: 'billboard', label: 'Billboard' },
  { id: 'yard_sign', label: 'Yard sign' },
  { id: 'other', label: 'Other' },
];

const publicUrl = (path: string) => `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}${path}`;

async function qrPng(url: string) {
  return QRCode.toDataURL(url, { margin: 1, width: 512, errorCorrectionLevel: 'M' });
}

export default function QuoteLinksPanel() {
  const qc = useQueryClient();
  const links = useQuery({
    queryKey: ['quote-links'],
    queryFn: () => customFetch<{ links: QuoteLink[] }>('/api/marketing/quote-links').then((r: { links: QuoteLink[] }) => r.links ?? []),
  });
  const forms = useQuery({
    queryKey: ['website-form-templates'],
    queryFn: () => customFetch<FormTemplate[]>('/api/website-form-templates').catch(() => [] as FormTemplate[]),

  });
  const quoteForms = useMemo(() => (forms.data ?? []).filter(f => f.purpose === 'quote' && f.published), [forms.data]);
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<Channel>('yard_sign');
  const [purpose, setPurpose] = useState<Purpose>('quote');
  const [formTemplateId, setFormTemplateId] = useState('');
  const [qr, setQr] = useState<Record<number, string>>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next: Record<number, string> = {};
      for (const link of links.data ?? []) {
        next[link.id] = await qrPng(publicUrl(link.shortPath));
      }
      if (!cancelled) setQr(next);
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [links.data]);

  const create = useMutation({
    mutationFn: () => customFetch<QuoteLink>('/api/marketing/quote-links', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        channel,
        purpose,
        formTemplateId: purpose === 'info' && formTemplateId ? Number(formTemplateId) : undefined,
      }),
    }),
    onSuccess: () => { setName(''); toast.success('Quote link created'); qc.invalidateQueries({ queryKey: ['quote-links'] }); },
    onError: (e: unknown) => toast.error((e as { data?: { error?: string } })?.data?.error ?? 'Could not create this link'),
  });
  const toggle = useMutation({
    mutationFn: (link: QuoteLink) => customFetch(`/api/marketing/quote-links/${link.id}`, { method: 'PATCH', body: JSON.stringify({ active: !link.active }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['quote-links'] }),
    onError: (e: unknown) => toast.error((e as { data?: { error?: string } })?.data?.error ?? 'Could not update this link'),
  });

  const copy = (text: string, label: string) => navigator.clipboard.writeText(text).then(() => toast.success(`${label} copied`)).catch(() => toast.error('Copy failed'));
  const download = (link: QuoteLink) => {
    const href = qr[link.id];
    if (!href) { toast.error('QR code is still generating'); return; }
    const a = document.createElement('a');
    a.href = href;
    a.download = `${link.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'quote'}-qr.png`;
    a.click();
  };

  return (
    <section className="mt-4 rounded-xl border bg-card p-4 space-y-4" data-testid="panel-quote-links">
      <div>
        <h3 className="text-sm font-semibold flex items-center gap-2"><QrCode className="w-4 h-4 text-primary" /> Quote links and QR codes</h3>
        <p className="text-xs text-muted-foreground mt-1">Create a short link or QR code for texts, email, postcards, billboards, yard signs, and similar outreach. Each one opens the existing quick-quote or information form, and the resulting lead keeps the link name and channel.</p>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        <Input placeholder="Spring yard signs" value={name} onChange={e => setName(e.target.value)} data-testid="input-quote-link-name" />
        <Select value={channel} onValueChange={v => setChannel(v as Channel)}>
          <SelectTrigger data-testid="select-quote-link-channel"><SelectValue /></SelectTrigger>
          <SelectContent>{CHANNELS.map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={purpose} onValueChange={v => setPurpose(v as Purpose)}>
          <SelectTrigger data-testid="select-quote-link-purpose"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="quote">Instant quote</SelectItem>
            <SelectItem value="info">Collect information</SelectItem>
          </SelectContent>
        </Select>
        {purpose === 'info' && (
          <Select value={formTemplateId || 'default'} onValueChange={v => setFormTemplateId(v === 'default' ? '' : v)}>
            <SelectTrigger data-testid="select-quote-link-form"><SelectValue placeholder="Information form" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Website quick-quote form</SelectItem>
              {quoteForms.map(form => <SelectItem key={form.id} value={String(form.id)}>{form.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
      <Button type="button" onClick={() => create.mutate()} disabled={!name.trim() || create.isPending} data-testid="button-create-quote-link">
        {create.isPending ? 'Creating…' : 'Create link and QR'}
      </Button>
      {links.isLoading ? <div className="h-16 rounded-lg bg-muted animate-pulse" />
        : links.isError ? <p className="text-sm text-destructive">Could not load quote links.</p>
          : (links.data ?? []).length === 0 ? <p className="text-xs text-muted-foreground">No tracked links yet. The public page above still works without one.</p>
            : (
              <div className="space-y-3">
                {(links.data ?? []).map(link => {
                  const url = publicUrl(link.shortPath);
                  return (
                    <div key={link.id} className="rounded-lg border p-3 flex flex-col sm:flex-row gap-3" data-testid={`row-quote-link-${link.id}`}>
                      {qr[link.id] ? <img src={qr[link.id]} alt={`QR code for ${link.name}`} className="w-24 h-24 rounded-md border bg-white" data-testid={`img-quote-link-qr-${link.id}`} />
                        : <div className="w-24 h-24 rounded-md border bg-muted" />}
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium">{link.name}</p>
                          <Badge variant="outline">{link.channelLabel}</Badge>
                          <Badge variant="secondary">{link.purpose === 'info' ? 'Collect information' : 'Instant quote'}</Badge>
                          {!link.active && <Badge variant="outline">Off</Badge>}
                          <span className="text-[11px] text-muted-foreground">{link.openCount} opens</span>
                        </div>
                        <div className="flex gap-2">
                          <Input readOnly value={url} className="font-mono text-xs" data-testid={`input-quote-link-url-${link.id}`} />
                          <Button size="icon" variant="outline" aria-label="Copy short link" onClick={() => copy(url, 'Short link')}><Copy className="w-4 h-4" /></Button>
                          <Button size="icon" variant="outline" aria-label="Open" onClick={() => window.open(url, '_blank', 'noopener')}><ExternalLink className="w-4 h-4" /></Button>
                          <Button size="icon" variant="outline" aria-label="Download QR" onClick={() => download(link)} data-testid={`button-download-qr-${link.id}`}><Download className="w-4 h-4" /></Button>
                        </div>
                        <Button size="sm" variant="ghost" onClick={() => toggle.mutate(link)} data-testid={`button-toggle-quote-link-${link.id}`}>{link.active ? 'Turn off' : 'Turn on'}</Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
    </section>
  );
}
