import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AiPermissionHelp } from '@/components/settings/AiPermissionHelp';
import { AiPermissionGrid, type AccessLevel } from '@/components/settings/AiPermissionGrid';
import { AiEmployeeCodesDialog, AiEmployeeCredentialPanel, type AiEmployeeCredentialPublic, type RevealedCodes } from '@/components/settings/AiEmployeeCredentials';
type Area = { id: string; label: string; description: string; canEdit: boolean; group?: string };
type Employee = { id: number; name: string; displayName?: string; email: string; isActive: boolean; role: string; jobRole: string | null; areas: Record<string, AccessLevel>; reportAmounts?: boolean; credentials?: AiEmployeeCredentialPublic | null };
const JOB_ROLES = [
  { id: 'office_manager', label: 'Office manager' },
  { id: 'department_manager', label: 'Department manager' },
  { id: 'crew_manager', label: 'Crew manager' },
  { id: 'technician', label: 'Technician' },
] as const;
type ProviderChoice = { id: string; label: string; needsBaseUrl: boolean };
type Connection = { provider: string; label: string; enabled: boolean; hint: string; baseUrl: string | null; connected: true };
type Workspace = {
  areas: Area[];
  employees: Employee[];
  providers: { available: ProviderChoice[]; connections: Connection[] };
  autoAdd?: boolean;
};

const workspaceKey = ['ai-employees'] as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

export default function AiEmployeeSettings() {
  const queryClient = useQueryClient();
  const workspace = useQuery({
    queryKey: workspaceKey,
    queryFn: () => customFetch<Workspace>('/api/ai-employees'),
  });
  const reload = () => queryClient.invalidateQueries({ queryKey: workspaceKey });
  const data = workspace.data;

  return (
    <div className="space-y-6" data-testid="ai-employee-settings">
      <AiEmployeeList areas={data?.areas ?? []} employees={data?.employees ?? []} onChanged={reload} />
      <AutoAddSetting autoAdd={data?.autoAdd === true} onChanged={reload} />
      <ProviderList available={data?.providers.available ?? []} connections={data?.providers.connections ?? []} onChanged={reload} />
    </div>
  );
}

function AiEmployeeList({ areas, employees, onChanged }: { areas: Area[]; employees: Employee[]; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [jobRole, setJobRole] = useState('technician');
  const [pending, setPending] = useState(false);
  const [revealed, setRevealed] = useState<RevealedCodes | null>(null);

  const add = async () => {
    setPending(true);
    try {
      const created = await customFetch<{ name: string; displayName?: string; apiCode?: string; accessCode?: string }>('/api/ai-employees', { method: 'POST', body: JSON.stringify({ name, displayName: name, jobRole }) });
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

  const setArea = async (employee: Employee, areaId: string, level: AccessLevel) => {
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ areas: { [areaId]: level } }),
      });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const setReportAmounts = async (employee: Employee, enabled: boolean) => {
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ reportAmounts: enabled }),
      });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const setActive = async (employee: Employee, isActive: boolean) => {
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const setJob = async (employee: Employee, nextRole: string) => {
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, { method: 'PATCH', body: JSON.stringify({ jobRole: nextRole }) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const rename = async (employee: Employee, displayName: string) => {
    const next = displayName.trim();
    if (!next || next === employee.name) return;
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, { method: 'PATCH', body: JSON.stringify({ displayName: next }) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>AI employees</CardTitle>
            <CardDescription>
              An AI employee is a user in this business. A new one can read or write nothing until you turn an area on.
              Read is view only. Write can create or change records. Draft write prepares a change that waits for an employee to approve.
              One area does not open another. They do not get a password or a staff login. The AI cannot see the program, keys, or admin tools.
              Each employee gets its own API code and access code. Those codes are shown once and can be changed later.
            </CardDescription>
          </div>
          <AiPermissionHelp />
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="ai-employee-name">Display name</Label>
            <Input id="ai-employee-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Scheduling assistant" />
          </div>
          <div className="space-y-1">
            <Label>Role</Label>
            <Select value={jobRole} onValueChange={setJobRole}>
              <SelectTrigger data-testid="ai-employee-job-role"><SelectValue /></SelectTrigger>
              <SelectContent>
                {JOB_ROLES.map((role) => <SelectItem key={role.id} value={role.id}>{role.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button type="button" onClick={() => { void add(); }} disabled={pending} data-testid="button-add-ai-employee">Add AI employee</Button>
        </div>
        {employees.length === 0 && <p className="text-sm text-muted-foreground">No AI employees yet.</p>}
        {employees.map((employee) => (
          <div key={employee.id} className="rounded-lg border p-4 space-y-3" data-testid={`ai-employee-${employee.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-2 min-w-[16rem]">
                <Label htmlFor={`ai-display-${employee.id}`}>Display name</Label>
                <Input id={`ai-display-${employee.id}`} defaultValue={employee.displayName ?? employee.name} onBlur={(event) => { void rename(employee, event.target.value); }} data-testid={`ai-display-name-${employee.id}`} />
                <div className="space-y-1">
                  <Label>Role</Label>
                  <Select value={employee.jobRole ?? undefined} onValueChange={(value) => { void setJob(employee, value); }}>
                    <SelectTrigger data-testid={`ai-job-role-${employee.id}`}><SelectValue placeholder="Choose a role" /></SelectTrigger>
                    <SelectContent>
                      {JOB_ROLES.map((role) => <SelectItem key={role.id} value={role.id}>{role.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">This role is a label. It does not give a staff login or code access.</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="secondary">AI employee</Badge>
                <Label htmlFor={`ai-active-${employee.id}`} className="text-sm">Active</Label>
                <Switch id={`ai-active-${employee.id}`} checked={employee.isActive} onCheckedChange={(checked) => { void setActive(employee, checked); }} />
              </div>
            </div>
            <AiEmployeeCredentialPanel
              employeeId={employee.id}
              employeeName={employee.displayName ?? employee.name}
              credentials={employee.credentials}
              basePath="/api/ai-employees"
              onChanged={onChanged}
              onRevealed={setRevealed}
            />
            <AiPermissionGrid
              employeeId={employee.id}
              employeeName={employee.name}
              areas={areas}
              values={employee.areas}
              testPrefix="ai"
              onChange={(areaId, level) => { void setArea(employee, areaId, level); }}
              reportAmounts={employee.reportAmounts === true}
              onReportAmounts={(enabled) => { void setReportAmounts(employee, enabled); }}
            />
          </div>
        ))}
      </CardContent>
      <AiEmployeeCodesDialog revealed={revealed} onClose={() => setRevealed(null)} />
    </Card>
  );
}

function AutoAddSetting({ autoAdd, onChanged }: { autoAdd: boolean; onChanged: () => void }) {
  const setAutoAdd = async (checked: boolean) => {
    try {
      await customFetch('/api/ai-employee-settings', { method: 'PATCH', body: JSON.stringify({ autoAdd: checked }) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Automatic add</CardTitle>
        <CardDescription>
          A draft customer, job, job price, invoice, or estimate stays off the customer page, schedule, billing, and portal until an admin approves it.
          Pending drafts show on the dashboard and Tasks. Approve and Convert them from the AI Employees Hub.
          Turn automatic add on if this company wants those records added without a check.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div>
            <p className="font-medium">Automatic add</p>
            <p className="text-sm text-muted-foreground">{autoAdd ? 'New AI records are added immediately.' : 'An admin checks every AI record first.'}</p>
          </div>
          <Switch checked={autoAdd} onCheckedChange={(checked) => { void setAutoAdd(checked); }} data-testid="ai-auto-add" />
        </div>
      </CardContent>
    </Card>
  );
}

function ProviderList({ available, connections, onChanged }: { available: ProviderChoice[]; connections: Connection[]; onChanged: () => void }) {
  const [provider, setProvider] = useState('openai');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [pending, setPending] = useState(false);
  const selected = available.find((item) => item.id === provider);

  const connect = async () => {
    setPending(true);
    try {
      await customFetch(`/api/ai-providers/${provider}`, {
        method: 'PUT',
        body: JSON.stringify({ label, apiKey, baseUrl: selected?.needsBaseUrl ? baseUrl : undefined, enabled: true }),
      });
      setApiKey('');
      setLabel('');
      setBaseUrl('');
      toast.success('Provider connected for this business');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };

  const disconnect = async (id: string) => {
    try {
      await customFetch(`/api/ai-providers/${id}`, { method: 'DELETE' });
      toast.success('Provider disconnected');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI providers</CardTitle>
        <CardDescription>
          The key is stored for this business only and is not sent back to the browser.
          If a provider is not connected, an AI employee cannot call out.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {connections.map((connection) => (
          <div key={connection.provider} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3" data-testid={`ai-provider-${connection.provider}`}>
            <div>
              <p className="font-medium">{connection.provider === 'custom' ? (connection.label || 'Other provider') : (available.find((item) => item.id === connection.provider)?.label ?? connection.provider)}</p>
              <p className="text-sm text-muted-foreground">{connection.enabled ? 'Connected' : 'Paused'} · {connection.hint}</p>
              {connection.baseUrl && <p className="text-xs text-muted-foreground">{connection.baseUrl}</p>}
            </div>
            <Button type="button" variant="outline" onClick={() => { void disconnect(connection.provider); }}>Disconnect</Button>
          </div>
        ))}
        {connections.length === 0 && <p className="text-sm text-muted-foreground">No provider connected. AI employees cannot call out.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Provider</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger data-testid="ai-provider-choice"><SelectValue /></SelectTrigger>
              <SelectContent>
                {available.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ai-provider-label">Label</Label>
            <Input id="ai-provider-label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Optional" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ai-provider-key">API key</Label>
            <Input id="ai-provider-key" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} data-testid="ai-provider-key" />
          </div>
          {selected?.needsBaseUrl && (
            <div className="space-y-1">
              <Label htmlFor="ai-provider-url">HTTPS address</Label>
              <Input id="ai-provider-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://example.com/v1/chat/completions" />
            </div>
          )}
        </div>
        <Button type="button" onClick={() => { void connect(); }} disabled={pending} data-testid="button-connect-ai-provider">Connect provider</Button>
      </CardContent>
    </Card>
  );
}
