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

type AccessLevel = 'none' | 'view' | 'edit';
type Area = { id: string; label: string; description: string; canEdit: boolean };
type Employee = { id: number; name: string; email: string; isActive: boolean; areas: Record<string, AccessLevel> };
type ProviderChoice = { id: string; label: string; needsBaseUrl: boolean };
type Connection = { provider: string; label: string; enabled: boolean; hint: string; baseUrl: string | null; connected: true };
type Workspace = {
  areas: Area[];
  employees: Employee[];
  providers: { available: ProviderChoice[]; connections: Connection[] };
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
      <ProviderList available={data?.providers.available ?? []} connections={data?.providers.connections ?? []} onChanged={reload} />
    </div>
  );
}

function AiEmployeeList({ areas, employees, onChanged }: { areas: Area[]; employees: Employee[]; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);

  const add = async () => {
    setPending(true);
    try {
      await customFetch('/api/ai-employees', { method: 'POST', body: JSON.stringify({ name, email }) });
      setName('');
      setEmail('');
      toast.success('AI employee added with no area access');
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

  const setActive = async (employee: Employee, isActive: boolean) => {
    try {
      await customFetch(`/api/ai-employees/${employee.id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI employees</CardTitle>
        <CardDescription>
          An AI employee is a user in this business. A new one can view or edit nothing until you turn an area on.
          View does not include edit, and one area does not open another. They do not get a password or a staff login.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="ai-employee-name">Name</Label>
            <Input id="ai-employee-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Scheduling assistant" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ai-employee-email">Email</Label>
            <Input id="ai-employee-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="assistant@example.com" />
          </div>
          <Button type="button" onClick={() => { void add(); }} disabled={pending} data-testid="button-add-ai-employee">Add AI employee</Button>
        </div>
        {employees.length === 0 && <p className="text-sm text-muted-foreground">No AI employees yet.</p>}
        {employees.map((employee) => (
          <div key={employee.id} className="rounded-lg border p-4 space-y-3" data-testid={`ai-employee-${employee.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">{employee.name}</p>
                <p className="text-sm text-muted-foreground">{employee.email}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="secondary">AI employee</Badge>
                <Label htmlFor={`ai-active-${employee.id}`} className="text-sm">Active</Label>
                <Switch id={`ai-active-${employee.id}`} checked={employee.isActive} onCheckedChange={(checked) => { void setActive(employee, checked); }} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {areas.map((area) => (
                <div key={area.id} className="space-y-1">
                  <Label>{area.label}</Label>
                  <Select value={employee.areas[area.id] ?? 'none'} onValueChange={(value) => { void setArea(employee, area.id, value as AccessLevel); }}>
                    <SelectTrigger aria-label={`${area.label} access for ${employee.name}`} data-testid={`ai-area-${employee.id}-${area.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Off</SelectItem>
                      <SelectItem value="view">View</SelectItem>
                      {area.canEdit && <SelectItem value="edit">Edit</SelectItem>}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{area.description}</p>
                </div>
              ))}
            </div>
          </div>
        ))}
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
              <p className="font-medium capitalize">{connection.provider === 'custom' ? (connection.label || 'Other provider') : connection.provider}</p>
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
