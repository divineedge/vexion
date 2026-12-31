import { useMemo, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { MeasurementDraftReview } from '@/components/ai/MeasurementDraftReview';
import { InventoryPhotoThumb } from '@/components/inventory/InventoryPhotoThumb';
import { toast } from 'sonner';

export type DraftReviewField = {
  key: string;
  label: string;
  before: unknown;
  after: unknown;
  changed: boolean;
  image: boolean;
};

export type DraftReviewItem = {
  action: 'create' | 'edit';
  kind: string;
  recordName: string;
  recordId: number | null;
  stale: boolean;
  staleNote: string | null;
  applied: boolean;
  liveId: number | null;
  fields: DraftReviewField[];
  unchangedCount: number;
  payload: Record<string, unknown>;
};

export type DraftReview = {
  summary: string;
  bulk: boolean;
  changeCount: number;
  items: DraftReviewItem[];
};

export type ReviewableDraft = {
  id: number;
  kind: string;
  status: string;
  employeeId: number;
  payload: Record<string, unknown>;
  liveId: number | null;
  review?: DraftReview;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Something went wrong';
}

function displayValue(value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function imageSrc(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isHiddenReviewField(field: DraftReviewField): boolean {
  if (field.key === 'id' || /Ids?$/.test(field.key)) return true;
  if (['area', 'kind', 'employeeId', 'action', 'photoBase64', 'photoMimeType'].includes(field.key)) return true;
  if (field.image) return false;
  const after = field.after;
  if (typeof after === 'string' && (after.startsWith('/objects/') || after.startsWith('data:image/'))) return true;
  return false;
}

function visibleFields(fields: DraftReviewField[]): DraftReviewField[] {
  return fields.filter((field) => !isHiddenReviewField(field));
}

function fallbackReview(draft: ReviewableDraft): DraftReview {
  const name = typeof draft.payload.name === 'string' ? draft.payload.name : typeof draft.payload.title === 'string' ? draft.payload.title : 'this record';
  return {
    summary: draft.kind === 'bulk' ? 'Review several changes' : `Review ${name}`,
    bulk: draft.kind === 'bulk',
    changeCount: 1,
    items: [],
  };
}

function PhotoPreview({ value, alt }: { value: unknown; alt: string }) {
  const src = imageSrc(value);
  if (!src) return null;
  if (src.startsWith('/objects/')) {
    return <InventoryPhotoThumb photoUrl={src} alt={alt} className="h-16 w-16 rounded border object-cover bg-muted" />;
  }
  return <img src={src} alt={alt} className="h-16 w-16 rounded border object-cover" />;
}

function FieldValue({ field, side }: { field: DraftReviewField; side: 'before' | 'after' }) {
  const value = side === 'before' ? field.before : field.after;
  if (field.image && imageSrc(value)) {
    return <PhotoPreview value={value} alt={field.label} />;
  }
  return <span>{displayValue(value)}</span>;
}

function changeText(field: DraftReviewField): string {
  return `${displayValue(field.before)} to ${displayValue(field.after)}`;
}

export function AiDraftReviewCard({
  draft,
  employeeName,
  focused,
  testPrefix,
  onChanged,
  onReviewed,
  onFlushReady,
  beforeApprove,
}: {
  draft: ReviewableDraft;
  employeeName: string;
  focused?: boolean;
  testPrefix: string;
  onChanged: () => void;
  onReviewed?: () => void;
  onFlushReady?: (flush: () => Promise<void>) => void;
  beforeApprove?: () => Promise<void>;
}) {
  const review = draft.review ?? fallbackReview(draft);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [reviewed, setReviewed] = useState<'approved' | 'rejected' | null>(null);
  const measurement = draft.kind === 'property_measurement';
  const bulkCreates = review.bulk && review.items.length > 0 && review.items.every((item) => item.action === 'create');
  const createColumns = useMemo(() => {
    const keys: string[] = [];
    const images: string[] = [];
    for (const item of review.items) {
      for (const field of visibleFields(item.fields)) {
        if (keys.includes(field.key) || images.includes(field.key)) continue;
        const filled = review.items.some((row) => {
          const value = row.fields.find((entry) => entry.key === field.key)?.after;
          return value != null && value !== '';
        });
        if (!filled) continue;
        if (field.image) images.push(field.key);
        else keys.push(field.key);
      }
    }
    return [...images, ...keys];
  }, [review.items]);

  const fieldValue = (itemIndex: number, key: string, fallback: unknown) => {
    const editKey = `${itemIndex}:${key}`;
    if (edits[editKey] !== undefined) return edits[editKey];
    return fallback == null ? '' : typeof fallback === 'object' ? JSON.stringify(fallback) : String(fallback);
  };

  const save = async () => {
    try {
      if (draft.kind === 'bulk') {
        const changes = review.items.map((item, index) => {
          const next = { ...item.payload };
          for (const field of visibleFields(item.fields)) {
            const editKey = `${index}:${field.key}`;
            if (edits[editKey] !== undefined) next[field.key] = edits[editKey];
          }
          return next;
        });
        await customFetch(`/api/ai-employee-drafts/${draft.id}`, { method: 'PATCH', body: JSON.stringify({ changes }) });
      } else {
        const change = { ...draft.payload };
        for (const [key, value] of Object.entries(edits)) {
          const field = key.includes(':') ? key.split(':')[1] : key;
          change[field] = value;
        }
        await customFetch(`/api/ai-employee-drafts/${draft.id}`, { method: 'PATCH', body: JSON.stringify(change) });
      }
      toast.success('Draft saved');
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const convert = async () => {
    try {
      await beforeApprove?.();
      await customFetch(`/api/ai-employee-drafts/${draft.id}/convert`, { method: 'POST' });
      setReviewed('approved');
      toast.success('Draft approved and converted');
      onReviewed?.();
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const reject = async () => {
    try {
      await customFetch(`/api/ai-employee-drafts/${draft.id}/reject`, { method: 'POST' });
      setReviewed('rejected');
      toast.success('Draft rejected');
      onReviewed?.();
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  if (reviewed || (draft.status && draft.status !== 'pending')) {
    const label = reviewed === 'rejected' || draft.status === 'rejected' ? 'Rejected' : 'Approved';
    return (
      <div className="rounded-lg border p-4" data-testid={`${testPrefix}-draft-${draft.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">{review.summary}</p>
          <Badge variant="secondary" data-testid={`${testPrefix}-draft-approved-${draft.id}`}>{label}</Badge>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-lg border p-4 space-y-3 ${focused ? 'border-primary ring-2 ring-primary/30' : ''}`} data-testid={`${testPrefix}-draft-${draft.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium" data-testid={`${testPrefix}-draft-summary-${draft.id}`}>{review.summary}</p>
          <p className="text-xs text-muted-foreground">{employeeName} · {review.bulk ? `${review.changeCount} changes in one draft` : 'Waiting for approval'}</p>
        </div>
        <Badge variant="secondary">Waiting for approval</Badge>
      </div>

      {measurement ? (
        <MeasurementDraftReview
          draftId={draft.id}
          payload={draft.payload}
          onFlushReady={onFlushReady}
        />
      ) : bulkCreates ? (
        <div className="overflow-x-auto" data-testid={`${testPrefix}-draft-bulk-table-${draft.id}`}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Record</TableHead>
                {createColumns.map((key) => (
                  <TableHead key={key}>{review.items[0]?.fields.find((field) => field.key === key)?.label ?? key}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {review.items.map((item, index) => (
                <TableRow key={`${item.recordName}-${index}`}>
                  <TableCell className="font-medium">{item.recordName}</TableCell>
                  {createColumns.map((key) => {
                    const field = item.fields.find((entry) => entry.key === key);
                    return (
                      <TableCell key={key} className="min-w-[9rem] align-top">
                        <div className="space-y-1">
                          {field?.image ? <PhotoPreview value={field.after} alt={field.label} /> : (
                            <Input
                              className="min-w-[8rem]"
                              value={fieldValue(index, key, field?.after)}
                              onChange={(event) => setEdits((current) => ({ ...current, [`${index}:${key}`]: event.target.value }))}
                              data-testid={`${testPrefix}-draft-field-${draft.id}-${index}-${key}`}
                            />
                          )}
                        </div>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="space-y-3">
          {review.items.map((item, index) => (
            <div key={`${item.recordName}-${index}`} className="rounded-md border p-3 space-y-2" data-testid={`${testPrefix}-draft-item-${draft.id}-${index}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">{review.summary.startsWith('Link ') ? review.summary : item.action === 'edit' ? `Change ${item.recordName}` : `Add ${item.recordName}`}</p>
                {item.applied && <Badge variant="secondary">Already applied</Badge>}
              </div>
              {item.stale && (
                <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-sm text-amber-900" data-testid={`${testPrefix}-draft-stale-${draft.id}-${index}`}>
                   {item.staleNote ?? 'This record changed after the draft was made. Check the current values before you approve.'}
                </p>
              )}
              {item.kind === 'property_measurement' ? (
                <MeasurementDraftReview draftId={draft.id} payload={item.payload} />
              ) : (
                <div className="space-y-2">
                  {visibleFields(item.fields).map((field) => (
                    <div
                      key={field.key}
                      className={`grid gap-2 rounded-md p-2 sm:grid-cols-[10rem_1fr] ${field.changed && item.action === 'edit' ? 'bg-amber-50 ring-1 ring-amber-200' : ''}`}
                      data-testid={`${testPrefix}-draft-change-${draft.id}-${index}-${field.key}`}
                    >
                      <Label className="flex items-center gap-1">
                        {field.changed && item.action === 'edit' && <span aria-label="Changed field" data-testid={`${testPrefix}-draft-star-${draft.id}-${field.key}`}>★</span>}
                        {field.label}
                      </Label>
                      <div className="space-y-1">
                        {item.action === 'edit' && !field.image && (
                          <p className="text-sm" data-testid={`${testPrefix}-draft-diff-${draft.id}-${index}-${field.key}`}>
                            {changeText(field)}
                          </p>
                        )}
                        {field.image ? (
                          <div className="flex flex-wrap items-center gap-3">
                            {item.action === 'edit' && imageSrc(field.before) ? (
                              <div>
                                <p className="text-xs text-muted-foreground">Current photo</p>
                                <PhotoPreview value={field.before} alt={`${field.label} now`} />
                              </div>
                            ) : null}
                            <div>
                              {item.action === 'edit' && <p className="text-xs text-muted-foreground">New photo</p>}
                              <FieldValue field={{ ...field, after: fieldValue(index, field.key, field.after) }} side="after" />
                            </div>
                          </div>
                        ) : item.action === 'create' ? (
                          <p className="text-sm">{displayValue(field.after)}</p>
                        ) : null}
                        {!field.image && (
                          <Input
                            value={fieldValue(index, field.key, field.after)}
                            onChange={(event) => setEdits((current) => ({ ...current, [`${index}:${field.key}`]: event.target.value }))}
                            data-testid={`${testPrefix}-draft-field-${draft.id}-${field.key}`}
                          />
                        )}
                      </div>
                    </div>
                  ))}
                  {item.unchangedCount > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {item.unchangedCount} unchanged fields hidden
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!measurement && (
          <Button type="button" variant="outline" onClick={() => { void save(); }} data-testid={`${testPrefix}-draft-save-${draft.id}`}>Save edit</Button>
        )}
        <Button type="button" onClick={() => { void convert(); }} data-testid={`${testPrefix}-draft-convert-${draft.id}`}>Approve</Button>
        <Button type="button" variant="outline" onClick={() => { void reject(); }} data-testid={`${testPrefix}-draft-reject-${draft.id}`}>Reject</Button>
      </div>
    </div>
  );
}
