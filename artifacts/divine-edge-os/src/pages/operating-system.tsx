import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch, useListUsers, getListUsersQueryKey } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';

type ItemKey =
  | 'coreValues' | 'coreFocus' | 'tenYearTarget' | 'fiveYearPicture' | 'threeYearPicture'
  | 'oneYearPlan' | 'marketingStrategy' | 'quarterPriorities' | 'issues' | 'meetings'
  | 'assignments' | 'yearlyCheckup' | 'quarterView' | 'meetingRating' | 'customLabels';

type Settings = {
  hiddenItems: ItemKey[];
  customLabels: Record<string, string>;
  labels: Record<ItemKey, string>;
  aiAvailable: boolean;
};

const DIRECTION_KEYS: ItemKey[] = ['coreValues', 'coreFocus', 'tenYearTarget', 'fiveYearPicture', 'threeYearPicture', 'oneYearPlan', 'marketingStrategy'];
const CHECKUP_AREAS = [
  { key: 'direction', label: 'Direction is clear' },
  { key: 'people', label: 'People fit their roles' },
  { key: 'numbers', label: 'Weekly numbers are reviewed' },
  { key: 'issues', label: 'Issues get solved' },
  { key: 'processes', label: 'Core processes are followed' },
  { key: 'followThrough', label: 'Follow-through happens' },
];

function json(method: string, body?: unknown) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) };
}

function currentQuarter() {
  const now = new Date();
  return `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
}

export default function OperatingSystemPage() {
  const { isOwner, isManager, canManageOffice } = useAuth();
  const canHide = isOwner || isManager;
  const qc = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ['operating-settings'], queryFn: () => customFetch<Settings>('/api/operating/settings') });
  const settings = settingsQuery.data;
  const hidden = new Set<ItemKey>(settings?.hiddenItems ?? []);
  const labels = settings?.labels;
  const label = (key: ItemKey) => labels?.[key] ?? key;

  const tabs = useMemo(() => {
    const next: Array<{ id: string; label: string }> = [];
    if (DIRECTION_KEYS.some(key => !hidden.has(key))) next.push({ id: 'direction', label: 'Direction' });
    if (!hidden.has('quarterPriorities')) next.push({ id: 'priorities', label: label('quarterPriorities') });
    if (!hidden.has('issues')) next.push({ id: 'issues', label: label('issues') });
    if (!hidden.has('meetings')) next.push({ id: 'meetings', label: label('meetings') });
    if (!hidden.has('assignments')) next.push({ id: 'assignments', label: label('assignments') });
    if (!hidden.has('quarterView')) next.push({ id: 'quarter', label: label('quarterView') });
    if (!hidden.has('yearlyCheckup')) next.push({ id: 'checkup', label: label('yearlyCheckup') });
    if (!hidden.has('customLabels') && canHide) next.push({ id: 'labels', label: label('customLabels') });
    if (canHide) next.push({ id: 'visibility', label: 'Visibility' });
    return next;
  }, [settings, canHide]);

  const [tab, setTab] = useState('direction');
  useEffect(() => {
    if (tabs.length && !tabs.some(item => item.id === tab)) setTab(tabs[0].id);
  }, [tabs, tab]);

  if (settingsQuery.isError) return <p className="text-sm text-muted-foreground">Could not load operating system.</p>;
  if (!settings) return <p className="text-sm text-muted-foreground">Loading operating system…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Operating system</h1>
        <p className="text-sm text-muted-foreground mt-1">Company direction, priorities, issues, meetings, and follow-through.</p>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex flex-wrap h-auto gap-1">
          {tabs.map(item => <TabsTrigger key={item.id} value={item.id} data-testid={`os-tab-${item.id}`}>{item.label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="direction"><DirectionPanel hidden={hidden} label={label} canEditValues={isOwner} canEditDirection={isOwner || isManager} /></TabsContent>
        <TabsContent value="priorities"><PrioritiesPanel canEdit={canManageOffice} /></TabsContent>
        <TabsContent value="issues"><IssuesPanel /></TabsContent>
        <TabsContent value="meetings"><MeetingsPanel aiAvailable={settings.aiAvailable} showRating={!hidden.has('meetingRating')} /></TabsContent>
        <TabsContent value="assignments"><AssignmentsPanel /></TabsContent>
        <TabsContent value="quarter"><QuarterViewPanel /></TabsContent>
        <TabsContent value="checkup"><CheckupPanel canEdit={canManageOffice} /></TabsContent>
        <TabsContent value="labels"><LabelsPanel settings={settings} onSaved={() => qc.invalidateQueries({ queryKey: ['operating-settings'] })} /></TabsContent>
        <TabsContent value="visibility"><VisibilityPanel settings={settings} onSaved={() => qc.invalidateQueries({ queryKey: ['operating-settings'] })} /></TabsContent>
      </Tabs>
    </div>
  );
}

function DirectionPanel({ hidden, label, canEditValues, canEditDirection }: {
  hidden: Set<ItemKey>; label: (key: ItemKey) => string; canEditValues: boolean; canEditDirection: boolean;
}) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['operating-direction'], queryFn: () => customFetch<any>('/api/operating/direction') });
  const data = query.data;
  const [draft, setDraft] = useState<any>(null);
  const direction = draft ?? data?.direction;
  useEffect(() => { if (data?.direction) setDraft(data.direction); }, [data]);
  if (!direction) return <p className="text-sm text-muted-foreground">Loading direction…</p>;

  async function save(patch: Record<string, unknown>) {
    try {
      await customFetch('/api/operating/direction', json('PATCH', patch));
      toast.success('Saved');
      await qc.invalidateQueries({ queryKey: ['operating-direction'] });
    } catch (error: any) {
      toast.error(error?.data?.error || 'Could not save');
    }
  }

  return (
    <div className="space-y-4 mt-4">
      {!hidden.has('coreValues') && (
        <Card>
          <CardHeader><CardTitle>{label('coreValues')}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <Textarea
              value={(direction.coreValues ?? []).join('\n')}
              disabled={!canEditValues}
              onChange={e => setDraft({ ...direction, coreValues: e.target.value.split('\n') })}
              placeholder="One value per line"
            />
            {canEditValues && <Button size="sm" onClick={() => save({ coreValues: direction.coreValues })}>Save values</Button>}
            {!canEditValues && <p className="text-xs text-muted-foreground">Only the owner can change core values.</p>}
          </CardContent>
        </Card>
      )}
      {!hidden.has('coreFocus') && (
        <Card>
          <CardHeader><CardTitle>{label('coreFocus')}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Purpose</Label><Textarea disabled={!canEditDirection} value={direction.coreFocusPurpose} onChange={e => setDraft({ ...direction, coreFocusPurpose: e.target.value })} /></div>
            <div><Label>Niche</Label><Textarea disabled={!canEditDirection} value={direction.coreFocusNiche} onChange={e => setDraft({ ...direction, coreFocusNiche: e.target.value })} /></div>
            {canEditDirection && <Button size="sm" onClick={() => save({ coreFocusPurpose: direction.coreFocusPurpose, coreFocusNiche: direction.coreFocusNiche })}>Save company focus</Button>}
            <DivisionAndPersonFocus divisions={data?.divisions ?? []} divisionFocus={data?.divisionFocus ?? []} personal={data?.personalFocus} />
          </CardContent>
        </Card>
      )}
      {(['tenYearTarget', 'fiveYearPicture', 'threeYearPicture', 'oneYearPlan'] as ItemKey[]).map(key => !hidden.has(key) && (
        <Card key={key}>
          <CardHeader><CardTitle>{label(key)}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <Textarea disabled={!canEditDirection} value={direction[key] ?? ''} onChange={e => setDraft({ ...direction, [key]: e.target.value })} />
            {canEditDirection && <Button size="sm" onClick={() => save({ [key]: direction[key] })}>Save</Button>}
          </CardContent>
        </Card>
      ))}
      {!hidden.has('marketingStrategy') && (
        <Card>
          <CardHeader><CardTitle>{label('marketingStrategy')}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Who we serve</Label><Textarea disabled={!canEditDirection} value={direction.marketingTargetMarket} onChange={e => setDraft({ ...direction, marketingTargetMarket: e.target.value })} /></div>
            <div><Label>How we differ</Label><Textarea disabled={!canEditDirection} value={direction.marketingDifferences} onChange={e => setDraft({ ...direction, marketingDifferences: e.target.value })} /></div>
            <div><Label>How we deliver</Label><Textarea disabled={!canEditDirection} value={direction.marketingProcess} onChange={e => setDraft({ ...direction, marketingProcess: e.target.value })} /></div>
            <div><Label>What we promise</Label><Textarea disabled={!canEditDirection} value={direction.marketingPromise} onChange={e => setDraft({ ...direction, marketingPromise: e.target.value })} /></div>
            {canEditDirection && <Button size="sm" onClick={() => save({
              marketingTargetMarket: direction.marketingTargetMarket,
              marketingDifferences: direction.marketingDifferences,
              marketingProcess: direction.marketingProcess,
              marketingPromise: direction.marketingPromise,
            })}>Save marketing strategy</Button>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function DivisionAndPersonFocus({ divisions, divisionFocus, personal }: { divisions: Array<{ id: number; name: string }>; divisionFocus: any[]; personal: any }) {
  const { canManageOffice, isCrewManager } = useAuth();
  const qc = useQueryClient();
  const [divisionId, setDivisionId] = useState(divisions[0] ? String(divisions[0].id) : '');
  const current = divisionFocus.find(row => String(row.divisionId) === divisionId);
  const [purpose, setPurpose] = useState(current?.purpose ?? '');
  const [niche, setNiche] = useState(current?.niche ?? '');
  const [personPurpose, setPersonPurpose] = useState(personal?.purpose ?? '');
  const [personNiche, setPersonNiche] = useState(personal?.niche ?? '');
  useEffect(() => { setPurpose(current?.purpose ?? ''); setNiche(current?.niche ?? ''); }, [current]);
  useEffect(() => { setPersonPurpose(personal?.purpose ?? ''); setPersonNiche(personal?.niche ?? ''); }, [personal]);
  const canEditDivision = canManageOffice || isCrewManager;

  return (
    <div className="space-y-4 pt-2 border-t">
      {divisions.length > 0 && (
        <div className="space-y-2">
          <Label>Division focus</Label>
          <Select value={divisionId} onValueChange={setDivisionId}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{divisions.map(division => <SelectItem key={division.id} value={String(division.id)}>{division.name}</SelectItem>)}</SelectContent>
          </Select>
          <Textarea disabled={!canEditDivision} value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="Division purpose" />
          <Textarea disabled={!canEditDivision} value={niche} onChange={e => setNiche(e.target.value)} placeholder="Division niche" />
          {canEditDivision && <Button size="sm" variant="outline" onClick={async () => {
            await customFetch('/api/operating/core-focus', json('PUT', { level: 'division', divisionId: Number(divisionId), purpose, niche }));
            toast.success('Division focus saved');
            await qc.invalidateQueries({ queryKey: ['operating-direction'] });
          }}>Save division focus</Button>}
        </div>
      )}
      <div className="space-y-2">
        <Label>My focus</Label>
        <Textarea value={personPurpose} onChange={e => setPersonPurpose(e.target.value)} placeholder="Why I am here" />
        <Textarea value={personNiche} onChange={e => setPersonNiche(e.target.value)} placeholder="What I do best" />
        <Button size="sm" variant="outline" onClick={async () => {
          await customFetch('/api/operating/core-focus', json('PUT', { level: 'person', purpose: personPurpose, niche: personNiche }));
          toast.success('Your focus saved');
          await qc.invalidateQueries({ queryKey: ['operating-direction'] });
        }}>Save my focus</Button>
      </div>
    </div>
  );
}

function PrioritiesPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data: users = [] } = useListUsers({ query: { queryKey: getListUsersQueryKey() } });
  const quarter = currentQuarter();
  const query = useQuery({ queryKey: ['operating-priorities', quarter], queryFn: () => customFetch<any>(`/api/operating/priorities?quarter=${quarter}`) });
  const [title, setTitle] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  return (
    <div className="space-y-4 mt-4">
      <p className="text-sm text-muted-foreground">Quarter {quarter}</p>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Input className="max-w-sm" value={title} onChange={e => setTitle(e.target.value)} placeholder="Priority" />
          <Select value={ownerUserId} onValueChange={setOwnerUserId}>
            <SelectTrigger className="w-48"><SelectValue placeholder="Owner" /></SelectTrigger>
            <SelectContent>{users.filter(u => u.role !== 'ai_employee').map(user => <SelectItem key={user.id} value={String(user.id)}>{user.name}</SelectItem>)}</SelectContent>
          </Select>
          <Button onClick={async () => {
            if (!title.trim()) return;
            await customFetch('/api/operating/priorities', json('POST', { title, ownerUserId: ownerUserId ? Number(ownerUserId) : null, quarter }));
            setTitle('');
            await qc.invalidateQueries({ queryKey: ['operating-priorities'] });
          }}>Add</Button>
        </div>
      )}
      {(query.data?.priorities ?? []).map((row: any) => (
        <Card key={row.id}>
          <CardContent className="p-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium">{row.title}</p>
              <p className="text-xs text-muted-foreground">{row.ownerName || 'No owner'} · {row.status.replace('_', ' ')}</p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={async () => { await customFetch(`/api/operating/priorities/${row.id}`, json('PATCH', { status: row.status === 'on_track' ? 'off_track' : 'on_track' })); await qc.invalidateQueries({ queryKey: ['operating-priorities'] }); }}>
                {row.status === 'on_track' ? 'Off track' : 'On track'}
              </Button>
              <Button size="sm" onClick={async () => { await customFetch(`/api/operating/priorities/${row.id}`, json('PATCH', { status: 'done' })); await qc.invalidateQueries({ queryKey: ['operating-priorities'] }); }}>Done</Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function IssuesPanel() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['operating-issues'], queryFn: () => customFetch<any>('/api/operating/issues') });
  const [title, setTitle] = useState('');
  const [horizon, setHorizon] = useState('short_term');
  return (
    <div className="space-y-4 mt-4">
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-sm" value={title} onChange={e => setTitle(e.target.value)} placeholder="Issue" />
        <Select value={horizon} onValueChange={setHorizon}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="short_term">This week</SelectItem>
            <SelectItem value="long_term">Long-term</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={async () => {
          if (!title.trim()) return;
          await customFetch('/api/operating/issues', json('POST', { title, horizon }));
          setTitle('');
          await qc.invalidateQueries({ queryKey: ['operating-issues'] });
        }}>Add issue</Button>
      </div>
      {(query.data?.issues ?? []).map((row: any) => (
        <Card key={row.id}>
          <CardContent className="p-4 flex items-center justify-between gap-2">
            <div>
              <p className="font-medium">{row.title}</p>
              <p className="text-xs text-muted-foreground">{row.horizon === 'long_term' ? 'Long-term' : 'This week'} · {row.status}</p>
            </div>
            {row.status !== 'solved' && <Button size="sm" onClick={async () => { await customFetch(`/api/operating/issues/${row.id}`, json('PATCH', { status: 'solved' })); await qc.invalidateQueries({ queryKey: ['operating-issues'] }); }}>Solved</Button>}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function MeetingsPanel({ aiAvailable, showRating }: { aiAvailable: boolean; showRating: boolean }) {
  const qc = useQueryClient();
  const { data: users = [] } = useListUsers({ query: { queryKey: getListUsersQueryKey() } });
  const list = useQuery({ queryKey: ['operating-meetings'], queryFn: () => customFetch<any>('/api/operating/meetings') });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const detail = useQuery({
    queryKey: ['operating-meeting', selectedId],
    queryFn: () => customFetch<any>(`/api/operating/meetings/${selectedId}`),
    enabled: selectedId != null,
  });
  const [notes, setNotes] = useState('');
  const [transcript, setTranscript] = useState('');
  const [assignTitle, setAssignTitle] = useState('');
  const [assignee, setAssignee] = useState('');
  const [listening, setListening] = useState(false);

  useEffect(() => {
    if (detail.data?.meeting) {
      setNotes(detail.data.meeting.notes ?? '');
      setTranscript(detail.data.meeting.transcript ?? '');
    }
  }, [detail.data]);

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ['operating-meetings'] });
    await qc.invalidateQueries({ queryKey: ['operating-meeting'] });
    await qc.invalidateQueries({ queryKey: ['operating-assignments'] });
  }

  function listen() {
    const Speech = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Speech) { toast.error('This browser cannot listen. Paste a transcript instead.'); return; }
    const recognition = new Speech();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event: any) => {
      const text = Array.from(event.results).map((result: any) => result[0].transcript).join(' ');
      setTranscript(text);
    };
    recognition.onend = () => setListening(false);
    recognition.start();
    setListening(true);
    toast.message('Listening. People in the meeting should know this is being recorded.');
  }

  return (
    <div className="grid gap-4 mt-4 lg:grid-cols-[240px_1fr]">
      <div className="space-y-2">
        <Button className="w-full" onClick={async () => {
          const created = await customFetch<any>('/api/operating/meetings', json('POST', { meetingDate: new Date().toISOString().slice(0, 10) }));
          setSelectedId(created.id);
          await refresh();
        }}>New meeting</Button>
        {(list.data?.meetings ?? []).map((meeting: any) => (
          <button key={meeting.id} type="button" onClick={() => setSelectedId(meeting.id)} className={`w-full text-left rounded-md border p-2 text-sm ${selectedId === meeting.id ? 'border-primary' : ''}`}>
            <p className="font-medium">{meeting.title}</p>
            <p className="text-xs text-muted-foreground">{meeting.meetingDate}</p>
          </button>
        ))}
      </div>
      {detail.data && (
        <div className="space-y-4">
          {detail.data.previousProgress && (
            <Card>
              <CardHeader><CardTitle>Last meeting progress</CardTitle></CardHeader>
              <CardContent className="space-y-1">
                {detail.data.previousProgress.assignments.length === 0 && <p className="text-sm text-muted-foreground">No assignments from the last meeting.</p>}
                {detail.data.previousProgress.assignments.map((row: any) => (
                  <p key={row.id} className="text-sm">{row.status === 'done' ? 'Done' : 'Not done'} · {row.title} · {row.assignedToName}</p>
                ))}
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="min-h-32" />
              <Button size="sm" onClick={async () => { await customFetch(`/api/operating/meetings/${selectedId}`, json('PATCH', { notes, transcript })); toast.success('Meeting saved'); await refresh(); }}>Save notes</Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Transcript</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">Listening uses this browser. Draft notes and assignments need a connected AI provider. Drafts do not assign anyone until you confirm.</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={listen} disabled={listening}>{listening ? 'Listening…' : 'Listen'}</Button>
                <Button size="sm" variant="outline" disabled={!aiAvailable} onClick={async () => {
                  try {
                    await customFetch(`/api/operating/meetings/${selectedId}`, json('PATCH', { transcript, notes }));
                    await customFetch(`/api/operating/meetings/${selectedId}/draft-from-ai`, json('POST', { transcript }));
                    toast.success('Draft notes and assignments are ready to review');
                    await refresh();
                  } catch (error: any) {
                    toast.error(error?.data?.error || 'Could not draft from the meeting');
                  }
                }}>Draft with AI</Button>
              </div>
              {!aiAvailable && <p className="text-xs text-muted-foreground">Connect an AI provider in Settings to draft notes and assignments.</p>}
              <Textarea value={transcript} onChange={e => setTranscript(e.target.value)} className="min-h-28" placeholder="Transcript" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Assignments</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Input className="max-w-xs" value={assignTitle} onChange={e => setAssignTitle(e.target.value)} placeholder="Assignment from the notes" />
                <Select value={assignee} onValueChange={setAssignee}>
                  <SelectTrigger className="w-48"><SelectValue placeholder="Person" /></SelectTrigger>
                  <SelectContent>{users.filter(u => u.role !== 'ai_employee').map(user => <SelectItem key={user.id} value={String(user.id)}>{user.name}</SelectItem>)}</SelectContent>
                </Select>
                <Button size="sm" onClick={async () => {
                  if (!assignTitle.trim() || !assignee) return;
                  await customFetch(`/api/operating/meetings/${selectedId}/assignments`, json('POST', { title: assignTitle, assignedToUserId: Number(assignee) }));
                  setAssignTitle('');
                  await refresh();
                }}>Assign</Button>
              </div>
              {(detail.data.assignments ?? []).map((row: any) => (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-2">
                  <div>
                    <p className="text-sm font-medium">{row.title}</p>
                    <p className="text-xs text-muted-foreground">{row.assignedToName || 'Needs a person'} · {row.status}</p>
                  </div>
                  {row.status === 'draft' && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={async () => {
                        const person = row.assignedToUserId || Number(assignee);
                        if (!person) { toast.error('Choose a person before confirming'); return; }
                        await customFetch(`/api/operating/assignments/${row.id}/confirm`, json('POST', { assignedToUserId: person, title: row.title }));
                        await refresh();
                      }}>Confirm</Button>
                      <Button size="sm" variant="outline" onClick={async () => { await customFetch(`/api/operating/assignments/${row.id}/dismiss`, json('POST', {})); await refresh(); }}>Dismiss</Button>
                    </div>
                  )}
                  {row.status !== 'draft' && row.status !== 'done' && (
                    <Button size="sm" variant="outline" onClick={async () => { await customFetch(`/api/operating/assignments/${row.id}`, json('PATCH', { status: 'done' })); await refresh(); }}>Mark done</Button>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
          {showRating && (
            <Card>
              <CardHeader><CardTitle>Meeting rating</CardTitle></CardHeader>
              <CardContent className="flex flex-wrap gap-1">
                {Array.from({ length: 10 }, (_, i) => i + 1).map(value => (
                  <Button key={value} size="sm" variant={detail.data.meeting.rating === value ? 'default' : 'outline'} onClick={async () => {
                    await customFetch(`/api/operating/meetings/${selectedId}`, json('PATCH', { rating: value }));
                    await refresh();
                  }}>{value}</Button>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function AssignmentsPanel() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['operating-assignments'], queryFn: () => customFetch<any>('/api/operating/assignments') });
  return (
    <div className="space-y-3 mt-4">
      <p className="text-sm text-muted-foreground">Confirmed assignments also appear on the person's Tasks list.</p>
      {(query.data?.assignments ?? []).map((row: any) => (
        <Card key={row.id}>
          <CardContent className="p-4 flex items-center justify-between gap-2">
            <div>
              <p className="font-medium">{row.title}</p>
              <p className="text-xs text-muted-foreground">{row.assignedToName || 'Draft'} · {row.status}{row.dueDate ? ` · due ${row.dueDate}` : ''}</p>
            </div>
            {row.status !== 'draft' && row.status !== 'done' && (
              <Button size="sm" onClick={async () => { await customFetch(`/api/operating/assignments/${row.id}`, json('PATCH', { status: 'done' })); await qc.invalidateQueries({ queryKey: ['operating-assignments'] }); }}>Done</Button>
            )}
            {row.status === 'draft' && <Badge variant="secondary">Waiting for confirm</Badge>}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function QuarterViewPanel() {
  const query = useQuery({ queryKey: ['operating-quarter'], queryFn: () => customFetch<any>('/api/operating/quarter-view') });
  const data = query.data;
  if (!data) return <p className="text-sm text-muted-foreground mt-4">Loading quarter view…</p>;
  return (
    <div className="grid gap-4 mt-4 md:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Priorities · {data.quarter}</CardTitle></CardHeader>
        <CardContent className="space-y-1">{(data.priorities ?? []).map((row: any) => <p key={row.id} className="text-sm">{row.title} · {row.status.replace('_', ' ')}</p>)}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Meetings</CardTitle></CardHeader>
        <CardContent className="space-y-1">{(data.meetings ?? []).map((row: any) => <p key={row.id} className="text-sm">{row.meetingDate} · {row.title}</p>)}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Assignments</CardTitle></CardHeader>
        <CardContent className="space-y-1">{(data.assignments ?? []).map((row: any) => <p key={row.id} className="text-sm">{row.status === 'done' ? 'Done' : 'Open'} · {row.title}</p>)}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Open issues</CardTitle></CardHeader>
        <CardContent><p className="text-2xl font-semibold">{data.openIssues}</p></CardContent>
      </Card>
    </div>
  );
}

function CheckupPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const year = new Date().getFullYear();
  const query = useQuery({ queryKey: ['operating-checkup', year], queryFn: () => customFetch<any>(`/api/operating/checkup?year=${year}`) });
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState('');
  useEffect(() => {
    if (query.data?.checkup) {
      setAnswers(query.data.checkup.answers ?? {});
      setNotes(query.data.checkup.notes ?? '');
    }
  }, [query.data]);
  return (
    <div className="space-y-4 mt-4">
      <p className="text-sm text-muted-foreground">Yearly checkup for {year}. Score each area from 1 to 5.</p>
      {CHECKUP_AREAS.map(area => (
        <div key={area.key} className="flex flex-wrap items-center justify-between gap-2">
          <Label>{area.label}</Label>
          <div className="flex gap-1">
            {[1, 2, 3, 4, 5].map(value => (
              <Button key={value} size="sm" variant={answers[area.key] === value ? 'default' : 'outline'} disabled={!canEdit} onClick={() => setAnswers(current => ({ ...current, [area.key]: value }))}>{value}</Button>
            ))}
          </div>
        </div>
      ))}
      <Textarea value={notes} disabled={!canEdit} onChange={e => setNotes(e.target.value)} placeholder="Notes" />
      {canEdit && <Button onClick={async () => {
        await customFetch('/api/operating/checkup', json('PUT', { year, answers, notes }));
        toast.success('Checkup saved');
        await qc.invalidateQueries({ queryKey: ['operating-checkup'] });
      }}>Save checkup</Button>}
    </div>
  );
}

function LabelsPanel({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [labels, setLabels] = useState(settings.customLabels);
  return (
    <div className="space-y-3 mt-4">
      <p className="text-sm text-muted-foreground">Rename items in plain language. Leave a field blank to keep the default.</p>
      {(Object.keys(settings.labels) as ItemKey[]).filter(key => key !== 'customLabels').map(key => (
        <div key={key} className="grid gap-1 md:grid-cols-[200px_1fr] items-center">
          <Label>{settings.labels[key]}</Label>
          <Input value={labels[key] ?? ''} onChange={e => setLabels(current => ({ ...current, [key]: e.target.value }))} placeholder={settings.labels[key]} />
        </div>
      ))}
      <Button onClick={async () => {
        await customFetch('/api/operating/settings', json('PATCH', { customLabels: labels }));
        toast.success('Labels saved');
        onSaved();
      }}>Save labels</Button>
    </div>
  );
}

function VisibilityPanel({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [hidden, setHidden] = useState<ItemKey[]>(settings.hiddenItems);
  const keys = Object.keys(settings.labels) as ItemKey[];
  return (
    <div className="space-y-4 mt-4">
      <p className="text-sm text-muted-foreground">Hide pieces this company does not use. Hidden items stay out of Operating system for everyone. Turning an item back on keeps its data.</p>
      {keys.map(key => (
        <div key={key} className="flex items-center justify-between gap-3 border rounded-md p-3">
          <div>
            <p className="text-sm font-medium">{settings.labels[key]}</p>
            <p className="text-xs text-muted-foreground">{hidden.includes(key) ? 'Hidden' : 'Shown'}</p>
          </div>
          <Switch checked={!hidden.includes(key)} onCheckedChange={shown => setHidden(current => shown ? current.filter(item => item !== key) : [...current, key])} />
        </div>
      ))}
      <Button onClick={async () => {
        await customFetch('/api/operating/settings', json('PATCH', { hiddenItems: hidden }));
        toast.success('Visibility saved');
        onSaved();
      }} data-testid="button-save-visibility">Save visibility</Button>
    </div>
  );
}
