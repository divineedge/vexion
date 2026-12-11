import React, { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCreateTask, getListTasksQueryKey, getListEquipmentTasksQueryKey,
  useListUsers, getListUsersQueryKey,
  useListCustomers, getListCustomersQueryKey,
  useListJobs, getListJobsQueryKey,
  useListProperties, getListPropertiesQueryKey,
  useListEquipment, getListEquipmentQueryKey,
  type InternalTask,
} from '@workspace/api-client-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { toast } from 'sonner';
import {
  QUICK_ACTION_TYPES, TASK_PRIORITIES, TASK_CONTEXT_TYPES, TASK_ROLE_BUCKETS,
} from '@/lib/taskConstants';

interface TaskFormDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-fill and lock the context link, e.g. when launched from an equipment detail page */
  lockedContext?: { contextType: 'customer' | 'job' | 'property' | 'equipment'; contextId: number; label: string };
  onCreated?: (task: InternalTask) => void;
  /** Optional initial values to prefill the form (e.g. from inventory reorder shortcut) */
  initialTitle?: string;
  initialDescription?: string;
}

type Assignee = { kind: 'user'; userId: number } | { kind: 'role'; role: string };

export function TaskFormDrawer({ open, onOpenChange, lockedContext, onCreated, initialTitle, initialDescription }: TaskFormDrawerProps) {
  const { user, isOwner, isManager, isDepartmentManager, isCrewManager, isTechnician } = useAuth();
  const qc = useQueryClient();
  const isAdminOffice = isOwner || isManager || isDepartmentManager;

  const [quickAction, setQuickAction] = useState<string>('custom');
  const [title, setTitle] = useState(initialTitle ?? '');
  const [description, setDescription] = useState(initialDescription ?? '');
  const [priority, setPriority] = useState('normal');
  const [dueDate, setDueDate] = useState('');
  const [contextType, setContextType] = useState<string>(lockedContext?.contextType ?? '__none__');
  const [contextId, setContextId] = useState<string>(lockedContext ? String(lockedContext.contextId) : '');
  const [assignee, setAssignee] = useState<string>(''); // encoded as "user:<id>" or "role:<bucket>"

  const { data: users = [] } = useListUsers({ query: { enabled: open, queryKey: getListUsersQueryKey() } });
  const taskPeopleParams = { q: undefined, recordKind: 'all' as const };
  const { data: customersResponse } = useListCustomers(taskPeopleParams, { query: { enabled: open && contextType === 'customer', queryKey: getListCustomersQueryKey(taskPeopleParams) } });
  const customers = customersResponse?.items ?? [];
  const { data: jobs = [] } = useListJobs(undefined, { query: { enabled: open && contextType === 'job', queryKey: getListJobsQueryKey() } });
  const { data: properties = [] } = useListProperties(undefined, { query: { enabled: open && contextType === 'property', queryKey: getListPropertiesQueryKey() } });
  const { data: equipmentList = [] } = useListEquipment(undefined, { query: { enabled: open && contextType === 'equipment', queryKey: getListEquipmentQueryKey() } });

  const createTask = useCreateTask({
    mutation: {
      onSuccess: (task) => {
        toast.success('Task created');
        qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
        if (task.contextType === 'equipment' && task.contextId) {
          qc.invalidateQueries({ queryKey: getListEquipmentTasksQueryKey(task.contextId) });
        }
        onCreated?.(task);
        reset();
        onOpenChange(false);
      },
      onError: (err: any) => toast.error(err?.message ?? 'Failed to create task'),
    },
  });

  function reset() {
    setQuickAction('custom');
    setTitle('');
    setDescription('');
    setPriority('normal');
    setDueDate('');
    setAssignee('');
    if (!lockedContext) { setContextType('__none__'); setContextId(''); }
  }

  useEffect(() => {
    if (!open) return;
    if (lockedContext) {
      setContextType(lockedContext.contextType);
      setContextId(String(lockedContext.contextId));
    }
    if (initialTitle) setTitle(initialTitle);
    if (initialDescription) setDescription(initialDescription);
  }, [open, lockedContext, initialTitle, initialDescription]);

  function applyQuickAction(value: string) {
    setQuickAction(value);
    const action = QUICK_ACTION_TYPES.find(a => a.value === value);
    if (!action) return;
    if (!lockedContext) {
      setContextType(action.defaultContextType ?? '__none__');
      setContextId('');
    }
    if (action.defaultAssignedToRole) setAssignee(`role:${action.defaultAssignedToRole}`);
    setTitle(action.titleTemplate());
  }

  // Detect single admin for auto-assign: if the tenant has exactly one admin/owner, we can
  // skip the picker and assign directly to them.
  const ADMIN_ROLES_FE = new Set(['company_owner', 'office_manager', 'department_manager']);
  const adminUsers = users.filter(u => ADMIN_ROLES_FE.has(u.role));
  const singleAdmin = !isAdminOffice && adminUsers.length === 1 ? adminUsers[0] : null;

  // Auto-set assignee to the sole admin when the drawer opens (non-admin callers only).
  useEffect(() => {
    if (!open || isAdminOffice || assignee) return;
    if (singleAdmin) setAssignee(`user:${singleAdmin.id}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, singleAdmin?.id, isAdminOffice]);

  // Assignee options available to the current caller, per role-routing rules.
  const assigneeOptions: { value: string; label: string }[] = [];
  if (isAdminOffice) {
    assigneeOptions.push(...TASK_ROLE_BUCKETS.map(b => ({ value: `role:${b.value}`, label: b.label })));
    users.filter(u => u.id !== user?.id).forEach(u => assigneeOptions.push({ value: `user:${u.id}`, label: `${u.name} (${u.role.replace('_', ' ')})` }));
  } else if (isCrewManager) {
    assigneeOptions.push({ value: 'role:admin_office', label: 'Any Admin/Office' });
    if (user) assigneeOptions.push({ value: `user:${user.id}`, label: `${user.name} (myself)` });
    users.filter(u => u.role === 'technician').forEach(u => assigneeOptions.push({ value: `user:${u.id}`, label: u.name }));
  } else {
    // technician / other
    assigneeOptions.push({ value: 'role:admin_office', label: 'Any Admin/Office' });
    users.filter(u => u.role === 'crew_manager').forEach(u => assigneeOptions.push({ value: `user:${u.id}`, label: `${u.name} (my manager)` }));
  }

  const contextOptions: { id: number; label: string }[] = contextType === 'customer' ? customers.map(c => ({ id: c.id, label: (c as { recordKind?: string }).recordKind === 'lead' ? `${c.name} (Lead)` : c.name }))
    : contextType === 'job' ? jobs.map(j => ({ id: j.id, label: j.title }))
    : contextType === 'property' ? properties.map(p => ({ id: p.id, label: p.address }))
    : contextType === 'equipment' ? equipmentList.map(e => ({ id: e.id, label: e.name }))
    : [];

  function handleSubmit() {
    if (!title.trim()) { toast.error('Title is required'); return; }
    if (!assignee) { toast.error('Choose an assignee'); return; }
    const [kind, value] = assignee.split(':');
    createTask.mutate({
      data: {
        title: title.trim(),
        description: description.trim() || undefined,
        taskType: quickAction !== 'custom' ? quickAction : undefined,
        priority,
        dueDate: dueDate || undefined,
        assignedToUserId: kind === 'user' ? parseInt(value, 10) : undefined,
        assignedToRole: kind === 'role' ? value : undefined,
        contextType: contextType !== '__none__' ? contextType : undefined,
        contextId: contextType !== '__none__' && contextId ? parseInt(contextId, 10) : undefined,
      },
    });
  }

  return (
    <Sheet open={open} onOpenChange={o => { if (!o) reset(); onOpenChange(o); }}>
      <SheetContent className="w-full sm:max-w-[66vw] overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle>New Task</SheetTitle>
          <SheetDescription>Assign work to a teammate or a role — they'll get an in-app notification.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 pb-6">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Quick Action</label>
            <Select value={quickAction} onValueChange={applyQuickAction}>
              <SelectTrigger title="Pick a common task type to pre-fill the form"><SelectValue /></SelectTrigger>
              <SelectContent>
                {QUICK_ACTION_TYPES.map(a => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">Title <span className="text-destructive">*</span></label>
            <Input title="Short title describing what needs to be done" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Call back about reschedule" />
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">Description</label>
            <Textarea rows={3} title="Optional extra context for the assignee" value={description} onChange={e => setDescription(e.target.value)} placeholder="Any extra detail..." />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Priority</label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger title="How urgently this task needs to be addressed"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TASK_PRIORITIES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Due Date</label>
              <Input type="date" title="Date by which this task should be completed" value={dueDate} onChange={e => setDueDate(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">Assign To <span className="text-destructive">*</span></label>
            {singleAdmin ? (
              <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                <span>1 admin found — will auto-assign to</span>
                <span className="font-medium text-foreground">{singleAdmin.name}</span>
              </div>
            ) : (
              <Select value={assignee} onValueChange={setAssignee}>
                <SelectTrigger title="Team member or role responsible for completing this task"><SelectValue placeholder="Select assignee..." /></SelectTrigger>
                <SelectContent>
                  {assigneeOptions.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>

          <Separator />

          <div className="space-y-1.5">
            <label className="text-sm font-medium">Link to</label>
            <Select value={contextType} onValueChange={v => { setContextType(v); setContextId(''); }} disabled={!!lockedContext}>
              <SelectTrigger title="Optionally link this task to a customer, job, or other record"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Nothing specific</SelectItem>
                {TASK_CONTEXT_TYPES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {lockedContext ? (
            <p className="text-sm text-muted-foreground">Linked to: <span className="font-medium text-foreground">{lockedContext.label}</span></p>
          ) : contextType !== '__none__' && (
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{TASK_CONTEXT_TYPES.find(c => c.value === contextType)?.label}</label>
              <Select value={contextId} onValueChange={setContextId}>
                <SelectTrigger title="Select the specific record to link this task to"><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>
                  {contextOptions.map((o: { id: number; label: string }) => <SelectItem key={o.id} value={String(o.id)}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          <Separator />
          <div className="flex gap-3 justify-end">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button title="Save and assign this task" onClick={handleSubmit} disabled={createTask.isPending}>
              {createTask.isPending ? 'Creating...' : 'Create Task'}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
