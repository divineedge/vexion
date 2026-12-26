import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export type AccessLevel = 'none' | 'view' | 'draft' | 'edit';
export type PermissionArea = { id: string; label: string; description: string; canEdit: boolean; group?: string };

const COLUMNS: Array<{ level: AccessLevel; label: string }> = [
  { level: 'none', label: 'Off' },
  { level: 'view', label: 'Read' },
  { level: 'draft', label: 'Draft write' },
  { level: 'edit', label: 'Write' },
];

export function AiPermissionGrid({
  employeeId,
  employeeName,
  areas,
  values,
  onChange,
  testPrefix,
}: {
  employeeId: number;
  employeeName: string;
  areas: PermissionArea[];
  values: Record<string, AccessLevel>;
  onChange: (areaId: string, level: AccessLevel) => void;
  testPrefix: string;
}) {
  return (
    <Table data-testid={`${testPrefix}-grid-${employeeId}`}>
      <TableHeader>
        <TableRow>
          <TableHead>Area</TableHead>
          {COLUMNS.map((column) => (
            <TableHead key={column.level} className="text-center">{column.label}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {areas.map((area, index) => {
          const current = values[area.id] ?? 'none';
          const showGroup = Boolean(area.group) && area.group !== areas[index - 1]?.group;
          return (
            <>
              {showGroup && (
                <TableRow key={`${area.group}-group`} data-testid={`${testPrefix}-group-${area.group}`}>
                  <TableCell colSpan={5} className="bg-muted/40 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {area.group}
                  </TableCell>
                </TableRow>
              )}
              <TableRow key={area.id}>
                <TableCell>
                  <Label className="font-medium">{area.label}</Label>
                  <p className="text-xs text-muted-foreground">{area.description}</p>
                </TableCell>
                {COLUMNS.map((column) => {
                  const disabled = (column.level === 'draft' || column.level === 'edit') && !area.canEdit;
                  return (
                    <TableCell key={column.level} className="text-center">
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
                    </TableCell>
                  );
                })}
              </TableRow>
            </>
          );
        })}
      </TableBody>
    </Table>
  );
}
