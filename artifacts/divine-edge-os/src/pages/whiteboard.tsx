import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearch } from 'wouter';
import { customFetch, useListUsers, getListUsersQueryKey } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Pin, Archive, Send } from 'lucide-react';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';

type BoardScope = 'all' | 'company' | 'division' | 'personal' | 'inbox';

type Note = {
  id: number;
  scope: string;
  divisionId: number | null;
  title: string;
  body: string;
  color: string | null;
  pinned: boolean;
  reminderAt: string | null;
  remindGroup: boolean;
  createdById: number;
  createdByName: string | null;
  createdAt: string;
  recipients: Array<{ userId: number; name: string | null }>;
  replies: Array<{ id: number; authorName: string | null; body: string; createdAt: string }>;
};

type Boards = { company: boolean; personal: boolean; divisions: Array<{ id: number; name: string }> };

const COLORS = ['#fef3c7', '#dbeafe', '#dcfce7', '#fce7f3', '#ede9fe'];

function json(method: string, body?: unknown) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) };
}

export default function WhiteboardPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const search = useSearch();
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const [scope, setScope] = useState<BoardScope>('company');
  const [divisionId, setDivisionId] = useState<string>('');
  const [composerOpen, setComposerOpen] = useState(params.get('action') === 'create');
  const [selectedId, setSelectedId] = useState<number | null>(params.get('noteId') ? Number(params.get('noteId')) : null);
  const [reply, setReply] = useState('');

  const boards = useQuery({ queryKey: ['whiteboard-boards'], queryFn: () => customFetch<Boards>('/api/whiteboard/boards') });
  const notesQuery = useQuery({
    queryKey: ['whiteboard-notes', scope, divisionId],
    queryFn: () => {
      const search = new URLSearchParams();
      if (scope === 'inbox') search.set('inbox', '1');
      else search.set('scope', scope);
      if (scope === 'division' && divisionId) search.set('divisionId', divisionId);
      return customFetch<{ notes: Note[] }>(`/api/whiteboard/notes?${search.toString()}`);
    },
    enabled: scope !== 'division' || !!divisionId,
  });
  const selectedQuery = useQuery({
    queryKey: ['whiteboard-note', selectedId],
    queryFn: () => customFetch<Note>(`/api/whiteboard/notes/${selectedId}`),
    enabled: selectedId != null,
  });
  useEffect(() => {
    if (selectedQuery.isSuccess) void qc.invalidateQueries({ queryKey: ['staff-alerts'] });
  }, [qc, selectedQuery.isSuccess, selectedId]);

  useEffect(() => {
    const next = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const noteId = next.get('noteId');
    if (noteId) setSelectedId(Number(noteId));
    if (next.get('action') === 'create') setComposerOpen(true);
    if (next.get('action') === 'create' || noteId) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [search]);

  useEffect(() => {
    if (!divisionId && boards.data?.divisions[0]) setDivisionId(String(boards.data.divisions[0].id));
  }, [boards.data, divisionId]);

  const notes = notesQuery.data?.notes ?? [];
  const selected = selectedQuery.data ?? notes.find(note => note.id === selectedId) ?? null;

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ['whiteboard-notes'] });
    await qc.invalidateQueries({ queryKey: ['whiteboard-note'] });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Whiteboard</h1>
          <p className="text-sm text-muted-foreground mt-1">All notes you can access, plus company, division, and personal boards. Send a note like a message, or set a reminder.</p>
        </div>
        <Button onClick={() => setComposerOpen(true)} data-testid="button-new-note">New note</Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {(['all', 'company', 'division', 'personal', 'inbox'] as BoardScope[]).map(item => (
          <Button key={item} variant={scope === item ? 'default' : 'outline'} size="sm" onClick={() => setScope(item)} data-testid={`whiteboard-tab-${item}`}>
            {item === 'all' ? 'All notes' : item === 'company' ? 'Company' : item === 'division' ? 'My divisions' : item === 'personal' ? 'Mine' : 'Sent to me'}
          </Button>
        ))}
        {scope === 'division' && (
          <Select value={divisionId} onValueChange={setDivisionId}>
            <SelectTrigger className="w-48"><SelectValue placeholder="Division" /></SelectTrigger>
            <SelectContent>
              {(boards.data?.divisions ?? []).map(division => (
                <SelectItem key={division.id} value={String(division.id)}>{division.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {scope === 'division' && !(boards.data?.divisions.length) && (
        <p className="text-sm text-muted-foreground">No divisions are assigned to you yet.</p>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {notes.map(note => (
          <button
            key={note.id}
            type="button"
            onClick={() => setSelectedId(note.id)}
            className="text-left rounded-lg border p-4 shadow-sm hover:border-primary/40"
            style={{ background: note.color || undefined }}
            data-testid={`whiteboard-note-${note.id}`}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-medium">{note.title || 'Note'}</p>
              {note.pinned && <Pin className="h-4 w-4 text-muted-foreground" />}
            </div>
            <p className="text-sm mt-2 whitespace-pre-wrap line-clamp-5">{note.body}</p>
            <p className="text-xs text-muted-foreground mt-3">{note.createdByName} · {formatDistanceToNow(new Date(note.createdAt), { addSuffix: true })}</p>
            <div className="flex flex-wrap gap-2 mt-2">
              {note.recipients.length > 0 && <Badge variant="secondary">Sent to {note.recipients.length}</Badge>}
              {(note.replies?.length ?? 0) > 0 && <Badge variant="outline">{note.replies.length} {note.replies.length === 1 ? 'comment' : 'comments'}</Badge>}
            </div>
          </button>
        ))}
      </div>
      {!notesQuery.isLoading && notes.length === 0 && (
        <p className="text-sm text-muted-foreground">No notes on this board yet.</p>
      )}

      <NoteComposer
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        defaultScope={scope === 'inbox' || scope === 'all' ? 'company' : scope}
        defaultDivisionId={divisionId}
        divisions={boards.data?.divisions ?? []}
        onSaved={async () => { setComposerOpen(false); await refresh(); }}
      />

      <Sheet open={selectedId != null} onOpenChange={open => { if (!open) setSelectedId(null); }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{selected?.title || 'Note'}</SheetTitle>
          </SheetHeader>
          {selected && (
            <div className="space-y-4 mt-4">
              <p className="whitespace-pre-wrap text-sm">{selected.body}</p>
              <p className="text-xs text-muted-foreground">{selected.createdByName} · {formatDistanceToNow(new Date(selected.createdAt), { addSuffix: true })}</p>
              {selected.reminderAt && <p className="text-xs">Reminder: {new Date(selected.reminderAt).toLocaleString()}</p>}
              {selected.remindGroup === false && selected.reminderAt && <p className="text-xs text-muted-foreground">The reminder will not notify the group.</p>}
              {selected.recipients.length > 0 && (
                <p className="text-xs">Sent to {selected.recipients.map(r => r.name).filter(Boolean).join(', ')}</p>
              )}
              <div className="flex gap-2">
                {(selected.createdById === user?.id) && (
                  <>
                    <Button size="sm" variant="outline" onClick={async () => {
                      await customFetch(`/api/whiteboard/notes/${selected.id}`, json('PATCH', { pinned: !selected.pinned }));
                      await refresh();
                    }}><Pin className="h-4 w-4 mr-1" />{selected.pinned ? 'Unpin' : 'Pin'}</Button>
                    <Button size="sm" variant="outline" onClick={async () => {
                      await customFetch(`/api/whiteboard/notes/${selected.id}`, json('PATCH', { archived: true }));
                      setSelectedId(null);
                      await refresh();
                    }}><Archive className="h-4 w-4 mr-1" />Archive</Button>
                  </>
                )}
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Comments</p>
                {(selected.replies ?? []).length === 0 && (
                  <p className="text-xs text-muted-foreground">No comments yet.</p>
                )}
                {(selected.replies ?? []).map(item => (
                  <div key={item.id} className="rounded-md border p-2 text-sm" data-testid={`whiteboard-comment-${item.id}`}>
                    <p className="text-xs text-muted-foreground">{item.authorName}</p>
                    <p>{item.body}</p>
                  </div>
                ))}
                <Textarea value={reply} onChange={e => setReply(e.target.value)} placeholder="Add a comment" data-testid="input-note-comment" />
                <Button size="sm" data-testid="button-save-comment" onClick={async () => {
                  if (!reply.trim()) return;
                  try {
                    await customFetch(`/api/whiteboard/notes/${selected.id}/replies`, json('POST', { body: reply.trim() }));
                    setReply('');
                    await refresh();
                  } catch {
                    toast.error('Could not save the comment');
                  }
                }}>Comment</Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

export function NoteComposer({
  open, onClose, defaultScope, defaultDivisionId, divisions, onSaved,
}: {
  open: boolean;
  onClose: () => void;
  defaultScope: string;
  defaultDivisionId: string;
  divisions: Array<{ id: number; name: string }>;
  onSaved: () => Promise<void> | void;
}) {
  const { data: users = [] } = useListUsers({ query: { queryKey: getListUsersQueryKey(), enabled: open } });
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState(defaultScope === 'division' || defaultScope === 'personal' ? defaultScope : 'company');
  const [divisionId, setDivisionId] = useState(defaultDivisionId);
  const [reminderAt, setReminderAt] = useState('');
  const [recipientIds, setRecipientIds] = useState<number[]>([]);
  const [remindGroup, setRemindGroup] = useState(false);
  const [color, setColor] = useState(COLORS[0]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setScope(defaultScope === 'division' || defaultScope === 'personal' ? defaultScope : 'company');
      setDivisionId(defaultDivisionId);
    }
  }, [open, defaultScope, defaultDivisionId]);

  const people = useMemo(() => users.filter(person => person.role !== 'ai_employee'), [users]);

  async function save() {
    if (!body.trim()) { toast.error('Write the note first'); return; }
    setSaving(true);
    try {
      await customFetch('/api/whiteboard/notes', json('POST', {
        title: title.trim(),
        body: body.trim(),
        scope,
        divisionId: scope === 'division' ? Number(divisionId) : undefined,
        reminderAt: reminderAt ? new Date(reminderAt).toISOString() : undefined,
        recipientIds,
        remindGroup,
        color,
      }));
      toast.success(recipientIds.length ? 'Note saved and sent' : 'Note added');
      setTitle(''); setBody(''); setReminderAt(''); setRecipientIds([]); setRemindGroup(false);
      await onSaved();
    } catch {
      toast.error('Could not save the note');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={value => { if (!value) onClose(); }}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>New note</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 mt-4">
          <div>
            <Label>Title</Label>
            <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Optional title" />
          </div>
          <div>
            <Label>Note</Label>
            <Textarea value={body} onChange={e => setBody(e.target.value)} placeholder="Write the note" data-testid="input-note-body" />
          </div>
          <div>
            <Label>Board</Label>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="company">Company</SelectItem>
                <SelectItem value="division">Division</SelectItem>
                <SelectItem value="personal">Mine</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {scope === 'division' && (
            <Select value={divisionId} onValueChange={setDivisionId}>
              <SelectTrigger><SelectValue placeholder="Division" /></SelectTrigger>
              <SelectContent>
                {divisions.map(division => <SelectItem key={division.id} value={String(division.id)}>{division.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <div>
            <Label>Reminder</Label>
            <Input type="datetime-local" value={reminderAt} onChange={e => setReminderAt(e.target.value)} />
          </div>
          <div>
            <Label>Send to</Label>
            <div className="max-h-36 overflow-y-auto border rounded-md p-2 space-y-1">
              {people.map(person => (
                <label key={person.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={recipientIds.includes(person.id)}
                    onChange={e => setRecipientIds(ids => e.target.checked ? [...ids, person.id] : ids.filter(id => id !== person.id))}
                  />
                  {person.name}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={remindGroup}
              onChange={e => setRemindGroup(e.target.checked)}
              data-testid="checkbox-remind-group"
            />
            <span>
              <span className="font-medium">Remind the group</span>
              <span className="block text-xs text-muted-foreground">Turn this on to remind the selected people when the reminder time arrives. Sending a note still alerts the people it is for.</span>
            </span>
          </label>
          <div className="flex gap-2">
            {COLORS.map(value => (
              <button key={value} type="button" className="h-6 w-6 rounded-full border" style={{ background: value, outline: color === value ? '2px solid currentColor' : undefined }} onClick={() => setColor(value)} />
            ))}
          </div>
        </div>
        <SheetFooter className="mt-6">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving} data-testid="button-save-note">
            <Send className="h-4 w-4 mr-1" /> Save note
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
