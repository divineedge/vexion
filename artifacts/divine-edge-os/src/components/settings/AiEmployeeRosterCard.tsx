import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { AiPermissionGrid, type AccessLevel, type PermissionArea } from '@/components/settings/AiPermissionGrid';
import { AiEmployeeCredentialPanel, type AiEmployeeCredentialPublic, type RevealedCodes } from '@/components/settings/AiEmployeeCredentials';

export type AiEmployeeRosterEmployee = {
  id: number;
  name: string;
  displayName?: string;
  isActive: boolean;
  areas: Record<string, AccessLevel>;
  reportAmounts?: boolean;
  credentials?: AiEmployeeCredentialPublic | null;
};

function MinimizeHeader({
  open,
  title,
  testId,
}: {
  open: boolean;
  title: string;
  testId: string;
}) {
  return (
    <CollapsibleTrigger asChild>
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left"
        aria-expanded={open}
        data-testid={testId}
      >
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <span className="font-medium">{title}</span>
        <span className="text-xs font-normal text-muted-foreground">{open ? 'Minimize' : 'Show'}</span>
      </button>
    </CollapsibleTrigger>
  );
}

export function AiEmployeeRosterCard({
  employee,
  areas,
  testPrefix,
  employeeTestId,
  displayNameTestId,
  activeSwitchTestId,
  credentialsBasePath,
  onRename,
  onActive,
  onArea,
  onReportAmounts,
  onChanged,
  onRevealed,
}: {
  employee: AiEmployeeRosterEmployee;
  areas: PermissionArea[];
  testPrefix: string;
  employeeTestId: string;
  displayNameTestId?: string;
  activeSwitchTestId?: string;
  credentialsBasePath: string;
  onRename: (displayName: string) => void;
  onActive: (isActive: boolean) => void;
  onArea: (areaId: string, level: AccessLevel) => void;
  onReportAmounts: (enabled: boolean) => void;
  onChanged: () => void;
  onRevealed: (codes: RevealedCodes) => void;
}) {
  const displayName = employee.displayName ?? employee.name;
  const [open, setOpen] = useState(false);
  const [apiOpen, setApiOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);

  const setEmployeeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setApiOpen(false);
      setPermissionsOpen(false);
    }
  };

  return (
    <div className="rounded-lg border" data-testid={employeeTestId}>
      <Collapsible open={open} onOpenChange={setEmployeeOpen}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 p-4 text-left"
            aria-expanded={open}
            data-testid={`${testPrefix}-employee-toggle-${employee.id}`}
          >
            <span className="flex min-w-0 items-center gap-2">
              {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
              <span className="truncate font-medium">{displayName}</span>
            </span>
            <Badge variant={employee.isActive ? 'secondary' : 'outline'} data-testid={`${testPrefix}-employee-status-${employee.id}`}>
              {employee.isActive ? 'Active' : 'Inactive'}
            </Badge>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-4 border-t p-4" data-testid={`${testPrefix}-employee-details-${employee.id}`}>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[16rem] flex-1 space-y-1">
                <Label htmlFor={`${testPrefix}-display-${employee.id}`}>Display name</Label>
                <Input
                  id={`${testPrefix}-display-${employee.id}`}
                  defaultValue={displayName}
                  onBlur={(event) => onRename(event.target.value)}
                  data-testid={displayNameTestId}
                />
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor={`${testPrefix}-active-${employee.id}`} className="text-sm">Active</Label>
                <Switch
                  id={`${testPrefix}-active-${employee.id}`}
                  checked={employee.isActive}
                  onCheckedChange={onActive}
                  data-testid={activeSwitchTestId}
                />
              </div>
            </div>
            <Collapsible open={apiOpen} onOpenChange={setApiOpen} className="rounded-lg border p-3">
              <MinimizeHeader
                open={apiOpen}
                title="API code and access code"
                testId={`${testPrefix}-api-toggle-${employee.id}`}
              />
              <CollapsibleContent className="pt-3">
                <AiEmployeeCredentialPanel
                  employeeId={employee.id}
                  employeeName={displayName}
                  credentials={employee.credentials}
                  basePath={credentialsBasePath}
                  onChanged={onChanged}
                  onRevealed={onRevealed}
                  hideTitle
                />
              </CollapsibleContent>
            </Collapsible>
            <Collapsible open={permissionsOpen} onOpenChange={setPermissionsOpen} className="rounded-lg border p-3">
              <MinimizeHeader
                open={permissionsOpen}
                title="Permissions"
                testId={`${testPrefix}-permissions-toggle-${employee.id}`}
              />
              <CollapsibleContent className="pt-3">
                <AiPermissionGrid
                  employeeId={employee.id}
                  employeeName={displayName}
                  areas={areas}
                  values={employee.areas}
                  testPrefix={testPrefix}
                  onChange={onArea}
                  reportAmounts={employee.reportAmounts === true}
                  onReportAmounts={onReportAmounts}
                />
              </CollapsibleContent>
            </Collapsible>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
