import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { useSearch } from 'wouter';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';
import { AiPermissionHelp } from '@/components/settings/AiPermissionHelp';
import { type AccessLevel } from '@/components/settings/AiPermissionGrid';
import { AiEmployeeCodesDialog, type AiEmployeeCredentialPublic, type RevealedCodes } from '@/components/settings/AiEmployeeCredentials';
import { AiEmployeeRosterCard } from '@/components/settings/AiEmployeeRosterCard';
import { MeasurementDraftReview } from '@/components/ai/MeasurementDraftReview';
import { InventoryPhotoThumb } from '@/components/inventory/InventoryPhotoThumb';
type Area = { id: string; label: string; description: string; canEdit: boolean; group?: string; dollarNote?: string | null };
type Employee = {
  id: number; name: string; displayName?: string; email: string; isActive: boolean;
  role: string; jobRole: string | null; areas: Record<string, AccessLevel>; reportAmounts?: boolean; status: string;
  credentials?: AiEmployeeCredentialPublic | null;
};
type Draft = { id: number; kind: string; status: string; employeeId: number; payload: Record<string, unknown>; liveId: number | null };
type Question = { id: number; employeeId: number | null; kind: string; question: string; answer: string | null; status: string; sopId: number | null };
type Sop = { id: number; employeeId: number | null; title: string; body: string; category: string; source: string };
type Hub = { areas: Area[]; employees: Employee[]; questions: Question[]; drafts: Draft[]; allDrafts?: Draft[]; sops: Sop[] };

const KIND_LABEL: Record<string, string> = {
  customer: 'Customer', customer_update: 'Customer change', lead: 'Lead', lead_update: 'Lead change', estimate: 'Quote', invoice: 'Invoice',
  job: 'Job', job_update: 'Job change', job_price: 'Job price', equipment_update: 'Equipment change',
  service_update: 'Service change', pricing_update: 'Price change', campaign: 'Campaign', broadcast: 'Text or email campaign',
  message_template: 'Template', quote_link: 'Quote link', task: 'Task',
  area_change: 'Area change',
  property_measurement: 'Property measurement',
  missing_rule: 'Missing rule', lost: "I'm lost", alert: 'Alert',
};

const hubKey = ['ai-hub'] as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Something went wrong';
}

const HUB_TABS = ['roster', 'questions', 'drafts', 'playbooks'] as const;

function hubTabFromSearch(): (typeof HUB_TABS)[number] {
  const tab = new URLSearchParams(window.location.search).get('tab');
  return HUB_TABS.includes(tab as (typeof HUB_TABS)[number]) ? tab as (typeof HUB_TABS)[number] : 'roster';
}

export default function AiEmployeesHubPage() {
  const { canManageOffice } = useAuth();
  const queryClient = useQueryClient();
  const search = useSearch();
  const [tab, setTab] = useState(hubTabFromSearch);
  useEffect(() => {
    setTab(hubTabFromSearch());
  }, [search]);
  const hub = useQuery({
    queryKey: hubKey,
    queryFn: () => customFetch<Hub>('/api/ai-hub'),
    enabled: canManageOffice,
  });
  const reload = () => queryClient.invalidateQueries({ queryKey: hubKey });
  const data = hub.data;

  if (!canManageOffice) {
    return <p className="text-sm text-muted-foreground">Only the owner or office admin can open the AI Employees Hub.</p>;
  }

  return (
    <div className="space-y-6" data-testid="ai-employees-hub">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI Employees Hub</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Manage AI employees, answer missing-rule questions, review drafts, and edit playbooks.
          An AI employee cannot see the program, keys, or admin tools.
        </p>
      </div>
      <Tabs value={tab} onValueChange={(value) => setTab(value as (typeof HUB_TABS)[number])}>
        <TabsList className="flex h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="roster" data-testid="hub-tab-roster">Roster and status</TabsTrigger>
          <TabsTrigger value="questions" data-testid="hub-tab-questions">Questions and alerts</TabsTrigger>
          <TabsTrigger value="drafts" data-testid="hub-tab-drafts">Drafts</TabsTrigger>
          <TabsTrigger value="playbooks" data-testid="hub-tab-playbooks">Playbooks</TabsTrigger>
        </TabsList>
        <TabsContent value="roster" className="mt-4">
          <RosterTab areas={data?.areas ?? []} employees={data?.employees ?? []} onChanged={reload} />
        </TabsContent>
        <TabsContent value="questions" className="mt-4">
          <QuestionsTab employees={data?.employees ?? []} questions={data?.questions ?? []} onChanged={reload} />
        </TabsContent>
        <TabsContent value="drafts" className="mt-4">
          <DraftsTab drafts={data?.allDrafts ?? data?.drafts ?? []} employees={data?.employees ?? []} onChanged={reload} />
        </TabsContent>
        <TabsContent value="playbooks" className="mt-4">
          <PlaybooksTab employees={data?.employees ?? []} sops={data?.sops ?? []} onChanged={reload} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function RosterTab({ areas, employees, onChanged }: { areas: Area[]; employees: Employee[]; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [revealed, setRevealed] = useState<RevealedCodes | null>(null);

  const add = async () => {
    setPending(true);
    try {
      const created = await customFetch<{ name: string; displayName?: string; apiCode?: string; accessCode?: string }>('/api/ai-hub/employees', { method: 'POST', body: JSON.stringify({ name, displayName: name }) });
      setName('');
      toast.success('AI employee added with no area access');
      if (created.apiCode && created.accessCode) {
        setRevealed({ employeeName: created.displayName ?? created.name, apiCode: created.apiCode, accessCode: created.accessCode });
      }
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Roster and status</CardTitle>
            <CardDescription>
              Each AI employee is a user in this business. They do not get a staff login, office permissions, or the company AI provider key.
              Read is view only. Write can create or change records. Draft write prepares a change that waits for an employee to approve.
              Each employee gets its own API code and access code. Those codes are shown once. An owner or office admin can change them later.
            </CardDescription>
          </div>
          <AiPermissionHelp testId="hub-permission-help" />
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="hub-employee-name">Display name</Label>
            <Input id="hub-employee-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Scheduling assistant" />
          </div>
          <Button type="button" onClick={() => { void add(); }} disabled={pending} data-testid="hub-add-employee">Add AI employee</Button>
        </div>
        {employees.length === 0 && <p className="text-sm text-muted-foreground">No AI employees yet.</p>}
        {employees.map((employee) => (
          <EmployeeCard key={employee.id} employee={employee} areas={areas} onChanged={onChanged} onRevealed={setRevealed} />
        ))}
      </CardContent>
      <AiEmployeeCodesDialog revealed={revealed} onClose={() => setRevealed(null)} />
    </Card>
  );
}

function EmployeeCard({ employee, areas, onChanged, onRevealed }: { employee: Employee; areas: Area[]; onChanged: () => void; onRevealed: (codes: RevealedCodes) => void }) {
  const patch = async (body: object) => {
    try {
      await customFetch(`/api/ai-hub/employees/${employee.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <AiEmployeeRosterCard
      employee={employee}
      areas={areas}
      testPrefix="hub"
      employeeTestId={`hub-employee-${employee.id}`}
      activeSwitchTestId={`hub-employee-active-${employee.id}`}
      credentialsBasePath="/api/ai-hub/employees"
      onRename={(displayName) => {
        const next = displayName.trim();
        if (next && next !== employee.name) void patch({ displayName: next });
      }}
      onActive={(isActive) => { void patch({ isActive }); }}
      onArea={(areaId, level) => { void patch({ areas: { [areaId]: level } }); }}
      onReportAmounts={(enabled) => { void patch({ reportAmounts: enabled }); }}
      onChanged={onChanged}
      onRevealed={onRevealed}
    />
  );
}

function QuestionsTab({ employees, questions, onChanged }: { employees: Employee[]; questions: Question[]; onChanged: () => void }) {
  const [kind, setKind] = useState('missing_rule');
  const [question, setQuestion] = useState('');
  const [employeeId, setEmployeeId] = useState('none');
  const [answers, setAnswers] = useState<Record<number, string>>({});

  const add = async () => {
    try {
      await customFetch('/api/ai-hub/questions', {
        method: 'POST',
        body: JSON.stringify({ kind, question, employeeId: employeeId === 'none' ? null : Number(employeeId) }),
      });
      setQuestion('');
      toast.success('Question added');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const save = async (id: number) => {
    try {
      await customFetch(`/api/ai-hub/questions/${id}/answer`, { method: 'POST', body: JSON.stringify({ answer: answers[id] ?? '' }) });
      toast.success('Answer saved');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const addToSop = async (id: number) => {
    try {
      await customFetch(`/api/ai-hub/questions/${id}/add-to-sop`, { method: 'POST' });
      toast.success('Added to playbook');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Questions and alerts</CardTitle>
        <CardDescription>Answer a missing-rule or I'm-lost question, then add that answer to a playbook.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label>Kind</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger data-testid="hub-question-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="missing_rule">Missing rule</SelectItem>
                <SelectItem value="lost">I'm lost</SelectItem>
                <SelectItem value="alert">Alert</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>AI employee</Label>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Company</SelectItem>
                {employees.map((employee) => <SelectItem key={employee.id} value={String(employee.id)}>{employee.displayName ?? employee.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="hub-question">Question</Label>
            <Input id="hub-question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Which gate code rule should I follow?" data-testid="hub-question-text" />
          </div>
          <Button type="button" onClick={() => { void add(); }} data-testid="hub-add-question">Add question</Button>
        </div>
        {questions.length === 0 && <p className="text-sm text-muted-foreground">No questions waiting.</p>}
        {questions.map((item) => (
          <div key={item.id} className="rounded-lg border p-3 space-y-2" data-testid={`hub-question-${item.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{KIND_LABEL[item.kind] ?? item.kind}</p>
              <Badge variant="secondary">{item.status === 'answered' ? 'Answered' : 'Open'}</Badge>
            </div>
            <p className="text-sm whitespace-pre-wrap">{item.question}</p>
            <Textarea
              value={answers[item.id] ?? item.answer ?? ''}
              onChange={(event) => setAnswers((current) => ({ ...current, [item.id]: event.target.value }))}
              placeholder="Write the rule or the next step"
              data-testid={`hub-answer-${item.id}`}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => { void save(item.id); }} data-testid={`hub-save-answer-${item.id}`}>Save Answer</Button>
              <Button type="button" variant="outline" onClick={() => { void addToSop(item.id); }} data-testid={`hub-add-to-sop-${item.id}`}>Add to SOP</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function DraftsTab({ drafts, employees, onChanged }: { drafts: Draft[]; employees: Employee[]; onChanged: () => void }) {
  const names = useMemo(() => new Map(employees.map((employee) => [employee.id, employee.displayName ?? employee.name])), [employees]);
  const [edits, setEdits] = useState<Record<number, Record<string, string>>>({});
  const measurementFlush = useMemo(() => new Map<number, () => Promise<void>>(), []);
  const focusId = Number(new URLSearchParams(window.location.search).get('draftId'));

  useEffect(() => {
    if (!Number.isInteger(focusId) || focusId <= 0) return;
    document.querySelector(`[data-testid="hub-draft-${focusId}"]`)?.scrollIntoView({ block: 'center' });
  }, [drafts, focusId]);

  const fieldValue = (draft: Draft, key: string) => {
    if (edits[draft.id]?.[key] !== undefined) return edits[draft.id][key];
    const value = draft.payload[key];
    if (value == null) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };

  const save = async (draft: Draft) => {
    const change = { ...draft.payload, ...(edits[draft.id] ?? {}) };
    try {
      await customFetch(`/api/ai-employee-drafts/${draft.id}`, { method: 'PATCH', body: JSON.stringify(change) });
      toast.success('Draft saved');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const convert = async (id: number) => {
    try {
      await measurementFlush.get(id)?.();
      await customFetch(`/api/ai-employee-drafts/${id}/convert`, { method: 'POST' });
      toast.success('Draft approved and converted');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const reject = async (id: number) => {
    try {
      await customFetch(`/api/ai-employee-drafts/${id}/reject`, { method: 'POST' });
      toast.success('Draft rejected');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Drafts waiting for approval</CardTitle>
        <CardDescription>
          Edit a draft, then Approve and Convert. Until then a campaign, template, customer, quote, or property measurement stays off the live pages. A text or email campaign stays unsent, and marketing sends still follow receive-texts, receive-emails, and unsubscribe. Reject leaves the live record unchanged.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {drafts.length === 0 && <p className="text-sm text-muted-foreground">No drafts waiting.</p>}
        {drafts.map((draft) => (
          <div key={draft.id} className={`rounded-lg border p-3 space-y-2 ${focusId === draft.id ? 'border-primary ring-2 ring-primary/30' : ''}`} data-testid={`hub-draft-${draft.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{draft.kind === 'area_change' && draft.payload.area === 'inventory' ? 'Inventory item' : draft.kind === 'area_change' && draft.payload.area === 'chemicals' ? 'Chemical product' : (KIND_LABEL[draft.kind] ?? draft.kind)}</p>
              <Badge variant="secondary">Waiting for approval</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{names.get(draft.employeeId) ?? 'AI employee'}</p>
            {draft.kind === 'property_measurement' ? (
              <MeasurementDraftReview
                draftId={draft.id}
                payload={draft.payload}
                onFlushReady={(flush) => { measurementFlush.set(draft.id, flush); }}
              />
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(draft.payload).filter(([key, value]) => !['recordKind', 'lineItems', 'templateKind', 'status', 'audience', 'purpose', 'measurements'].includes(key) && value !== null && value !== undefined).map(([key]) => (
                  <div key={key} className="space-y-1">
                    <Label>{key}</Label>
                    {key === 'photoUrl' && typeof draft.payload.photoUrl === 'string' && draft.payload.photoUrl.startsWith('/objects/') && (
                      <InventoryPhotoThumb photoUrl={String(draft.payload.photoUrl)} alt="Draft inventory photo" className="h-16 w-16 rounded border object-cover bg-muted" testId={`hub-draft-photo-${draft.id}`} />
                    )}
                    <Input
                      value={fieldValue(draft, key)}
                      onChange={(event) => setEdits((current) => ({ ...current, [draft.id]: { ...(current[draft.id] ?? {}), [key]: event.target.value } }))}
                      data-testid={`hub-draft-field-${draft.id}-${key}`}
                    />
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {draft.kind !== 'property_measurement' && (
                <Button type="button" variant="outline" onClick={() => { void save(draft); }} data-testid={`hub-draft-save-${draft.id}`}>Save edit</Button>
              )}
              <Button type="button" onClick={() => { void convert(draft.id); }} data-testid={`hub-draft-convert-${draft.id}`}>Approve and Convert</Button>
              <Button type="button" variant="outline" onClick={() => { void reject(draft.id); }} data-testid={`hub-draft-reject-${draft.id}`}>Reject</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function PlaybooksTab({ employees, sops, onChanged }: { employees: Employee[]; sops: Sop[]; onChanged: () => void }) {
  const [q, setQ] = useState('');
  const [source, setSource] = useState('all');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('general');
  const [sopSource, setSopSource] = useState('external');
  const [employeeId, setEmployeeId] = useState('none');
  const [editing, setEditing] = useState<Record<number, { title: string; body: string }>>({});

  const visible = sops.filter((sop) => {
    if (source !== 'all' && sop.source !== source) return false;
    if (!q.trim()) return true;
    const hay = `${sop.title} ${sop.body} ${sop.category}`.toLowerCase();
    return hay.includes(q.trim().toLowerCase());
  });

  const add = async () => {
    try {
      await customFetch('/api/ai-hub/sops', {
        method: 'POST',
        body: JSON.stringify({
          title, body, category, source: sopSource,
          employeeId: employeeId === 'none' ? null : Number(employeeId),
        }),
      });
      setTitle('');
      setBody('');
      toast.success('Playbook saved');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const save = async (sop: Sop) => {
    const next = editing[sop.id] ?? { title: sop.title, body: sop.body };
    try {
      await customFetch(`/api/ai-hub/sops/${sop.id}`, { method: 'PATCH', body: JSON.stringify(next) });
      toast.success('Playbook updated');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const remove = async (id: number) => {
    try {
      await customFetch(`/api/ai-hub/sops/${id}`, { method: 'DELETE' });
      toast.success('Playbook deleted');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const exportMarkdown = async () => {
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (source !== 'all') params.set('source', source);
      const markdown = await customFetch<string>(`/api/ai-hub/sops/export?${params.toString()}`, { responseType: 'text' });
      const blob = new Blob([typeof markdown === 'string' ? markdown : String(markdown)], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'playbooks.md';
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Playbooks</CardTitle>
        <CardDescription>Review and edit external playbooks. Export SOPs as Markdown when you need a copy outside the app.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="hub-sop-filter">Filter</Label>
            <Input id="hub-sop-filter" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search playbooks" data-testid="hub-sop-filter" />
          </div>
          <div className="space-y-1">
            <Label>Source</Label>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger data-testid="hub-sop-source-filter"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="external">External</SelectItem>
                <SelectItem value="internal">Internal</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button type="button" variant="outline" onClick={() => { void exportMarkdown(); }} data-testid="hub-export-sops">Export SOPs as Markdown</Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="hub-sop-title">Title</Label>
            <Input id="hub-sop-title" value={title} onChange={(event) => setTitle(event.target.value)} data-testid="hub-sop-title" />
          </div>
          <div className="space-y-1">
            <Label>Category</Label>
            <Input value={category} onChange={(event) => setCategory(event.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>Source</Label>
            <Select value={sopSource} onValueChange={setSopSource}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="external">External</SelectItem>
                <SelectItem value="internal">Internal</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>AI employee</Label>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Company</SelectItem>
                {employees.map((employee) => <SelectItem key={employee.id} value={String(employee.id)}>{employee.displayName ?? employee.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="hub-sop-body">Playbook</Label>
          <Textarea id="hub-sop-body" value={body} onChange={(event) => setBody(event.target.value)} data-testid="hub-sop-body" />
        </div>
        <Button type="button" onClick={() => { void add(); }} data-testid="hub-add-sop">Add playbook</Button>
        {visible.length === 0 && <p className="text-sm text-muted-foreground">No playbooks match this filter.</p>}
        {visible.map((sop) => (
          <div key={sop.id} className="rounded-lg border p-3 space-y-2" data-testid={`hub-sop-${sop.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="secondary">{sop.source}</Badge>
              <span className="text-xs text-muted-foreground">{sop.category}</span>
            </div>
            <Input
              value={editing[sop.id]?.title ?? sop.title}
              onChange={(event) => setEditing((current) => ({ ...current, [sop.id]: { title: event.target.value, body: current[sop.id]?.body ?? sop.body } }))}
            />
            <Textarea
              value={editing[sop.id]?.body ?? sop.body}
              onChange={(event) => setEditing((current) => ({ ...current, [sop.id]: { title: current[sop.id]?.title ?? sop.title, body: event.target.value } }))}
            />
            <div className="flex gap-2">
              <Button type="button" onClick={() => { void save(sop); }} data-testid={`hub-sop-save-${sop.id}`}>Save playbook</Button>
              <Button type="button" variant="outline" onClick={() => { void remove(sop.id); }} data-testid={`hub-sop-delete-${sop.id}`}>Delete</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
