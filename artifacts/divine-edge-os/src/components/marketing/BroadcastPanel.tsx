import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  usePreviewBroadcast, useSendBroadcast, useCancelBroadcast, useUpdateBroadcast,
  useListBroadcasts, getListBroadcastsQueryKey,
  useGetBroadcast, getGetBroadcastQueryKey,
  customFetch,
} from '@workspace/api-client-react';
import { BASE_URL } from '@/lib/apiBaseUrl';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { MessageSquare, Mail, Users, Send, Loader2, Clock, X, Pencil, Check, Copy } from 'lucide-react';
import { format } from 'date-fns';

interface Campaign {
  id: number;
  name: string;
}

const CUSTOMER_TYPES = ['residential', 'commercial', 'hoa'];

type BroadcastAudience = 'customers' | 'active_customers' | 'past_customers' | 'leads' | 'customers_and_leads' | 'prospective';

function isCustomerAudience(audience: BroadcastAudience) {
  return audience === 'customers' || audience === 'active_customers' || audience === 'past_customers';
}

function audienceLabel(audience: BroadcastAudience) {
  if (audience === 'active_customers') return 'active customers';
  if (audience === 'past_customers') return 'past customers';
  if (audience === 'leads') return 'leads';
  if (audience === 'customers_and_leads') return 'customers and leads';
  if (audience === 'prospective') return 'interested people';
  return 'customers';
}

function statusBadgeVariant(status: string) {
  if (status === 'completed') return 'secondary';
  if (status === 'failed') return 'destructive';
  if (status === 'cancelled') return 'outline';
  if (status === 'scheduled') return 'outline';
  return 'outline';
}

function NotInterestedSelector({ campaigns, value, onChange, sourceCampaignId }: {
  campaigns: Campaign[]; value: string; onChange: (v: string) => void; sourceCampaignId?: number | null;
}) {
  const options = campaigns.filter(c => c.id !== sourceCampaignId);
  return (
    <div className="space-y-1.5 rounded-lg border p-3 bg-muted/20">
      <label className="text-sm font-medium">"Not interested right now" destination <span className="text-destructive">*</span></label>
      <Select value={value || 'none'} onValueChange={v => onChange(v === 'none' ? '' : v)}>
        <SelectTrigger title="Campaign that recipients move to when they click Not interested right now"><SelectValue placeholder="Choose a destination campaign" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none" disabled>Choose a destination campaign</SelectItem>
          {options.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
        </SelectContent>
      </Select>
      {options.length === 0 && <p className="text-xs text-destructive">Create another marketing campaign first; it must be different from the campaign you're sending to.</p>}
      <div className="text-xs text-muted-foreground space-y-1 pt-1">
        <p>Every email ends with two buttons:</p>
        <p><strong>Not interested right now</strong> moves the customer to the campaign you pick above and stops this campaign's emails to them. They still get your other emails.</p>
        <p><strong>Unsubscribe</strong> stops all marketing emails to that customer.</p>
      </div>
    </div>
  );
}

export default function BroadcastPanel({ campaigns }: { campaigns: Campaign[] }) {
  const qc = useQueryClient();
  const [channel, setChannel] = useState<'sms' | 'email'>('email');
  const [audience, setAudience] = useState<BroadcastAudience>('customers');
  const [purpose, setPurpose] = useState<'marketing' | 'schedule_change'>('marketing');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tag, setTag] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [customerType, setCustomerType] = useState('');
  const [lastServiceBefore, setLastServiceBefore] = useState('');
  const [lastServiceAfter, setLastServiceAfter] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [allCustomers, setAllCustomers] = useState(false);
  const [sendMode, setSendMode] = useState<'now' | 'later'>('now');
  const [scheduledFor, setScheduledFor] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [estimatedCount, setEstimatedCount] = useState<number | null>(null);
  const [selectedBroadcastId, setSelectedBroadcastId] = useState<number | null>(null);
  const [historyFilter, setHistoryFilter] = useState<string>('all');
  const [editMode, setEditMode] = useState(false);
  const [editBody, setEditBody] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editScheduledFor, setEditScheduledFor] = useState('');
  const [notInterestedId, setNotInterestedId] = useState('');
  const [editNotInterestedId, setEditNotInterestedId] = useState('');
  const [templates, setTemplates] = useState<Array<{ id: number; name: string; channel: 'sms' | 'email'; subject: string | null; body: string }>>([]);
  const [templateName, setTemplateName] = useState('');
  const [loadedTemplateId, setLoadedTemplateId] = useState('');
  const [sourceBroadcastId, setSourceBroadcastId] = useState<number | null>(null);
  const [loadedPhotos, setLoadedPhotos] = useState<Array<{ id: string; caption: string | null }>>([]);
  const loadTemplates = () => customFetch<typeof templates>('/api/broadcast-templates').then(setTemplates).catch(() => {});
  useEffect(() => { loadTemplates(); }, []);

  const filter = {
    ...(allCustomers ? { allCustomers: true } : {
      ...(tag ? { tag } : {}),
      ...(city ? { city } : {}),
      ...(state ? { state } : {}),
      ...(customerType ? { customerType } : {}),
      ...(lastServiceBefore ? { lastServiceBefore } : {}),
      ...(lastServiceAfter ? { lastServiceAfter } : {}),
      ...(campaignId ? { campaignId: parseInt(campaignId, 10) } : {}),
    }),
  };

  const previewMutation = usePreviewBroadcast();
  const sendMutation = useSendBroadcast({
    mutation: {
      onSuccess: (data) => {
        const isScheduled = data.status === 'scheduled';
        const stats = (data as any).stats as { sent?: number; failed?: number } | null;
        if (!isScheduled && stats && (stats.failed ?? 0) > 0 && (stats.sent ?? 0) > 0) {
          toast.warning(`Broadcast partially failed — ${stats.sent} sent, ${stats.failed} failed. Check broadcast history for details.`);
        } else if (!isScheduled && stats && (stats.failed ?? 0) > 0 && (stats.sent ?? 0) === 0) {
          toast.error(`Broadcast failed to send. Check broadcast history for details.`);
        } else if ((data as any).message) {
          toast.success((data as any).message);
        } else {
          toast.success(isScheduled ? 'Broadcast scheduled' : 'Broadcast is sending');
        }
        qc.invalidateQueries({ queryKey: getListBroadcastsQueryKey() });
        setConfirmOpen(false);
        setSubject('');
        setBody('');
        setScheduledFor('');
        setSendMode('now');
        setSourceBroadcastId(null);
        setLoadedPhotos([]);
      },
      onError: (error: unknown) => toast.error(error instanceof Error && error.message ? error.message : 'Failed to send broadcast'),
    },
  });
  const updateMutation = useUpdateBroadcast({
    mutation: {
      onSuccess: (data) => {
        toast.success('Broadcast updated');
        qc.invalidateQueries({ queryKey: getListBroadcastsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetBroadcastQueryKey(data.id) });
        setEditMode(false);
      },
      onError: () => toast.error('Could not update broadcast'),
    },
  });
  const cancelMutation = useCancelBroadcast({
    mutation: {
      onSuccess: () => {
        toast.success('Broadcast cancelled');
        qc.invalidateQueries({ queryKey: getListBroadcastsQueryKey() });
        if (selectedBroadcastId != null) {
          qc.invalidateQueries({ queryKey: getGetBroadcastQueryKey(selectedBroadcastId) });
        }
        setSelectedBroadcastId(null);
      },
      onError: () => toast.error('Could not cancel — broadcast may have already started sending'),
    },
  });

  const { data: history } = useListBroadcasts({ query: { queryKey: getListBroadcastsQueryKey() } });
  const { data: detail } = useGetBroadcast(selectedBroadcastId ?? 0, {
    query: { enabled: selectedBroadcastId != null, queryKey: getGetBroadcastQueryKey(selectedBroadcastId ?? 0) },
  });

  const handlePreview = () => {
    previewMutation.mutate({ data: { channel, filter, audience, purpose } as any }, {
      onSuccess: (data: any) => { if (typeof data?.count === 'number') setEstimatedCount(data.count); },
    });
  };

  const needsNotInterested = channel === 'email' && purpose === 'marketing' && isCustomerAudience(audience) && Boolean(campaignId);

  const handleSendClick = () => {
    if (!body.trim()) { toast.error('Message body is required'); return; }
    if (channel === 'email' && !subject.trim()) { toast.error('Subject is required for email'); return; }
    if (needsNotInterested && !notInterestedId) { toast.error('Choose a "Not interested right now" destination campaign'); return; }
    if (needsNotInterested && notInterestedId === campaignId) { toast.error('Destination campaign must differ from the source campaign'); return; }
    if (sendMode === 'later') {
      if (!scheduledFor) { toast.error('Please pick a date and time to schedule'); return; }
      if (new Date(scheduledFor) <= new Date()) { toast.error('Scheduled time must be in the future'); return; }
    }
    handlePreview();
    setConfirmOpen(true);
  };

  const handleConfirmSend = () => {
    // Close before resetting composer state so the drawer never flashes
    // an immediate-send confirmation after scheduling successfully.
    setConfirmOpen(false);
    const payload = {
      channel,
      subject: channel === 'email' ? subject : undefined,
      ...(needsNotInterested ? { notInterestedCampaignId: parseInt(notInterestedId, 10) } : {}),
      body,
      filter: audience === 'prospective' ? {} : filter,
      audience,
      purpose: isCustomerAudience(audience) ? purpose : 'marketing',
      ...(sendMode === 'later' && scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}),
      ...(sourceBroadcastId ? { sourceBroadcastId } : {}),
    };
    sendMutation.mutate({ data: payload as any });
  };

  // Min datetime for the picker = now + 5 min, formatted for datetime-local input (local time)
  function toDatetimeLocal(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const minDateTime = toDatetimeLocal(new Date(Date.now() + 5 * 60 * 1000));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Composer */}
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Send className="w-4 h-4" /> Compose Broadcast
            </CardTitle>
            <CardDescription>Send a one-time text or email to active customers, past customers, leads, or interested people. Marketing skips anyone who unsubscribed or turned that choice off. A schedule-change notice goes to customers and only needs a phone or email.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2" data-testid="broadcast-audience">
              <label className="space-y-1 text-sm">
                <span className="font-medium">Who receives it</span>
                <select className="w-full rounded-md border bg-background px-2 py-1.5" value={audience} onChange={e => { const next = e.target.value as BroadcastAudience; setAudience(next); if (!isCustomerAudience(next)) setPurpose('marketing'); }} data-testid="select-broadcast-audience">
                  <option value="customers">All customers</option>
                  <option value="active_customers">Active customers</option>
                  <option value="past_customers">Past customers</option>
                  <option value="leads">Leads</option>
                  <option value="customers_and_leads">Customers and leads</option>
                  <option value="prospective">Interested people</option>
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Why</span>
                <select className="w-full rounded-md border bg-background px-2 py-1.5" value={isCustomerAudience(audience) ? purpose : 'marketing'} disabled={!isCustomerAudience(audience)} onChange={e => setPurpose(e.target.value as 'marketing' | 'schedule_change')} data-testid="select-broadcast-purpose">
                  <option value="marketing">Marketing</option>
                  <option value="schedule_change">Schedule change</option>
                </select>
              </label>
            </div>
            <p className="text-xs text-muted-foreground">Schedule-change notices are sent from here or the schedule page. They are not sent when the schedule changes. Technicians cannot send either kind.</p>
            <div className="flex gap-2">
              <Button variant={channel === 'email' ? 'default' : 'outline'} size="sm" className="gap-1.5" onClick={() => setChannel('email')}>
                <Mail className="w-3.5 h-3.5" /> Email
              </Button>
              <Button variant={channel === 'sms' ? 'default' : 'outline'} size="sm" className="gap-1.5" onClick={() => setChannel('sms')}>
                <MessageSquare className="w-3.5 h-3.5" /> SMS
              </Button>
            </div>

            {channel === 'email' && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Subject</label>
                <Input title="Email subject line for this broadcast" placeholder="e.g. Spring lawn care specials" value={subject} onChange={e => setSubject(e.target.value)} />
              </div>
            )}
            {needsNotInterested && (
              <NotInterestedSelector
                campaigns={campaigns}
                value={notInterestedId}
                onChange={setNotInterestedId}
                sourceCampaignId={!allCustomers && campaignId ? parseInt(campaignId, 10) : null}
              />
            )}
            <div className="space-y-2 rounded-md border p-3">
              <label className="text-sm font-medium">Broadcast templates</label>
              <p className="text-xs text-muted-foreground">Load a saved template here. Edit, duplicate, and test templates on Templates in the Growth sidebar.</p>
              <Select value={loadedTemplateId || undefined} onValueChange={id => {
                const template = templates.find(item => String(item.id) === id);
                if (!template) return;
                setLoadedTemplateId(id);
                setChannel(template.channel);
                setSubject(template.subject ?? '');
                setBody(template.body);
              }}>
                <SelectTrigger><SelectValue placeholder="Load a saved template" /></SelectTrigger>
                <SelectContent>
                  {templates.filter(template => template.channel === channel).map(template => <SelectItem key={template.id} value={String(template.id)}>{template.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <div className="flex gap-2">
                <Input placeholder="Save as, e.g. Spring Aeration Promo" value={templateName} onChange={e => setTemplateName(e.target.value)} />
                <Button type="button" variant="outline" onClick={async () => {
                  if (!templateName.trim() || !body.trim()) { toast.error('Name and message are required'); return; }
                  try {
                    await customFetch('/api/broadcast-templates', { method: 'POST', body: JSON.stringify({ name: templateName, channel, subject, body }) });
                    setTemplateName('');
                    toast.success('Broadcast template saved');
                    loadTemplates();
                  } catch { toast.error('Could not save the template'); }
                }}>Save</Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Message</label>
              <Textarea
                rows={5}
                title={`Broadcast message body — use {{name}} to personalize with the customer's first name`}
                placeholder="Use {{customer_first_name}}, {{property_address}}, {{service_name}}, and {{company_name}}."
                value={body}
                onChange={e => setBody(e.target.value)}
              />
            </div>

            <Separator />

            {audience === 'prospective' ? (
              <p className="text-sm text-muted-foreground" data-testid="text-prospective-audience">This goes to interested people who still accept this kind of marketing message and have a phone or email.</p>
            ) : (
            <div className="space-y-3">
            {audience === 'active_customers' && <p className="text-sm text-muted-foreground" data-testid="text-active-audience">This goes only to active customers who still accept this kind of marketing message. Past customers and leads are left out. Unsubscribed people are skipped.</p>}
            {audience === 'past_customers' && <p className="text-sm text-muted-foreground" data-testid="text-past-audience">This goes only to past customers who still accept this kind of marketing message. Active customers and leads are left out. Unsubscribed people are skipped.</p>}
            {audience === 'leads' && <p className="text-sm text-muted-foreground" data-testid="text-leads-audience">This goes only to leads who still accept this kind of marketing message. Customers are left out. Unsubscribed leads are skipped on later sends.</p>}
            {audience === 'customers_and_leads' && <p className="text-sm text-muted-foreground" data-testid="text-both-audience">This goes to customers and leads who still accept this kind of marketing message. Unsubscribed people are skipped on later sends.</p>}
            <div className="space-y-1.5">
              <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Target Segment</label>
              <div className="flex items-center gap-2">
                <input type="checkbox" id="all-customers" checked={allCustomers} onChange={e => setAllCustomers(e.target.checked)} className="accent-primary" />
                <label htmlFor="all-customers" className="text-sm">Send to all {audienceLabel(audience)} (skip filters)</label>
              </div>
            </div>

            {!allCustomers && estimatedCount !== null && (
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                <span className="font-medium text-foreground">{estimatedCount}</span> estimated recipients
              </p>
            )}
            {!allCustomers && (
              <div className="grid grid-cols-2 gap-3">
                <Input title="Filter recipients who have this tag" placeholder="Tag" value={tag} onChange={e => setTag(e.target.value)} />
                <Select value={customerType || 'any'} onValueChange={v => setCustomerType(v === 'any' ? '' : v)}>
                  <SelectTrigger title="Filter recipients by customer type"><SelectValue placeholder="Customer type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any customer type</SelectItem>
                    {CUSTOMER_TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input title="Filter recipients in this city" placeholder="City" value={city} onChange={e => setCity(e.target.value)} />
                <Input title="Filter recipients in this state (2-letter code)" placeholder="State (e.g. TX)" value={state} onChange={e => setState(e.target.value)} maxLength={2} />
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Last service after</label>
                  <Input type="date" title="Only send to customers whose last service was after this date" value={lastServiceAfter} onChange={e => setLastServiceAfter(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Last service before</label>
                  <Input type="date" title="Only send to customers whose last service was before this date" value={lastServiceBefore} onChange={e => setLastServiceBefore(e.target.value)} />
                </div>
                <Select value={campaignId || 'none'} onValueChange={v => setCampaignId(v === 'none' ? '' : v)}>
                  <SelectTrigger className="col-span-2" title="Only send to recipients enrolled in a specific campaign"><SelectValue placeholder="Campaign membership" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Any campaign</SelectItem>
                    {campaigns.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            </div>
            )}

            <Separator />

            {/* Send timing */}
            <div className="space-y-2">
              <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">When to Send</label>
              <div className="flex gap-2">
                <Button
                  variant={sendMode === 'now' ? 'default' : 'outline'}
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setSendMode('now')}
                >
                  <Send className="w-3.5 h-3.5" /> Send now
                </Button>
                <Button
                  variant={sendMode === 'later' ? 'default' : 'outline'}
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setSendMode('later')}
                >
                  <Clock className="w-3.5 h-3.5" /> Schedule for later
                </Button>
              </div>
              {sendMode === 'later' && (
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Send date &amp; time</label>
                  <Input
                    type="datetime-local"
                    min={minDateTime}
                    value={scheduledFor}
                    onChange={e => setScheduledFor(e.target.value)}
                    className="w-full"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2">
              <Button variant="outline" size="sm" onClick={handlePreview} disabled={previewMutation.isPending} className="gap-1.5">
                {previewMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Users className="w-3.5 h-3.5" />}
                Preview Recipients
              </Button>
              <Button title={sendMode === 'later' ? 'Schedule this broadcast for later delivery' : 'Send this broadcast to all matching recipients now'} onClick={handleSendClick} disabled={sendMutation.isPending}>
                {sendMode === 'later' ? 'Schedule Broadcast' : 'Send Broadcast'}
              </Button>
            </div>

            {previewMutation.data && (
              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                <p className="font-medium">{previewMutation.data.count} recipient{previewMutation.data.count === 1 ? '' : 's'} match this segment</p>
                {previewMutation.data.sample.length > 0 && (
                  <p className="text-xs text-muted-foreground mt-1">
                    e.g. {previewMutation.data.sample.slice(0, 5).map(s => s.name).join(', ')}
                    {previewMutation.data.count > 5 ? '…' : ''}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* History */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between pb-3 flex-wrap gap-2">
            <div>
              <CardTitle className="text-base">Send History</CardTitle>
              <CardDescription>Recent broadcasts and their delivery stats.</CardDescription>
            </div>
            <Select value={historyFilter} onValueChange={setHistoryFilter}>
              <SelectTrigger title="Filter broadcast history by status" className="h-7 text-xs w-32">
                <SelectValue placeholder="All" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">All</SelectItem>
                <SelectItem value="draft" className="text-xs">Draft</SelectItem>
                <SelectItem value="completed" className="text-xs">Sent</SelectItem>
                <SelectItem value="scheduled" className="text-xs">Scheduled</SelectItem>
                <SelectItem value="failed" className="text-xs">Failed</SelectItem>
              </SelectContent>
            </Select>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Channel</TableHead>
                  <TableHead className="text-right">Sent</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(() => { const filtered = (history ?? []).filter(b => historyFilter === 'all' || b.status === historyFilter); return filtered.length === 0 ? (
                  <TableRow><TableCell colSpan={3} className="py-8 text-center text-muted-foreground text-sm">{(history ?? []).length === 0 ? 'No broadcasts sent yet.' : 'No broadcasts match this filter.'}</TableCell></TableRow>
                ) : filtered.map(b => (
                  <TableRow key={b.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setSelectedBroadcastId(b.id)}>
                    <TableCell>
                      <div className="flex items-center gap-1.5 text-sm">
                        {b.channel === 'sms' ? <MessageSquare className="w-3.5 h-3.5" /> : <Mail className="w-3.5 h-3.5" />}
                        {b.status === 'draft' ? (b.channel === 'sms' ? 'Text campaign draft' : 'Email campaign draft') : b.recipientCount}
                      </div>
                      <p className="text-xs text-muted-foreground" title={b.status === 'scheduled' && b.scheduledFor ? `Scheduled for ${new Date(b.scheduledFor).toLocaleString()}` : `Created ${new Date(b.createdAt).toLocaleString()}`}>
                        {b.status === 'scheduled' && b.scheduledFor
                          ? <>Scheduled: {format(new Date(b.scheduledFor), 'MMM d, h:mm a')}</>
                          : format(new Date(b.createdAt), 'MMM d, h:mm a')
                        }
                      </p>
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {b.status === 'scheduled' || b.status === 'cancelled' || b.status === 'draft' ? '—' : `${b.stats?.sent ?? 0} / ${b.recipientCount}`}
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant={statusBadgeVariant(b.status)} className="text-xs" title={`Broadcast status: ${b.status}`}>
                        {b.status === 'scheduled' && <Clock className="w-3 h-3 mr-1 inline" />}
                        {b.status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                )); })()}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      {/* Confirm send sheet */}
      <Sheet open={confirmOpen} onOpenChange={setConfirmOpen}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader className="pb-4">
            <SheetTitle>Confirm Broadcast</SheetTitle>
            <SheetDescription>
              {sendMode === 'later' && scheduledFor
                ? `This will be queued and sent at ${format(new Date(scheduledFor), 'MMM d, yyyy h:mm a')}. You can cancel it from the history list before it fires.`
                : 'This will send immediately — it cannot be recalled once sent.'
              }
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              <p><strong>Channel:</strong> {channel.toUpperCase()}</p>
              <p><strong>Recipients:</strong> {previewMutation.data?.count ?? '—'}</p>
              {channel === 'email' && <p><strong>Subject:</strong> {subject}</p>}
              {sendMode === 'later' && scheduledFor && (
                <p><strong>Scheduled for:</strong> {format(new Date(scheduledFor), 'MMM d, yyyy h:mm a')}</p>
              )}
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" title="Cancel and do not send this broadcast" onClick={() => setConfirmOpen(false)}>Cancel</Button>
              <Button onClick={handleConfirmSend} disabled={sendMutation.isPending}>
                {sendMutation.isPending
                  ? (sendMode === 'later' ? 'Scheduling...' : 'Sending...')
                  : sendMode === 'later'
                    ? 'Confirm Schedule'
                    : `Send to ${previewMutation.data?.count ?? 0}`
                }
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Broadcast detail sheet */}
      <Sheet open={selectedBroadcastId != null} onOpenChange={open => {
        if (!open) { setSelectedBroadcastId(null); setEditMode(false); }
      }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          {detail && (
            <>
              <SheetHeader className="pb-4">
                <SheetTitle>{detail.channel === 'sms' ? 'SMS' : 'Email'} Broadcast</SheetTitle>
                <SheetDescription>
                  {detail.status === 'scheduled' && detail.scheduledFor
                    ? `Scheduled to send ${format(new Date(detail.scheduledFor), 'MMM d, yyyy h:mm a')}`
                    : format(new Date(detail.createdAt), 'MMM d, yyyy h:mm a')
                  }
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Badge variant={statusBadgeVariant(detail.status)}>
                    {detail.status === 'scheduled' && <Clock className="w-3 h-3 mr-1 inline" />}
                    {detail.status}
                  </Badge>
                  <div className="flex gap-2">
                    {((['completed', 'failed', 'cancelled', 'draft'] as string[]).includes(detail.status)) && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => {
                          setChannel(detail.channel as 'sms' | 'email');
                          setSubject(detail.subject ?? '');
                          setBody(detail.body ?? '');
                          setSourceBroadcastId(detail.id);
                          setLoadedPhotos(Array.isArray((detail as { photos?: Array<{ id: string; caption: string | null }> }).photos) ? (detail as { photos: Array<{ id: string; caption: string | null }> }).photos : []);
                          setSelectedBroadcastId(null);
                        }}
                        title={detail.status === 'draft' ? 'Load this draft into the composer. Sending still uses receive-texts, receive-emails, and unsubscribe.' : 'Use as template for a new broadcast'}
                      >
                        <Copy className="w-3.5 h-3.5" /> {detail.status === 'draft' ? 'Load draft' : 'Duplicate'}
                      </Button>
                    )}
                    {detail.status === 'scheduled' && !editMode && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => {
                            setEditBody(detail.body ?? '');
                            setEditSubject(detail.subject ?? '');
                            setEditNotInterestedId(detail.notInterestedCampaignId != null ? String(detail.notInterestedCampaignId) : '');
                            setEditScheduledFor(
                              detail.scheduledFor
                                ? toDatetimeLocal(new Date(detail.scheduledFor))
                                : ''
                            );
                            setEditMode(true);
                          }}
                        >
                          <Pencil className="w-3.5 h-3.5" /> Edit
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          title="Cancel this scheduled broadcast — it will not be sent"
                          className="gap-1.5"
                          disabled={cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate({ id: detail.id })}
                        >
                          {cancelMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                          Cancel
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {/* Edit form for scheduled broadcasts */}
                {detail.status === 'scheduled' && editMode ? (
                  <div className="space-y-3 rounded-lg border p-4 bg-muted/20">
                    <p className="text-sm font-medium">Edit Broadcast</p>
                    {detail.channel === 'email' && (
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-muted-foreground">Subject</label>
                        <Input title="Updated email subject line for this broadcast" value={editSubject} onChange={e => setEditSubject(e.target.value)} placeholder="Subject" />
                      </div>
                    )}
                    {detail.channel === 'email' && (
                      <NotInterestedSelector
                        campaigns={campaigns}
                        value={editNotInterestedId}
                        onChange={setEditNotInterestedId}
                        sourceCampaignId={(detail.recipientFilter as { campaignId?: number } | null | undefined)?.campaignId ?? null}
                      />
                    )}
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">Message</label>
                      <Textarea
                        rows={5}
                        title="Updated broadcast message body"
                        value={editBody}
                        onChange={e => setEditBody(e.target.value)}
                        placeholder="Message body"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">Send date &amp; time</label>
                      <Input
                        type="datetime-local"
                        title="Updated date and time to send this broadcast"
                        min={minDateTime}
                        value={editScheduledFor}
                        onChange={e => setEditScheduledFor(e.target.value)}
                      />
                    </div>
                    <div className="flex gap-2 justify-end">
                      <Button variant="outline" size="sm" onClick={() => setEditMode(false)}>
                        Discard
                      </Button>
                      <Button
                        size="sm"
                        className="gap-1.5"
                        disabled={updateMutation.isPending}
                        onClick={() => {
                          if (!editBody.trim()) { toast.error('Message body is required'); return; }
                          if (detail.channel === 'email' && !editNotInterestedId) { toast.error('Choose a "Not interested right now" destination campaign'); return; }
                          const srcId = (detail.recipientFilter as { campaignId?: number } | null | undefined)?.campaignId;
                          if (detail.channel === 'email' && srcId != null && Number(editNotInterestedId) === srcId) { toast.error('Destination campaign must differ from the source campaign'); return; }
                          if (editScheduledFor && new Date(editScheduledFor) <= new Date()) {
                            toast.error('Scheduled time must be in the future'); return;
                          }
                          updateMutation.mutate({
                            id: detail.id,
                            data: {
                              body: editBody,
                              ...(detail.channel === 'email' ? { subject: editSubject, notInterestedCampaignId: parseInt(editNotInterestedId, 10) } : {}),
                              ...(editScheduledFor ? { scheduledFor: new Date(editScheduledFor).toISOString() } : {}),
                            },
                          });
                        }}
                      >
                        {updateMutation.isPending
                          ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          : <Check className="w-3.5 h-3.5" />}
                        Save Changes
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    {detail.status !== 'scheduled' && detail.status !== 'cancelled' && (
                      <>
                        <div className="grid grid-cols-3 gap-3 text-center">
                          <div className="p-3 bg-muted/40 rounded-lg"><p className="text-lg font-bold">{detail.recipientCount}</p><p className="text-xs text-muted-foreground">Targeted</p></div>
                          <div className="p-3 bg-emerald-50 dark:bg-emerald-950/20 rounded-lg"><p className="text-lg font-bold text-emerald-700">{detail.stats?.sent ?? 0}</p><p className="text-xs text-muted-foreground">Sent</p></div>
                          <div className="p-3 bg-red-50 dark:bg-red-950/20 rounded-lg"><p className="text-lg font-bold text-red-600">{detail.stats?.failed ?? 0}</p><p className="text-xs text-muted-foreground">Failed</p></div>
                        </div>
                        {(detail.stats?.failed ?? 0) > 0 && (detail.stats?.sent ?? 0) > 0 && (
                          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
                            <span className="text-amber-500">⚠</span>
                            <span>Broadcast partially failed — {detail.stats!.failed} of {detail.recipientCount} recipients were not reached. Check provider settings or recipient contact info.</span>
                          </div>
                        )}
                        {(detail.stats?.failed ?? 0) > 0 && (detail.stats?.sent ?? 0) === 0 && (
                          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-800 px-3 py-2 text-sm text-red-800 dark:text-red-300">
                            <span>⛔</span>
                            <span>Broadcast failed entirely — no messages were delivered. Check your messaging provider configuration.</span>
                          </div>
                        )}
                      </>
                    )}

                    {detail.status === 'scheduled' && (
                      <div className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
                        <p><strong>Recipients at send time:</strong> {detail.recipientCount} (opt-outs re-checked when sent)</p>
                      </div>
                    )}

                    {(detail as any).message && <p className="text-sm rounded-md border border-amber-200 bg-amber-50 p-2" data-testid="text-broadcast-provider">{(detail as any).message}</p>}
                    {detail.subject && <p className="text-sm"><strong>Subject:</strong> {detail.subject}</p>}
                    <p className="text-sm whitespace-pre-wrap border rounded-lg p-3 bg-muted/20">{detail.body}</p>
                    {Array.isArray((detail as { photos?: Array<{ id: string; caption: string | null }> }).photos) && ((detail as { photos: Array<{ id: string; caption: string | null }> }).photos.length > 0) && (
                      <div className="grid grid-cols-2 gap-2" data-testid="broadcast-photos">
                        {(detail as { photos: Array<{ id: string; caption: string | null }> }).photos.map((photo) => (
                          <img key={photo.id} alt={photo.caption ?? 'Broadcast photo'} src={`${BASE_URL}/api/broadcasts/${detail.id}/photos/${photo.id}`} className="rounded-md border object-cover" />
                        ))}
                      </div>
                    )}
                    {detail.status !== 'draft' && (
                      <p className="text-xs text-muted-foreground">
                        Opened {(detail as { openedCount?: number }).openedCount ?? 0} · Clicked {(detail as { clickedCount?: number }).clickedCount ?? 0} · Replied {(detail as { repliedCount?: number }).repliedCount ?? 0} · Unsubscribed {(detail as { unsubscribedCount?: number }).unsubscribedCount ?? 0}
                      </p>
                    )}

                    {(detail.recipients ?? []).length > 0 && (
                      <div className="rounded-lg border divide-y max-h-64 overflow-y-auto">
                        {(detail.recipients ?? []).map(r => (
                          <div key={r.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                            <span>{r.customerName}</span>
                            <span className="flex items-center gap-2">
                              {typeof (r as { note?: string | null }).note === 'string' && (r as { note?: string }).note?.startsWith('/api/public/outreach-preferences/') && (
                                <a className="text-xs underline" href={`${BASE_URL}${(r as { note: string }).note}`} target="_blank" rel="noreferrer" data-testid={`link-unsubscribe-${r.id}`}>Unsubscribe</a>
                              )}
                              {(r as any).openCount ? <span className="text-xs text-muted-foreground">Opened {(r as any).openCount}×{(r as any).lastOpenedAt ? ` · ${new Date((r as any).lastOpenedAt).toLocaleString()}` : ''}</span> : r.status === 'sent' ? <span className="text-xs text-muted-foreground">Not opened</span> : null}
                              {(r as any).clickCount ? <span className="text-xs text-muted-foreground">Clicked {(r as any).clickCount}×</span> : null}
                              <Badge variant={r.status === 'failed' ? 'destructive' : 'secondary'} className="text-xs">{r.status === 'recorded' ? 'Recorded, not sent' : r.status}</Badge>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
