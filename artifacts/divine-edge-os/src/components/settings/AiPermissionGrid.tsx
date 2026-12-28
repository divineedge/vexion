import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Label } from '@/components/ui/label';

export type AccessLevel = 'none' | 'view' | 'draft' | 'edit';
export type PermissionArea = { id: string; label: string; description: string; canEdit: boolean; group?: string };

const COLUMNS: Array<{ level: AccessLevel; label: string }> = [
  { level: 'none', label: 'Off' },
  { level: 'view', label: 'Read' },
  { level: 'draft', label: 'Draft write' },
  { level: 'edit', label: 'Write' },
];

function groupKey(area: PermissionArea): string {
  return area.group?.trim() || 'Other';
}

export function AiPermissionGrid({
  employeeId,
  employeeName,
  areas,
  values,
  onChange,
  testPrefix,
  reportAmounts,
  onReportAmounts,
}: {
  employeeId: number;
  employeeName: string;
  areas: PermissionArea[];
  values: Record<string, AccessLevel>;
  onChange: (areaId: string, level: AccessLevel) => void;
  testPrefix: string;
  reportAmounts?: boolean;
  onReportAmounts?: (enabled: boolean) => void;
}) {
  const groups = useMemo(() => {
    const order: string[] = [];
    const byGroup = new Map<string, PermissionArea[]>();
    for (const area of areas) {
      const key = groupKey(area);
      if (!byGroup.has(key)) {
        byGroup.set(key, []);
        order.push(key);
      }
      byGroup.get(key)!.push(area);
    }
    return order.map((name) => ({ name, areas: byGroup.get(name) ?? [] }));
  }, [areas]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const toggle = (name: string) => {
    setCollapsed((current) => ({ ...current, [name]: !current[name] }));
  };

  return (
    <div
      className="max-h-[28rem] overflow-auto rounded-md border"
      data-testid={`${testPrefix}-grid-${employeeId}`}
    >
      <table className="w-full caption-bottom text-sm">
        <thead className="sticky top-0 z-10 bg-background shadow-[0_1px_0_0_hsl(var(--border))]">
          <tr className="border-b">
            <th className="bg-background px-2 py-2 text-left align-middle font-medium text-muted-foreground">Area</th>
            {COLUMNS.map((column) => (
              <th key={column.level} className="whitespace-nowrap bg-background px-2 py-2 text-center align-middle font-medium text-muted-foreground">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => {
            const minimized = collapsed[group.name] === true;
            return (
              <GroupRows
                key={group.name}
                group={group.name}
                areas={group.areas}
                minimized={minimized}
                employeeId={employeeId}
                employeeName={employeeName}
                values={values}
                testPrefix={testPrefix}
                onToggle={() => toggle(group.name)}
                onChange={onChange}
                reportAmounts={reportAmounts}
                onReportAmounts={onReportAmounts}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GroupRows({
  group,
  areas,
  minimized,
  employeeId,
  employeeName,
  values,
  testPrefix,
  onToggle,
  onChange,
  reportAmounts,
  onReportAmounts,
}: {
  group: string;
  areas: PermissionArea[];
  minimized: boolean;
  employeeId: number;
  employeeName: string;
  values: Record<string, AccessLevel>;
  testPrefix: string;
  onToggle: () => void;
  onChange: (areaId: string, level: AccessLevel) => void;
  reportAmounts?: boolean;
  onReportAmounts?: (enabled: boolean) => void;
}) {
  return (
    <>
      <tr className="border-b" data-testid={`${testPrefix}-group-${group}`}>
        <td colSpan={5} className="bg-muted/40 p-0">
          <button
            type="button"
            className="flex w-full items-center gap-2 px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            aria-expanded={!minimized}
            data-testid={`${testPrefix}-group-toggle-${group}`}
            onClick={onToggle}
          >
            {minimized ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{group}</span>
            <span className="font-normal normal-case tracking-normal">{minimized ? 'Show' : 'Minimize'}</span>
          </button>
        </td>
      </tr>
      {!minimized && areas.map((area) => {
        const current = values[area.id] ?? 'none';
        return (
          <tr key={area.id} className="border-b">
            <td className="p-2 align-middle">
              <Label className="font-medium">{area.label}</Label>
              <p className="text-xs text-muted-foreground">{area.description}</p>
              {area.id === 'reports' && onReportAmounts && (
                <label className="mt-2 flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-primary"
                    checked={reportAmounts === true}
                    disabled={(values[area.id] ?? 'none') === 'none'}
                    data-testid={`${testPrefix}-report-amounts-${employeeId}`}
                    onChange={(event) => onReportAmounts(event.target.checked)}
                  />
                  Include dollar amounts
                </label>
              )}
            </td>
            {COLUMNS.map((column) => {
              const disabled = (column.level === 'draft' || column.level === 'edit') && !area.canEdit;
              return (
                <td key={column.level} className="p-2 text-center align-middle">
                  <input
                    type="radio"
                    className="h-4 w-4 accent-primary"
                    name={`${testPrefix}-${employeeId}-${area.id}`}
                    checked={current === column.level}
                    disabled={disabled}
                    aria-label={`${area.label} ${column.label} for ${employeeName}`}
                    data-testid={`${testPrefix}-area-${employeeId}-${area.id}-${column.level}`}
                    onChange={() => onChange(area.id, column.level)}
                  />
                </td>
              );
            })}
          </tr>
        );
      })}
    </>
  );
}
