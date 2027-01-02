/**
 * Rolling call and dispatch notes for a customer or a property.
 * Each saved note stays in the history. A later note never overwrites an earlier one.
 */
import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Phone, Plus, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';

export type CallDispatchNote = {
  id: number;
  authorId: number;
  authorName: string;
  customerId: number;
  customerName: string | null;
  propertyId: number | null;
  propertyAddress: string | null;
  targetType: 'customer' | 'property';
  kind: 'call' | 'dispatch';
  body: string;
  createdAt: string;
};

type PropertyOption = { id: number; address: string | null };

export function CallDispatchNotesPanel({
  customerId,
  propertyId,
  properties = [],
}: {
  customerId: number;
  propertyId?: number;
  properties?: PropertyOption[];
}) {
  const qc = useQueryClient();
  const lockedToProperty = propertyId != null;
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'call' | 'dispatch'>('call');
  const [target, setTarget] = useState(lockedToProperty ? `property:${propertyId}` : 'customer');
  const [body, setBody] = useState('');

  const queryKey = lockedToProperty
    ? ['call-dispatch-notes', 'property', propertyId]
    : ['call-dispatch-notes', 'customer', customerId];

  const { data: notes = [], isLoading } = useQuery<CallDispatchNote[]>({
    queryKey,
    queryFn: () => customFetch<CallDispatchNote[]>(
      lockedToProperty
        ? `/api/call-dispatch-notes?propertyId=${propertyId}`
        : `/api/call-dispatch-notes?customerId=${customerId}`,
    ),
    enabled: lockedToProperty ? !!propertyId : !!customerId,
  });

  const addNote = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = { kind, body: body.trim(), customerId };
      if (lockedToProperty) payload.propertyId = propertyId;
      else if (target.startsWith('property:')) payload.propertyId = Number(target.slice('property:'.length));
      return customFetch<CallDispatchNote>('/api/call-dispatch-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      toast.success(kind === 'dispatch' ? 'Dispatch note added' : 'Call note added');
      setBody('');
      setAdding(false);
      qc.invalidateQueries({ queryKey: ['call-dispatch-notes'] });
    },
    onError: () => toast.error('Failed to add note'),
  });

  const targetChoices = useMemo(() => {
    if (lockedToProperty) return [];
    return [
      { value: 'customer', label: 'This customer' },
      ...properties.map((property) => ({ value: `property:${property.id}`, label: property.address || `Property #${property.id}` })),
    ];
  }, [lockedToProperty, properties]);

  const handleSubmit = () => {
    if (!body.trim()) { toast.error('Note cannot be empty'); return; }
    addNote.mutate();
  };

  return (
    <div className="space-y-3" data-testid="call-dispatch-notes-panel">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Call and dispatch notes</p>
          <p className="text-xs text-muted-foreground">Every note is kept. Older notes stay in the history.</p>
        </div>
        {!adding && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs gap-1"
            title="Add a call note or a dispatch note"
            data-testid="button-add-call-dispatch-note"
            onClick={() => setAdding(true)}
          >
            <Plus className="w-3 h-3" /> Add note
          </Button>
        )}
      </div>

      {adding && (
        <div className="rounded-lg border p-3 space-y-2 bg-muted/30">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Select value={kind} onValueChange={(value) => setKind(value as 'call' | 'dispatch')}>
              <SelectTrigger className="h-8 text-xs" data-testid="select-call-dispatch-kind" title="Choose call note or dispatch note">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="call">Call note</SelectItem>
                <SelectItem value="dispatch">Dispatch note</SelectItem>
              </SelectContent>
            </Select>
            {!lockedToProperty && (
              <Select value={target} onValueChange={setTarget}>
                <SelectTrigger className="h-8 text-xs" data-testid="select-call-dispatch-target" title="Put this note on the customer or a property">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {targetChoices.map((choice) => (
                    <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <Textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={kind === 'dispatch' ? 'Dispatch note…' : 'Call note…'}
            rows={3}
            className="text-sm resize-none"
            autoFocus
            maxLength={4000}
            data-testid="input-call-dispatch-note-body"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) handleSubmit();
            }}
          />
          <div className="flex items-center justify-between">
            <span className={`text-[10px] text-muted-foreground ${body.length > 3600 ? 'text-amber-500' : ''}`}>
              {body.length}/4000
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={addNote.isPending || !body.trim()}
                onClick={handleSubmit}
                data-testid="button-save-call-dispatch-note"
                title="Save this note and keep earlier notes"
              >
                {addNote.isPending ? 'Saving…' : 'Save note'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={() => { setBody(''); setAdding(false); }}
                title="Discard this note"
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-xs text-muted-foreground py-2">Loading notes…</p>
      ) : notes.length === 0 ? (
        !adding && <p className="text-sm text-muted-foreground italic py-1">No call or dispatch notes yet.</p>
      ) : (
        <div className="space-y-2">
          {notes.map((note) => (
            <div
              key={note.id}
              className="rounded-lg border bg-muted/20 px-3 py-2.5 space-y-1"
              data-testid={`call-dispatch-note-${note.id}`}
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide rounded px-1.5 py-0.5 border">
                  {note.kind === 'dispatch' ? <Truck className="w-3 h-3" /> : <Phone className="w-3 h-3" />}
                  {note.kind === 'dispatch' ? 'Dispatch' : 'Call'}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {note.targetType === 'property'
                    ? `Property${note.propertyAddress ? ` · ${note.propertyAddress}` : ''}`
                    : 'Customer'}
                </span>
                <span className="text-xs font-medium truncate" title={note.authorName}>{note.authorName}</span>
                <span className="text-[10px] text-muted-foreground shrink-0" title={new Date(note.createdAt).toLocaleString()}>
                  {format(new Date(note.createdAt), 'MMM d, yyyy · h:mm a')}
                </span>
              </div>
              <p className="text-sm whitespace-pre-wrap break-words">{note.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
