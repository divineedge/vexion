import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { phoneInputValue } from '@/lib/phoneInput';

interface Person {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  receiveTexts: boolean;
  receiveEmails: boolean;
  notes: string | null;
}

const key = ['prospective-people'] as const;

export default function InterestedPeoplePage() {
  const { canManageOffice } = useAuth();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [receiveTexts, setReceiveTexts] = useState(true);
  const [receiveEmails, setReceiveEmails] = useState(true);
  const people = useQuery({ queryKey: key, enabled: canManageOffice, queryFn: () => customFetch<Person[]>('/api/prospective-people') });
  const create = useMutation({
    mutationFn: () => customFetch('/api/prospective-people', { method: 'POST', body: JSON.stringify({ name, phone, email, receiveTexts, receiveEmails }) }),
    onSuccess: () => { toast.success('Added to the interested list'); setName(''); setPhone(''); setEmail(''); qc.invalidateQueries({ queryKey: key }); },
    onError: (error: Error) => toast.error(error.message || 'Could not add this person'),
  });
  const save = useMutation({
    mutationFn: (person: Person) => customFetch(`/api/prospective-people/${person.id}`, { method: 'PATCH', body: JSON.stringify(person) }),
    onSuccess: () => { toast.success('Saved'); qc.invalidateQueries({ queryKey: key }); },
    onError: (error: Error) => toast.error(error.message || 'Could not save'),
  });
  if (!canManageOffice) return <p className="text-sm text-muted-foreground">Office managers and above keep the interested-person list.</p>;
  return (
    <div className="space-y-6" data-testid="page-interested-people">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Interested people</h1>
        <p className="text-muted-foreground mt-1">People who may want a job later. Stay in touch until they are looking for a job again. They are not customers and not employees.</p>
      </div>
      <Card>
        <CardContent className="grid gap-3 pt-6 md:grid-cols-2">
          <Input placeholder="Name" value={name} onChange={e => setName(e.target.value)} data-testid="input-interested-name" />
          <Input placeholder="Phone" value={phone} onChange={e => setPhone(phoneInputValue(e.target.value))} data-testid="input-interested-phone" />
          <Input placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} data-testid="input-interested-email" />
          <div className="flex items-center gap-4 text-sm">
            <label className="flex items-center gap-2"><Switch checked={receiveTexts} onCheckedChange={setReceiveTexts} data-testid="switch-interested-texts" /> Receive texts</label>
            <label className="flex items-center gap-2"><Switch checked={receiveEmails} onCheckedChange={setReceiveEmails} data-testid="switch-interested-emails" /> Receive emails</label>
          </div>
          <Button className="md:col-span-2 w-fit" disabled={create.isPending || !name.trim()} onClick={() => create.mutate()} data-testid="button-add-interested-person">Add person</Button>
        </CardContent>
      </Card>
      <div className="space-y-2" data-testid="list-interested-people">
        {(people.data ?? []).map(person => <PersonRow key={person.id} person={person} onSave={next => save.mutate(next)} />)}
        {!people.isLoading && (people.data ?? []).length === 0 && <p className="text-sm text-muted-foreground">No one is on the list yet.</p>}
      </div>
    </div>
  );
}

function PersonRow({ person, onSave }: { person: Person; onSave: (person: Person) => void }) {
  const [draft, setDraft] = useState(person);
  return (
    <div className="grid gap-2 rounded-lg border p-3 md:grid-cols-[1fr_1fr_1fr_auto]" data-testid={`interested-person-${person.id}`}>
      <Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} aria-label="Name" />
      <Input value={draft.phone ?? ''} onChange={e => setDraft({ ...draft, phone: phoneInputValue(e.target.value) })} aria-label="Phone" />
      <Input value={draft.email ?? ''} onChange={e => setDraft({ ...draft, email: e.target.value })} aria-label="Email" />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2"><Switch checked={draft.receiveTexts} onCheckedChange={checked => setDraft({ ...draft, receiveTexts: checked })} /> Texts</label>
        <label className="flex items-center gap-2"><Switch checked={draft.receiveEmails} onCheckedChange={checked => setDraft({ ...draft, receiveEmails: checked })} /> Emails</label>
        <Button size="sm" variant="outline" onClick={() => onSave(draft)}>Save</Button>
      </div>
    </div>
  );
}
