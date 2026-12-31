import React, { useState, useEffect } from 'react';
import { useLocation } from 'wouter';
import { useAuth } from '@/contexts/AuthContext';
import { useListTasks, useBulkArchiveTasks, useUpdateTask, getListTasksQueryKey, type InternalTask } from '@workspace/api-client-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Plus, ListTodo, Calendar, Link2, Archive, CheckCircle2 } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { TaskFormDrawer } from '@/components/tasks/TaskFormDrawer';
import { TaskActions } from '@/components/tasks/TaskActions';
import {
  TASK_PRIORITIES, TASK_STATUSES, priorityBadgeClass, statusBadgeClass, roleBucketLabel,
} from '@/lib/taskConstants';
import { Label } from '@/components/ui/label';

function QuickCompleteButton({ task }: { task: InternalTask }) {
  const qc = useQueryClient();
  const updateTask = useUpdateTask({
    mutation: {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getListTasksQueryKey() }); toast.success('Marked done'); },
      onError: () => toast.error('Failed'),
    },
  });
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 w-7 p-0 text-muted-foreground hover:text-emerald-600 hover:bg-emerald-50 shrink-0"
      title="Mark done"
      disabled={updateTask.isPending}
      onClick={() => updateTask.mutate({ id: task.id, data: { status: 'done' } })}
    >
      <CheckCircle2 className="w-4 h-4" />
    </Button>
  );
}

function TaskContextLink({ task }: { task: InternalTask }) {
  const [, navigate] = useLocation();
  const ctx = task as any;
  const href = ctx.contextType === 'job' ? '/schedule'
    : ctx.contextType === 'customer' ? `/customers/${ctx.contextId}`
    : ctx.contextType === 'property' ? `/properties/${ctx.contextId}`
    : ctx.contextType === 'equipment' ? '/equipment'
    : null;
  if (!href) return <span className="flex items-center gap-1"><Link2 className="w-3 h-3" /> {task.contextLabel}</span>;
  return (
    <button
      className="flex items-center gap-1 hover:underline text-primary text-sm"
      onClick={e => { e.stopPropagation(); navigate(href); }}
    >
      <Link2 className="w-3 h-3" /> {task.contextLabel}
    </button>
  );
}

type AiDraft = { id: number; kind: string; status: string; employeeId: number; payload: Record<string, unknown> };

const DRAFT_KIND: Record<string, string> = {
  customer: 'Customer', customer_update: 'Customer change', lead: 'Lead', lead_update: 'Lead change', estimate: 'Quote', invoice: 'Invoice',
  job: 'Job', job_update: 'Job change', job_price: 'Job price', equipment_update: 'Equipment change',
  service_update: 'Service change', pricing_update: 'Price change', campaign: 'Campaign', broadcast: 'Text or email campaign',
  message_template: 'Template', quote_link: 'Quote link', task: 'Task',
  area_change: 'Area change',
  property_measurement: 'Property measurement',
};

function draftTitle(draft: AiDraft): string {
  const name = typeof draft.payload.name === 'string' ? draft.payload.name.trim() : '';
  const description = typeof draft.payload.description === 'string' ? draft.payload.description.trim() : '';
  const title = typeof draft.payload.title === 'string' ? draft.payload.title.trim() : '';
  if (draft.kind === 'customer' && name) return name;
  if ((draft.kind === 'customer_update' || draft.kind === 'lead_update') && name) return `Change ${name}`;
  if (draft.kind === 'estimate' && description) return description;
  if ((draft.kind === 'job' || draft.kind === 'job_update') && title) return title;
  if ((draft.kind === 'equipment_update' || draft.kind === 'service_update' || draft.kind === 'task' || draft.kind === 'campaign' || draft.kind === 'broadcast' || draft.kind === 'message_template') && (name || title)) return name || title;
  if (draft.kind === 'area_change' && draft.payload.area === 'inventory') return name ? `${draft.payload.recordId ? 'Review' : 'Add'} inventory item ${name}` : 'Inventory item';
  if (draft.kind === 'area_change' && draft.payload.area === 'chemicals') return name ? `${draft.payload.recordId ? 'Review' : 'Add'} chemical ${name}` : 'Chemical product';
  return DRAFT_KIND[draft.kind] ?? draft.kind;
}

export default function TasksPage() {
  const { user, isOwner, isManager, isDepartmentManager, canManageOffice } = useAuth();
  const isAdmin = isOwner || isManager || isDepartmentManager;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [pageTab, setPageTab] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'ai-drafts' ? 'ai-drafts' : 'internal');
  const draftsQuery = useQuery({
    queryKey: ['ai-employee-drafts'],
    queryFn: () => customFetch<{ drafts: AiDraft[] }>('/api/ai-employee-drafts'),
    enabled: canManageOffice,
  });
  const pendingDrafts = draftsQuery.data?.drafts ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [prefillData, setPrefillData] = useState<{ title?: string; description?: string; contextType?: string } | null>(null);

  // Open create drawer when arriving via quick-add shortcut (?action=create) or prefill from another page
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'create' || params.get('prefill')) {
      const prefill = params.get('prefill');
      if (prefill) {
        try {
          setPrefillData(JSON.parse(decodeURIComponent(prefill)));
        } catch {}
      }
      setCreateOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const [scope, setScope] = useState<'mine' | 'all'>(isAdmin ? 'all' : 'mine');
  const [statusFilter, setStatusFilter] = useState('__open__');
  const [priorityFilter, setPriorityFilter] = useState('__all__');
  const [assigneeFilter, setAssigneeFilter] = useState('__all__');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const listParams = {
    scope,
    ...(statusFilter !== '__all__' && statusFilter !== '__open__' ? { status: statusFilter } : {}),
    ...(priorityFilter !== '__all__' ? { priority: priorityFilter } : {}),
    ...(isAdmin && showArchived ? { includeArchived: true } : {}),
  };

  const { data: tasks = [], isLoading } = useListTasks(
    listParams,
    { query: { queryKey: getListTasksQueryKey(listParams) } },
  );

  const visibleTasks = (() => {
    let filtered = tasks;
    if (statusFilter === '__open__') {
      filtered = filtered.filter(t => t.status === 'open' || t.status === 'in_progress');
    }
    if (!showArchived) {
      filtered = filtered.filter(t => !t.archivedAt);
    } else if (showArchived) {
      filtered = filtered.filter(t => !!t.archivedAt);
    }
    if (assigneeFilter !== '__all__') {
      filtered = filtered.filter(t => {
        const uid = (t as any).assignedToUserId;
        const key = uid != null ? `id:${uid}` : `role:${t.assignedToRole}`;
        return key === assigneeFilter;
      });
    }
    return filtered;
  })();

  const [taskSort, setTaskSort] = useState<'priority' | 'due' | 'created'>('priority');
  const sorted = [...visibleTasks].sort((a, b) => {
    if (taskSort === 'due') {
      const aD = (a as any).dueDate ? new Date((a as any).dueDate).getTime() : Infinity;
      const bD = (b as any).dueDate ? new Date((b as any).dueDate).getTime() : Infinity;
      return aD - bD;
    }
    if (taskSort === 'created') return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    const order: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
    return (order[a.priority] ?? 2) - (order[b.priority] ?? 2) || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  const bulkArchive = useBulkArchiveTasks({
    mutation: {
      onSuccess: (res) => {
        qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
        toast.success(`${res.archived} task${res.archived === 1 ? '' : 's'} archived`);
        setSelected(new Set());
        setArchiveConfirmOpen(false);
      },
      onError: (err: any) => toast.error(err?.message ?? 'Failed to archive tasks'),
    },
  });

  const allIds = sorted.map(t => t.id);
  const allSelected = allIds.length > 0 && allIds.every(id => selected.has(id));
  const someSelected = selected.size > 0;

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(allIds));
    }
  }

  function toggleOne(id: number) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Clear selection when filter changes
  function changeScope(v: 'mine' | 'all') { setScope(v); setSelected(new Set()); }
  function changeStatus(v: string) { setStatusFilter(v); setSelected(new Set()); }
  function changePriority(v: string) { setPriorityFilter(v); setSelected(new Set()); }
  function toggleShowArchived() { setShowArchived(prev => !prev); setSelected(new Set()); }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Tasks</h1>
          <p className="text-muted-foreground mt-1">Internal to-dos — separate from customer jobs. Assign, track, and close the loop.</p>
        </div>
        <Button className="gap-2" title="Create a new internal task" onClick={() => setCreateOpen(true)}>
          <Plus className="w-4 h-4" /> New Task
        </Button>
      </div>

      {canManageOffice && (
        <Tabs value={pageTab} onValueChange={setPageTab}>
          <TabsList>
            <TabsTrigger value="internal" data-testid="tasks-tab-internal">Internal tasks</TabsTrigger>
            <TabsTrigger value="ai-drafts" data-testid="tasks-tab-ai-drafts">
              AI drafts{pendingDrafts.length > 0 ? ` (${pendingDrafts.length})` : ''}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="ai-drafts" className="mt-4">
            <AiDraftAlerts
              drafts={pendingDrafts}
              loading={draftsQuery.isLoading}
              onOpenHub={(draftId) => navigate(`/ai-employees?tab=drafts&draftId=${draftId}`)}
              onChanged={() => {
                void qc.invalidateQueries({ queryKey: ['ai-employee-drafts'] });
                void qc.invalidateQueries({ queryKey: ['ai-employee-drafts-badge'] });
                void qc.invalidateQueries({ queryKey: ['operations-dashboard'] });
                void qc.invalidateQueries({ queryKey: ['ai-hub'] });
              }}
            />
          </TabsContent>
        </Tabs>
      )}

      {(!canManageOffice || pageTab === 'internal') && (
      <Card>
        <CardContent className="p-0">
          <div className="p-4 border-b flex items-center gap-3 flex-wrap">
            {isAdmin && (
              <Select value={scope} onValueChange={v => changeScope(v as 'mine' | 'all')}>
                <SelectTrigger className="w-40" title="Filter by task scope"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Tasks</SelectItem>
                  <SelectItem value="mine">My Tasks</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Select value={statusFilter} onValueChange={changeStatus}>
              <SelectTrigger className="w-40" title="Filter by task status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__open__">Open + In Progress</SelectItem>
                <SelectItem value="__all__">All statuses</SelectItem>
                {TASK_STATUSES.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={priorityFilter} onValueChange={changePriority}>
              <SelectTrigger className="w-36" title="Filter by priority"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All priorities</SelectItem>
                {TASK_PRIORITIES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {isAdmin && scope === 'all' && (() => {
              const assignees = Array.from(
                new Map(tasks.map(t => {
                  const uid = (t as any).assignedToUserId;
                  const key = uid != null ? `id:${uid}` : `role:${t.assignedToRole}`;
                  return [key, { key, label: (t as any).assignedToName ?? roleBucketLabel(t.assignedToRole) }];
                })).values()
              );
              return assignees.length > 1 ? (
                <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
                  <SelectTrigger className="w-40" title="Filter by assignee"><SelectValue placeholder="All assignees" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All assignees</SelectItem>
                    {assignees.map(a => <SelectItem key={a.key} value={a.key}>{a.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null;
            })()}
            <Select value={taskSort} onValueChange={v => setTaskSort(v as typeof taskSort)}>
              <SelectTrigger className="w-36" title="Sort tasks"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="priority">Sort: Priority</SelectItem>
                <SelectItem value="due">Sort: Due Date</SelectItem>
                <SelectItem value="created">Sort: Newest</SelectItem>
              </SelectContent>
            </Select>

            {isAdmin && (
              <div className="flex items-center gap-2 ml-auto">
                <Checkbox
                  id="show-archived"
                  checked={showArchived}
                  onCheckedChange={toggleShowArchived}
                />
                <Label htmlFor="show-archived" className="text-sm cursor-pointer select-none">
                  Show archived
                </Label>
              </div>
            )}
            {isAdmin && someSelected && !showArchived && (
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">{selected.size} selected</span>
                <Button size="sm" variant="outline" className="gap-1.5 h-8" onClick={() => setArchiveConfirmOpen(true)} disabled={bulkArchive.isPending}>
                  <Archive className="w-3.5 h-3.5" /> Archive selected
                </Button>
              </div>
            )}
          </div>

          {/* Select-all bar — only for admins viewing active tasks */}
          {isAdmin && !showArchived && sorted.length > 0 && (
            <div className="px-4 py-2 border-b bg-muted/30 flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={allSelected}
                onCheckedChange={toggleAll}
                aria-label="Select all tasks"
              />
              <span>{allSelected ? 'Deselect all' : `Select all ${sorted.length}`}</span>
            </div>
          )}

          <div className="divide-y">
            {isLoading ? (
              <div className="py-10 text-center text-muted-foreground">Loading...</div>
            ) : sorted.length === 0 ? (
              <div className="py-14 text-center text-muted-foreground">
                <ListTodo className="w-8 h-8 mx-auto mb-2 opacity-30" />
                Nothing here. Create a task to assign work to a teammate.
              </div>
            ) : (
              sorted.map(task => (
                <TaskRow
                  key={task.id}
                  task={task}
                  isAdmin={isAdmin}
                  showArchived={showArchived}
                  selected={selected.has(task.id)}
                  onToggle={() => toggleOne(task.id)}
                />
              ))
            )}
          </div>
        </CardContent>
      </Card>
      )}

      <TaskFormDrawer
        open={createOpen}
        onOpenChange={open => { setCreateOpen(open); if (!open) setPrefillData(null); }}
        initialTitle={prefillData?.title}
        initialDescription={prefillData?.description}
      />

      <Dialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Archive {selected.size} task{selected.size === 1 ? '' : 's'}?</DialogTitle>
            <DialogDescription>
              Archived tasks are hidden from all default views. You can reveal them later by filtering for archived tasks.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setArchiveConfirmOpen(false)}>Cancel</Button>
            <Button
              onClick={() => bulkArchive.mutate({ data: { ids: Array.from(selected) } })}
              disabled={bulkArchive.isPending}
            >
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TaskRow({ task, isAdmin, showArchived, selected, onToggle }: {
  task: InternalTask;
  isAdmin: boolean;
  showArchived: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`p-4 flex items-start gap-3 flex-wrap transition-colors ${selected ? 'bg-muted/40' : ''} ${task.archivedAt ? 'opacity-75' : ''}`}>
      {isAdmin && !showArchived && (
        <div className="pt-0.5">
          <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select task: ${task.title}`} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-medium truncate" title={task.title}>{task.title}</p>
          <Badge variant="outline" className={priorityBadgeClass(task.priority)} title={`Priority: ${task.priority}`}>{task.priority}</Badge>
          <Badge variant="outline" className={statusBadgeClass(task.status)} title={`Status: ${task.status.replace('_', ' ')}`}>{task.status.replace('_', ' ')}</Badge>
          {task.archivedAt && (
            <Badge variant="outline" className="text-muted-foreground border-muted-foreground/40 bg-muted/50">
              Archived {format(new Date(task.archivedAt), 'MMM d, yyyy')}
            </Badge>
          )}
        </div>
        {task.description && <p className="text-sm text-muted-foreground mt-1 line-clamp-2" title={task.description}>{task.description}</p>}
        {task.status === 'rejected' && task.rejectionReason && (
          <p className="text-xs text-destructive mt-1">Rejected: {task.rejectionReason}</p>
        )}
        <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground flex-wrap">
          <span title={task.createdByName ? `Created by ${task.createdByName}` : undefined}>From {task.createdByName ?? '—'}</span>
          <span title={task.assignedToName ? `Assigned to ${task.assignedToName}` : `Assigned to ${roleBucketLabel(task.assignedToRole)}`}>→ {task.assignedToName ?? roleBucketLabel(task.assignedToRole)}</span>
          {task.dueDate && (() => {
            const isOverdue = task.status !== 'done' && task.status !== 'rejected' && !task.archivedAt && new Date(task.dueDate) < new Date();
            return (
              <span className={`flex items-center gap-1 ${isOverdue ? 'text-destructive font-medium' : ''}`} title={format(new Date(task.dueDate), 'EEEE, MMMM d, yyyy')}>
                <Calendar className="w-3 h-3" /> {format(new Date(task.dueDate), 'MMM d, yyyy')}{isOverdue ? ' · Overdue' : ''}
              </span>
            );
          })()}
          {task.contextLabel && <TaskContextLink task={task} />}
        </div>
      </div>
      {task.status !== 'done' && task.status !== 'rejected' && !task.archivedAt && (
        <QuickCompleteButton task={task} />
      )}
      <TaskActions task={task} />
    </div>
  );
}

function AiDraftAlerts({ drafts, loading, onOpenHub, onChanged }: {
  drafts: AiDraft[];
  loading: boolean;
  onOpenHub: (draftId: number) => void;
  onChanged: () => void;
}) {
  const convert = async (id: number) => {
    try {
      await customFetch(`/api/ai-employee-drafts/${id}/convert`, { method: 'POST' });
      toast.success('Draft approved and converted');
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'That draft was not converted');
    }
  };

  return (
    <Card data-testid="tasks-ai-drafts">
      <CardHeader>
        <CardTitle>AI drafts to add</CardTitle>
        <CardDescription>
          These records stay off the customer page, billing, and portal until you Approve and Convert them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading && <p className="text-sm text-muted-foreground">Loading drafts…</p>}
        {!loading && drafts.length === 0 && <p className="text-sm text-muted-foreground">No AI drafts waiting.</p>}
        {drafts.map((draft) => (
          <div key={draft.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3" data-testid={`tasks-ai-draft-${draft.id}`}>
            <div>
              <p className="font-medium">{draftTitle(draft)}</p>
              <p className="text-sm text-muted-foreground">{draft.kind === 'area_change' && draft.payload.area === 'inventory' ? 'Inventory item' : draft.kind === 'area_change' && draft.payload.area === 'chemicals' ? 'Chemical product' : (DRAFT_KIND[draft.kind] ?? draft.kind)} · Waiting for approval</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenHub(draft.id)} data-testid={`tasks-ai-draft-review-${draft.id}`}>{draft.kind === 'property_measurement' ? 'Review measurements' : 'Review'}</Button>
              <Button type="button" onClick={() => { void convert(draft.id); }} data-testid={`tasks-ai-draft-convert-${draft.id}`}>Approve and Convert</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
