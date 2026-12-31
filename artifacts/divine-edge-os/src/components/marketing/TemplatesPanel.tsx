import React, { useEffect, useMemo, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { toast } from 'sonner';
import { Copy, Mail, MessageSquare, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';

const CATEGORIES = [
  ['quick_reply', 'Quick customer replies'],
  ['appointment_reminder', 'Appointment reminders'],
  ['delay_notice', 'Delay notices'],
  ['pre_service', 'Pre-service instructions'],
  ['follow_up', 'Follow-ups'],
] as const;

type Kind = 'broadcast' | 'communication';
type Channel = 'sms' | 'email';

interface BroadcastTemplate {
  id: number;
  name: string;
  channel: Channel;
  subject: string | null;
  body: string;
}

interface CommunicationTemplate extends BroadcastTemplate {
  category: string;
}

interface EditorState {
  kind: Kind;
  id: number | null;
  name: string;
  channel: Channel;
  category: string;
  subject: string;
  body: string;
}

const blankEditor = (kind: Kind): EditorState => ({
  kind,
  id: null,
  name: '',
  channel: 'email',
  category: 'quick_reply',
  subject: '',
  body: '',
});

function errorMessage(error: unknown, fallback: string) {
  return (error as { data?: { error?: string } })?.data?.error
    ?? (error instanceof Error && error.message ? error.message : fallback);
}

export default function TemplatesPanel() {
  const { canManageOffice, user } = useAuth();
  const [broadcast, setBroadcast] = useState<BroadcastTemplate[]>([]);
  const [communication, setCommunication] = useState<CommunicationTemplate[]>([]);
  const [kindFilter, setKindFilter] = useState<'all' | Kind>('all');
  const [channelFilter, setChannelFilter] = useState<'all' | Channel>('all');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [testTo, setTestTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testPreview, setTestPreview] = useState<{ subject: string | null; body: string; to: string; devOnly: boolean } | null>(null);

  const load = async () => {
    const [nextBroadcast, nextCommunication] = await Promise.all([
      customFetch<BroadcastTemplate[]>('/api/broadcast-templates').catch(() => [] as BroadcastTemplate[]),
      customFetch<CommunicationTemplate[]>('/api/communication-templates').catch(() => [] as CommunicationTemplate[]),
    ]);
    setBroadcast(nextBroadcast);
    setCommunication(nextCommunication);
  };

  useEffect(() => { void load(); }, []);

  const rows = useMemo(() => {
    const combined = [
      ...broadcast.map(row => ({ ...row, kind: 'broadcast' as const, category: null as string | null })),
      ...communication.map(row => ({ ...row, kind: 'communication' as const })),
    ];
    return combined.filter(row => (kindFilter === 'all' || row.kind === kindFilter) && (channelFilter === 'all' || row.channel === channelFilter));
  }, [broadcast, communication, kindFilter, channelFilter]);

  const openCreate = (kind: Kind) => {
    setEditor(blankEditor(kind));
    setTestTo(user?.email ?? '');
    setTestPreview(null);
  };

  const openEdit = (row: { kind: Kind; id: number; name: string; channel: Channel; category: string | null; subject: string | null; body: string }) => {
    setEditor({
      kind: row.kind,
      id: row.id,
      name: row.name,
      channel: row.channel,
      category: row.category ?? 'quick_reply',
      subject: row.subject ?? '',
      body: row.body,
    });
    setTestTo(row.channel === 'email' ? (user?.email ?? '') : '');
    setTestPreview(null);
  };

  const save = async () => {
    if (!editor) return;
    if (!editor.name.trim() || !editor.body.trim()) { toast.error('Name and message are required'); return; }
    if (editor.channel === 'email' && !editor.subject.trim()) { toast.error('Subject is required for email'); return; }
    setSaving(true);
    try {
      const payload = editor.kind === 'broadcast'
        ? { name: editor.name, channel: editor.channel, subject: editor.subject, body: editor.body }
        : { name: editor.name, channel: editor.channel, category: editor.category, subject: editor.subject, body: editor.body };
      const path = editor.kind === 'broadcast' ? '/api/broadcast-templates' : '/api/communication-templates';
      if (editor.id == null) {
        await customFetch(path, { method: 'POST', body: JSON.stringify(payload) });
        toast.success('Template saved');
      } else {
        await customFetch(`${path}/${editor.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast.success('Template updated');
      }
      setEditor(null);
      await load();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not save the template'));
    } finally {
      setSaving(false);
    }
  };

  const duplicate = async (kind: Kind, id: number) => {
    try {
      const path = kind === 'broadcast' ? `/api/broadcast-templates/${id}/duplicate` : `/api/communication-templates/${id}/duplicate`;
      await customFetch(path, { method: 'POST' });
      toast.success('Template duplicated');
      await load();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not duplicate the template'));
    }
  };

  const remove = async (kind: Kind, id: number) => {
    try {
      const path = kind === 'broadcast' ? `/api/broadcast-templates/${id}` : `/api/communication-templates/${id}`;
      await customFetch(path, { method: 'DELETE' });
      toast.success('Template deleted');
      await load();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not delete the template'));
    }
  };

  const runTest = async () => {
    if (!editor) return;
    if (!editor.body.trim()) { toast.error('Message is required'); return; }
    if (editor.channel === 'email' && !editor.subject.trim()) { toast.error('Subject is required for email'); return; }
    if (editor.channel === 'sms' && !testTo.trim()) { toast.error('Enter a phone number for the SMS test'); return; }
    setTesting(true);
    try {
      let id = editor.id;
      const payload = editor.kind === 'broadcast'
        ? { name: editor.name || 'Untitled template', channel: editor.channel, subject: editor.subject, body: editor.body }
        : { name: editor.name || 'Untitled template', channel: editor.channel, category: editor.category, subject: editor.subject, body: editor.body };
      const collection = editor.kind === 'broadcast' ? '/api/broadcast-templates' : '/api/communication-templates';
      if (id == null) {
        if (!editor.name.trim()) { toast.error('Save the template with a name before testing a new one'); setTesting(false); return; }
        const created = await customFetch<{ id: number }>(collection, { method: 'POST', body: JSON.stringify(payload) });
        id = created.id;
        setEditor(current => current ? { ...current, id } : current);
        await load();
      }
      const result = await customFetch<{ subject: string | null; body: string; to: string; devOnly: boolean }>(`${collection}/${id}/test`, {
        method: 'POST',
        body: JSON.stringify({
          channel: editor.channel,
          subject: editor.subject,
          body: editor.body,
          to: testTo.trim() || undefined,
        }),
      });
      setTestPreview(result);
      toast.success(result.devOnly
        ? `Test recorded for ${result.to}. No provider is connected, so nobody was messaged.`
        : `Test sent to ${result.to}`);
    } catch (error) {
      toast.error(errorMessage(error, 'Could not run the template test'));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="templates-panel">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4 flex-wrap">
          <div>
            <CardTitle>Templates</CardTitle>
            <CardDescription>
              Edit, duplicate, and test SMS and email templates. Broadcast templates are used on the Broadcast tab. Communication templates are used for replies, reminders, delays, pre-service notes, and follow-ups.
              Use {'{{customer_first_name}}'}, {'{{property_address}}'}, {'{{service_name}}'}, and {'{{company_name}}'}.
            </CardDescription>
          </div>
          {canManageOffice && (
            <div className="flex gap-2">
              <Button variant="outline" className="gap-1.5" data-testid="button-new-broadcast-template" onClick={() => openCreate('broadcast')}>
                <Plus className="w-4 h-4" /> Broadcast template
              </Button>
              <Button className="gap-1.5" data-testid="button-new-communication-template" onClick={() => openCreate('communication')}>
                <Plus className="w-4 h-4" /> Communication template
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Select value={kindFilter} onValueChange={value => setKindFilter(value as 'all' | Kind)}>
              <SelectTrigger className="w-48" data-testid="filter-template-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All templates</SelectItem>
                <SelectItem value="broadcast">Broadcast</SelectItem>
                <SelectItem value="communication">Communication</SelectItem>
              </SelectContent>
            </Select>
            <Select value={channelFilter} onValueChange={value => setChannelFilter(value as 'all' | Channel)}>
              <SelectTrigger className="w-40" data-testid="filter-template-channel"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">SMS and email</SelectItem>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="sms">SMS</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="divide-y rounded-md border">
            {rows.map(row => (
              <div key={`${row.kind}-${row.id}`} className="flex items-start justify-between gap-3 px-3 py-3" data-testid={`template-row-${row.kind}-${row.id}`}>
                <div className="min-w-0">
                  <p className="font-medium">{row.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.kind === 'broadcast' ? 'Broadcast' : CATEGORIES.find(([value]) => value === row.category)?.[1] ?? 'Communication'}
                    {' · '}
                    {row.channel === 'sms' ? 'SMS' : 'Email'}
                  </p>
                  {row.channel === 'email' && row.subject && <p className="text-xs mt-1 truncate">{row.subject}</p>}
                  <p className="text-sm text-muted-foreground mt-1 line-clamp-2 whitespace-pre-wrap">{row.body}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Badge variant="outline" className="gap-1">
                    {row.channel === 'sms' ? <MessageSquare className="w-3 h-3" /> : <Mail className="w-3 h-3" />}
                    {row.channel === 'sms' ? 'SMS' : 'Email'}
                  </Badge>
                  {canManageOffice && (
                    <>
                      <Button variant="ghost" size="sm" className="gap-1" data-testid={`button-edit-template-${row.kind}-${row.id}`} onClick={() => openEdit(row)}>
                        <Pencil className="w-3.5 h-3.5" /> Edit
                      </Button>
                      <Button variant="ghost" size="sm" className="gap-1" data-testid={`button-duplicate-template-${row.kind}-${row.id}`} onClick={() => duplicate(row.kind, row.id)}>
                        <Copy className="w-3.5 h-3.5" /> Duplicate
                      </Button>
                      <Button variant="ghost" size="sm" className="gap-1" data-testid={`button-test-template-${row.kind}-${row.id}`} onClick={() => openEdit(row)}>
                        <Send className="w-3.5 h-3.5" /> Test
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Delete this template" onClick={() => remove(row.kind, row.id)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
            {rows.length === 0 && (
              <p className="px-3 py-8 text-sm text-muted-foreground text-center">No templates match these filters yet.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Sheet open={editor != null} onOpenChange={open => { if (!open) { setEditor(null); setTestPreview(null); } }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          {editor && (
            <>
              <SheetHeader className="pb-4">
                <SheetTitle>{editor.id == null ? 'New template' : 'Edit template'}</SheetTitle>
                <SheetDescription>
                  {editor.kind === 'broadcast' ? 'Broadcast template for SMS or email campaigns.' : 'Communication template for customer replies and notices.'}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4 pb-6">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Name</label>
                  <Input data-testid="input-template-name" value={editor.name} onChange={e => setEditor(current => current ? { ...current, name: e.target.value } : current)} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Kind</label>
                    <Select value={editor.kind} onValueChange={kind => setEditor(current => current ? { ...current, kind: kind as Kind, id: current.id } : current)} disabled={editor.id != null}>
                      <SelectTrigger data-testid="select-template-kind"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="broadcast">Broadcast</SelectItem>
                        <SelectItem value="communication">Communication</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Channel</label>
                    <Select value={editor.channel} onValueChange={channel => {
                      const next = channel as Channel;
                      setEditor(current => current ? { ...current, channel: next } : current);
                      setTestTo(next === 'email' ? (user?.email ?? '') : '');
                    }}>
                      <SelectTrigger data-testid="select-template-channel"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="email">Email</SelectItem>
                        <SelectItem value="sms">SMS</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {editor.kind === 'communication' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Category</label>
                    <Select value={editor.category} onValueChange={category => setEditor(current => current ? { ...current, category } : current)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{CATEGORIES.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                )}
                {editor.channel === 'email' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Subject</label>
                    <Input data-testid="input-template-subject" value={editor.subject} onChange={e => setEditor(current => current ? { ...current, subject: e.target.value } : current)} />
                  </div>
                )}
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Message</label>
                  <Textarea data-testid="input-template-body" rows={6} value={editor.body} onChange={e => setEditor(current => current ? { ...current, body: e.target.value } : current)} />
                </div>
                {canManageOffice && (
                  <div className="space-y-2 rounded-md border p-3">
                    <p className="text-sm font-medium">Run a test</p>
                    <p className="text-xs text-muted-foreground">
                      {editor.channel === 'email'
                        ? 'Sends this template to the address below, with sample values filled in for the merge tags.'
                        : 'Sends this template as a text to the phone number below, with sample values filled in for the merge tags.'}
                    </p>
                    <Input
                      data-testid="input-template-test-to"
                      placeholder={editor.channel === 'email' ? 'Email address' : 'Phone number'}
                      value={testTo}
                      onChange={e => setTestTo(e.target.value)}
                    />
                    <Button type="button" variant="outline" className="gap-1.5" data-testid="button-run-template-test" onClick={() => void runTest()} disabled={testing}>
                      <Send className="w-3.5 h-3.5" /> {testing ? 'Sending test…' : 'Run test'}
                    </Button>
                    {testPreview && (
                      <div className="rounded-md bg-muted/40 p-3 text-sm space-y-1" data-testid="template-test-preview">
                        <p className="text-xs text-muted-foreground">Sent to {testPreview.to}{testPreview.devOnly ? ' (recorded only)' : ''}</p>
                        {testPreview.subject && <p><strong>Subject:</strong> {testPreview.subject}</p>}
                        <p className="whitespace-pre-wrap">{testPreview.body}</p>
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => { setEditor(null); setTestPreview(null); }}>Cancel</Button>
                  {canManageOffice && (
                    <Button data-testid="button-save-template" onClick={() => void save()} disabled={saving}>
                      {saving ? 'Saving…' : editor.id == null ? 'Save template' : 'Save changes'}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
