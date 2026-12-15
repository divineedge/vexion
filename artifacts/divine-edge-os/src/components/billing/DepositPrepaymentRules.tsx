import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { customFetch, getGetTenantSettingsQueryKey, useGetTenantSettings } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { AutosaveIndicator } from '@/components/settings/AutosaveIndicator';
import { useAutosaveFields, useSettingsAutosave } from '@/hooks/use-settings-autosave';
import { CompanyDepositRules } from '@/components/billing/CompanyDepositRules';
import { AlertTriangle, RefreshCw, Wallet } from 'lucide-react';
import { toast } from 'sonner';

type DefaultType = 'fixed' | 'percent';
type EstimateDepositSettings = {
  enabled: boolean;
  defaultType: DefaultType;
  defaultAmount: number | null;
  requireBeforeScheduling: boolean;
  schedulingDepositType: DefaultType;
  schedulingDepositValue: number | null;
  schedulingDepositPercent: number | null;
  schedulingDepositFixed: number | null;
  allowEstimateOverrides: boolean;
  rules?: unknown[];
  scheduling_deposit_type?: DefaultType;
  scheduling_deposit_value?: number | null;
  requireCardOnAcceptance?: boolean;
  requirePrepaymentOnAcceptance?: boolean;
  require_card_on_acceptance?: boolean;
  require_prepayment_on_acceptance?: boolean;
  schedulePaymentEnabled?: boolean;
  schedulePaymentThreshold?: number | null;
  schedulePaymentRequirement?: 'deposit' | 'prepayment';
  schedulePaymentMode?: 'hold' | 'block';
  scheduleHoldHours?: number | null;
};

const EMPTY: EstimateDepositSettings = {
  enabled: false,
  defaultType: 'percent',
  defaultAmount: null,
  requireBeforeScheduling: false,
  schedulingDepositType: 'percent',
  schedulingDepositValue: null,
  schedulingDepositPercent: null,
  schedulingDepositFixed: null,
  allowEstimateOverrides: false,
};

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function coerceDepositSettings(value: unknown): EstimateDepositSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<EstimateDepositSettings> & Record<string, unknown> : {};
  const defaultType = raw.defaultType === 'fixed' ? 'fixed' : 'percent';
  const amount = numberOrNull(raw.defaultAmount);
  const schedulingDepositType = raw.scheduling_deposit_type === 'fixed' || raw.schedulingDepositType === 'fixed'
    ? 'fixed'
    : raw.scheduling_deposit_type === 'percent' || raw.schedulingDepositType === 'percent'
      ? 'percent'
      : defaultType;
  const schedulingDepositPercent = numberOrNull(raw.scheduling_deposit_percent ?? raw.schedulingDepositPercent);
  const schedulingDepositFixed = numberOrNull(raw.scheduling_deposit_fixed ?? raw.schedulingDepositFixed);
  const schedulingDepositValue = numberOrNull(raw.scheduling_deposit_value ?? raw.schedulingDepositValue)
    ?? (schedulingDepositType === 'fixed' ? schedulingDepositFixed : schedulingDepositPercent)
    ?? amount;
  return {
    ...EMPTY,
    enabled: raw.enabled === true,
    defaultType,
    defaultAmount: amount,
    requireBeforeScheduling: raw.requireBeforeScheduling === true,
    schedulingDepositType,
    schedulingDepositValue,
    schedulingDepositPercent: schedulingDepositPercent ?? (schedulingDepositType === 'percent' ? schedulingDepositValue : null),
    schedulingDepositFixed: schedulingDepositFixed ?? (schedulingDepositType === 'fixed' ? schedulingDepositValue : null),
    allowEstimateOverrides: raw.allowEstimateOverrides === true,
    requireCardOnAcceptance: raw.requireCardOnAcceptance === true || raw.require_card_on_acceptance === true,
    requirePrepaymentOnAcceptance: raw.requirePrepaymentOnAcceptance === true || raw.require_prepayment_on_acceptance === true,
    schedulePaymentEnabled: raw.schedulePaymentEnabled === true,
    schedulePaymentThreshold: numberOrNull(raw.schedulePaymentThreshold),
    schedulePaymentRequirement: raw.schedulePaymentRequirement === 'prepayment' ? 'prepayment' : 'deposit',
    schedulePaymentMode: raw.schedulePaymentMode === 'block' ? 'block' : 'hold',
    scheduleHoldHours: typeof raw.scheduleHoldHours === 'number' && Number.isInteger(raw.scheduleHoldHours) ? raw.scheduleHoldHours : null,
  };
}

function amountProblem(raw: string, mode: DefaultType): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Enter an amount';
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return mode === 'fixed' ? 'Use a dollar amount with at most two decimal places' : 'Enter a whole percentage or up to two decimal places';
  const value = Number(trimmed);
  if (!(value > 0)) return 'Enter an amount greater than zero';
  if (mode === 'percent' && value > 100) return 'Percentage cannot exceed 100';
  if (mode === 'fixed' && value > 1_000_000) return 'Amount is too large';
  return null;
}

class DepositSettingsBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return (
        <Card data-testid="section-deposit-prepayment-rules">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Deposit &amp; Prepayment Rules</CardTitle>
            <CardDescription>Required deposits stay off until this section can be read. Refresh Settings to try again.</CardDescription>
          </CardHeader>
        </Card>
      );
    }
    return this.props.children;
  }
}

export function DepositPrepaymentRules({ canEdit }: { canEdit: boolean }) {
  return (
    <DepositSettingsBoundary>
      <DepositPrepaymentRulesForm canEdit={canEdit} />
    </DepositSettingsBoundary>
  );
}

function DepositPrepaymentRulesForm({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const tenantQuery = useGetTenantSettings({ query: { queryKey: getGetTenantSettingsQueryKey() } });
  const tenantSettings = tenantQuery.data as { estimateDepositSettings?: unknown; estimate_deposits?: unknown } | undefined;
  const loaded = coerceDepositSettings(tenantSettings?.estimateDepositSettings ?? tenantSettings?.estimate_deposits ?? EMPTY);
  const [enabled, setEnabled] = useState(false);
  const [defaultType, setDefaultType] = useState<DefaultType>('percent');
  const [amount, setAmount] = useState('');
  const [requireBeforeScheduling, setRequireBeforeScheduling] = useState(false);
  const [scheduleType, setScheduleType] = useState<DefaultType>('percent');
  const [schedulePercent, setSchedulePercent] = useState('');
  const [scheduleFixed, setScheduleFixed] = useState('');
  const [allowEstimateOverrides, setAllowEstimateOverrides] = useState(false);
  const [requireCardOnAcceptance, setRequireCardOnAcceptance] = useState(false);
  const [requirePrepaymentOnAcceptance, setRequirePrepaymentOnAcceptance] = useState(false);
  const [schedulePaymentEnabled, setSchedulePaymentEnabled] = useState(false);
  const [schedulePaymentThreshold, setSchedulePaymentThreshold] = useState('');
  const [schedulePaymentRequirement, setSchedulePaymentRequirement] = useState<'deposit' | 'prepayment'>('deposit');
  const [schedulePaymentMode, setSchedulePaymentMode] = useState<'hold' | 'block'>('hold');
  const [scheduleHoldHours, setScheduleHoldHours] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!tenantQuery.data || ready) return;
    setEnabled(loaded.enabled === true);
    setDefaultType(loaded.defaultType === 'fixed' ? 'fixed' : 'percent');
    setAmount(loaded.defaultAmount != null ? String(loaded.defaultAmount) : '');
    setRequireBeforeScheduling(loaded.requireBeforeScheduling === true);
    setScheduleType(loaded.schedulingDepositType === 'fixed' ? 'fixed' : 'percent');
    setSchedulePercent(loaded.schedulingDepositPercent != null ? String(loaded.schedulingDepositPercent) : '');
    setScheduleFixed(loaded.schedulingDepositFixed != null ? String(loaded.schedulingDepositFixed) : '');
    setAllowEstimateOverrides(loaded.allowEstimateOverrides === true);
    setRequireCardOnAcceptance(loaded.requireCardOnAcceptance === true);
    setRequirePrepaymentOnAcceptance(loaded.requirePrepaymentOnAcceptance === true);
    setSchedulePaymentEnabled(loaded.schedulePaymentEnabled === true);
    setSchedulePaymentThreshold(loaded.schedulePaymentThreshold != null ? String(loaded.schedulePaymentThreshold) : '');
    setSchedulePaymentRequirement(loaded.schedulePaymentRequirement === 'prepayment' ? 'prepayment' : 'deposit');
    setSchedulePaymentMode(loaded.schedulePaymentMode === 'block' ? 'block' : 'hold');
    setScheduleHoldHours(loaded.scheduleHoldHours != null ? String(loaded.scheduleHoldHours) : '');
    setReady(true);
  }, [tenantQuery.data, ready, loaded]);

  const save = useMutation({
    mutationFn: (settings: Omit<EstimateDepositSettings, 'rules'>) =>
      customFetch<{ settings: EstimateDepositSettings }>('/api/billing/estimate-deposit-settings', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }),
      }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() }); },
    onError: (error: unknown) => toast.error(error instanceof Error && error.message ? error.message : 'Failed to save deposit rules'),
  });
  const parsed = Number(amount);
  const invalid = enabled && (!amount.trim() || !Number.isFinite(parsed) || parsed <= 0 || (defaultType === 'percent' && parsed > 100) || (defaultType === 'fixed' && !/^\d+(\.\d{1,2})?$/.test(amount.trim())));
  const scheduleRaw = scheduleType === 'fixed' ? scheduleFixed : schedulePercent;
  const thresholdProblem = schedulePaymentEnabled ? amountProblem(schedulePaymentThreshold, 'fixed') : null;
  const hoursValue = Number(scheduleHoldHours);
  const hoursProblem = schedulePaymentEnabled && schedulePaymentMode === 'hold'
    ? (!/^\d+$/.test(scheduleHoldHours.trim()) || !Number.isInteger(hoursValue) || hoursValue < 1 || hoursValue > 720 ? 'Enter whole hours from 1 to 720' : null)
    : null;
  const scheduleInvalid = schedulePaymentEnabled && schedulePaymentRequirement === 'deposit' ? amountProblem(scheduleRaw, scheduleType) : null;
  const schedulePercentValue = schedulePercent.trim() && /^\d+(\.\d{1,2})?$/.test(schedulePercent.trim()) ? Number(schedulePercent) : null;
  const scheduleFixedValue = scheduleFixed.trim() && /^\d+(\.\d{1,2})?$/.test(scheduleFixed.trim()) ? Number(scheduleFixed) : null;
  const scheduleValue = scheduleType === 'fixed' ? scheduleFixedValue : schedulePercentValue;
  const settings = {
    enabled,
    defaultType,
    defaultAmount: amount.trim() && Number.isFinite(parsed) ? parsed : null,
    requireBeforeScheduling,
    schedulingDepositType: scheduleType,
    schedulingDepositValue: scheduleValue,
    schedulingDepositPercent: schedulePercentValue,
    schedulingDepositFixed: scheduleFixedValue,
    scheduling_deposit_type: scheduleType,
    scheduling_deposit_value: scheduleValue,
    scheduling_deposit_percent: schedulePercentValue,
    scheduling_deposit_fixed: scheduleFixedValue,
    allowEstimateOverrides,
      requireCardOnAcceptance,
      requirePrepaymentOnAcceptance,
      require_card_on_acceptance: requireCardOnAcceptance,
      require_prepayment_on_acceptance: requirePrepaymentOnAcceptance,
      schedulePaymentEnabled,
      schedulePaymentThreshold: schedulePaymentThreshold.trim() && Number.isFinite(Number(schedulePaymentThreshold)) ? Number(schedulePaymentThreshold) : null,
      schedulePaymentRequirement,
      schedulePaymentMode,
      scheduleHoldHours: scheduleHoldHours.trim() && /^\d+$/.test(scheduleHoldHours.trim()) ? Number(scheduleHoldHours) : null,
  };
  const saveRef = useRef(save.mutateAsync);
  saveRef.current = save.mutateAsync;
  const autosave = useSettingsAutosave((patch) => saveRef.current(patch.settings as Omit<EstimateDepositSettings, 'rules'>));
  const gateInvalid = !!(thresholdProblem || hoursProblem || scheduleInvalid);
  useAutosaveFields({ settings }, ready && !tenantQuery.isError, autosave.queue, canEdit && !invalid && !gateInvalid);

  if (!canEdit) return null;
  return (
    <Card data-testid="section-deposit-prepayment-rules">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Wallet className="w-4 h-4 text-primary" />Deposit &amp; Prepayment Rules</CardTitle>
        <CardDescription>
          One company setting for the default deposit, whether a job can be scheduled before that deposit is paid, and whether an estimate can use a different amount.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {tenantQuery.isLoading ? <Skeleton className="h-24 w-full" /> : (
          <>
            {tenantQuery.isError && (
              <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <span className="flex items-center gap-2 text-destructive"><AlertTriangle className="w-4 h-4" />Saved deposit rules could not be read. The fields below are the safe defaults and will not replace your saved rules until they load.</span>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => tenantQuery.refetch()}><RefreshCw className="w-3.5 h-3.5" />Retry</Button>
              </div>
            )}
            <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Enable Required Deposits/Prepayments</p>
                <p className="text-xs text-muted-foreground">Off leaves new estimates without a company deposit and does not block scheduling for one.</p>
              </div>
              <Switch checked={enabled === true} onCheckedChange={setEnabled} data-testid="switch-required-deposits" />
            </div>
            <div className="space-y-3 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Require Payment Upon Acceptance</p>
                <p className="text-xs text-muted-foreground">Turn each rule on by itself, turn both on, or leave both off. A saved card and a prepayment are separate requirements.</p>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Require Credit Card on File Upon Acceptance</p>
                  <p className="text-xs text-muted-foreground">The customer saves a card when they accept.</p>
                </div>
                <Switch checked={requireCardOnAcceptance} onCheckedChange={setRequireCardOnAcceptance} data-testid="switch-require-card-on-acceptance" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Require Prepayment Upon Acceptance</p>
                  <p className="text-xs text-muted-foreground">The customer pays the deposit, or the full estimate when no deposit is set, when they accept.</p>
                </div>
                <Switch checked={requirePrepaymentOnAcceptance} onCheckedChange={setRequirePrepaymentOnAcceptance} data-testid="switch-require-prepayment-on-acceptance" />
              </div>
            </div>
            {enabled && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="select-default-deposit-type">Default deposit requirement</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={defaultType === 'fixed' ? 'fixed' : 'percent'} onValueChange={(value) => setDefaultType(value === 'fixed' ? 'fixed' : 'percent')}>
                      <SelectTrigger id="select-default-deposit-type" className="w-64" data-testid="select-default-deposit-type"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="percent">Percentage %</SelectItem>
                        <SelectItem value="fixed">Fixed dollar $</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="flex items-center gap-2">
                      {defaultType === 'fixed' && <span className="text-sm text-muted-foreground">$</span>}
                      <Input id="input-default-deposit-amount" className="w-28" type="number" min={0} step={defaultType === 'percent' ? '1' : '0.01'} value={amount} onChange={(event) => setAmount(event.target.value)} data-testid="input-default-deposit-amount" />
                      {defaultType === 'percent' && <span className="text-sm text-muted-foreground">%</span>}
                    </div>
                  </div>
                  {invalid && <p className="text-sm text-destructive" role="alert">Not saved — enter a deposit greater than zero{defaultType === 'percent' ? ' and at most 100%' : ''}.</p>}
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div>
                    <p className="text-sm font-medium">Deposit rules by estimate</p>
                    <p className="text-xs text-muted-foreground">Override the default amount on an estimate. Matching rules apply automatically, and the estimate form can use a different amount.</p>
                  </div>
                  <Switch checked={allowEstimateOverrides === true} onCheckedChange={setAllowEstimateOverrides} data-testid="switch-estimate-deposit-overrides" />
                </div>
                {allowEstimateOverrides && <CompanyDepositRules embedded />}
              </div>
            )}
            <div className="space-y-3 rounded-lg border p-3" data-testid="section-schedule-payment">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Payment to schedule</p>
                  <p className="text-xs text-muted-foreground">Off by default. Nothing is required until you set a job amount and turn this on. Jobs under that amount schedule with no deposit, unless that customer's profile requires prepayment.</p>
                </div>
                <Switch checked={schedulePaymentEnabled} onCheckedChange={setSchedulePaymentEnabled} data-testid="switch-schedule-payment" />
              </div>
              {schedulePaymentEnabled && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="input-schedule-payment-threshold">Job amount</label>
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-muted-foreground">$</span>
                      <Input id="input-schedule-payment-threshold" className="w-32" type="number" min={0} step="0.01" value={schedulePaymentThreshold} onChange={(event) => setSchedulePaymentThreshold(event.target.value)} data-testid="input-schedule-payment-threshold" />
                    </div>
                    <p className="text-xs text-muted-foreground">Jobs at or above this price follow the choice below. A customer marked to require prepayment follows the hold or block choice at any price, and that mark always requires prepayment.</p>
                    {thresholdProblem && <p className="text-sm text-destructive" role="alert">{thresholdProblem}</p>}
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <p className="text-sm font-medium">What is required</p>
                      <RadioGroup value={schedulePaymentRequirement} onValueChange={(value) => setSchedulePaymentRequirement(value === 'prepayment' ? 'prepayment' : 'deposit')} className="gap-2">
                        <label className="flex items-start gap-2 text-sm" htmlFor="radio-schedule-payment-deposit">
                          <RadioGroupItem value="deposit" id="radio-schedule-payment-deposit" data-testid="radio-schedule-payment-deposit" />
                          <span>Deposit — to get on the schedule</span>
                        </label>
                        <label className="flex items-start gap-2 text-sm" htmlFor="radio-schedule-payment-prepayment">
                          <RadioGroupItem value="prepayment" id="radio-schedule-payment-prepayment" data-testid="radio-schedule-payment-prepayment" />
                          <span>Prepayment — before it gets done</span>
                        </label>
                      </RadioGroup>
                    </div>
                    <div className="space-y-2">
                      <p className="text-sm font-medium">How scheduling works</p>
                      <RadioGroup value={schedulePaymentMode} onValueChange={(value) => setSchedulePaymentMode(value === 'block' ? 'block' : 'hold')} className="gap-2">
                        <label className="flex items-start gap-2 text-sm" htmlFor="radio-schedule-payment-hold">
                          <RadioGroupItem value="hold" id="radio-schedule-payment-hold" data-testid="radio-schedule-payment-hold" />
                          <span>Hold the time, then lock it when they pay</span>
                        </label>
                        <label className="flex items-start gap-2 text-sm" htmlFor="radio-schedule-payment-block">
                          <RadioGroupItem value="block" id="radio-schedule-payment-block" data-testid="radio-schedule-payment-block" />
                          <span>Do not schedule until it is paid</span>
                        </label>
                      </RadioGroup>
                    </div>
                  </div>
                  {schedulePaymentRequirement === 'deposit' && (
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="select-scheduling-deposit-type">Deposit amount</label>
                      <div className="flex flex-wrap items-center gap-2">
                        <Select value={scheduleType === 'fixed' ? 'fixed' : 'percent'} onValueChange={(value) => setScheduleType(value === 'fixed' ? 'fixed' : 'percent')}>
                          <SelectTrigger id="select-scheduling-deposit-type" className="w-64" data-testid="select-scheduling-deposit-type"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="percent">Percentage (%) of the job price</SelectItem>
                            <SelectItem value="fixed">Fixed dollar amount ($)</SelectItem>
                          </SelectContent>
                        </Select>
                        <div className="flex items-center gap-2">
                          {scheduleType === 'fixed' && <span className="text-sm text-muted-foreground">$</span>}
                          <Input
                            id="input-scheduling-deposit-value"
                            className="w-32"
                            inputMode="decimal"
                            type="number"
                            min={0}
                            step={scheduleType === 'percent' ? '1' : '0.01'}
                            placeholder={scheduleType === 'fixed' ? '100.00' : '25'}
                            value={scheduleType === 'fixed' ? scheduleFixed : schedulePercent}
                            onChange={(event) => (scheduleType === 'fixed' ? setScheduleFixed(event.target.value) : setSchedulePercent(event.target.value))}
                            data-testid="input-scheduling-deposit-value"
                          />
                          {scheduleType === 'percent' && <span className="text-sm text-muted-foreground">%</span>}
                        </div>
                      </div>
                      {scheduleInvalid && <p className="text-sm text-destructive" role="alert">{scheduleInvalid}</p>}
                    </div>
                  )}
                  {schedulePaymentMode === 'hold' && (
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="input-schedule-hold-hours">Hours the time stays open</label>
                      <Input id="input-schedule-hold-hours" className="w-28" type="number" min={1} step={1} value={scheduleHoldHours} onChange={(event) => setScheduleHoldHours(event.target.value)} data-testid="input-schedule-hold-hours" />
                      <p className="text-xs text-muted-foreground">The job sits lightly on the schedule. Payment locks the time. If the window is missed, the time reopens.</p>
                      {hoursProblem && <p className="text-sm text-destructive" role="alert">{hoursProblem}</p>}
                    </div>
                  )}
                </div>
              )}
            </div>
            <AutosaveIndicator label="Deposit rules" status={autosave.status} hasUnsaved={autosave.hasUnsaved} onRetry={() => { void autosave.retry(); }} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
