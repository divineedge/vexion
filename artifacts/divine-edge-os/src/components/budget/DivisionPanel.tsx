import React, { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Users, Building2, Target, TrendingUp, Clock, Package, Timer, AlertTriangle, Calculator,
} from 'lucide-react';
import {
  DivisionBudget, BudgetYear, computeDivision, OVERHEAD_CATEGORIES, resolvedWeeklyBillableHours,
  categoryAnnualAmount, companyCategoryOverheadAnnual, companyOverheadShare, expenseFrequency, customLineAmount, customLineFrequency, customLineWithAmount, customLineWithFrequency,
  materialCostAnnual, materialExpenseFrequency, salaryPayrollAnnual, divisionWithSharedRevenue,
  overheadLaborAnnualCost, overheadLaborBasePay, newOverheadLaborRole, OVERHEAD_LABOR_PRESETS, proportionalOverheadLaborShares,
  divisionWorkingWeeks,
  type CustomOverheadLine, type OverheadLaborRole, type OverheadPayType, type OverheadLaborAllocation,
} from '@/lib/budgetCalc';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Plus, Trash2 } from 'lucide-react';
import { NumField, Section, ResultCard, $, pct, ExpenseLineEditor, FrequencySelect, PriorYearPrice } from './shared';
import { CheckupPanel } from './CheckupPanel';
import { ScopedJobPricingFloor } from './ScopedJobPricingFloor';
import { divisionFloorBaseline } from '@/lib/jobPricingFloorBaseline';
import {
  BudgetInfoButton, DivisionAnnualOverheadInfo, DivisionBreakEvenInfo, DivisionJobFloorInfo,
  DivisionMonthlyOverheadInfo, DivisionNetProfitInfo, DivisionRequiredRevenueInfo, DivisionTargetRateInfo,
  DivisionTotalCostsInfo, EmployeeCostPerHourInfo, FieldLaborInfo, FixedCostPerHourInfo, ManHoursInfo,
  MaterialMarkupInfo, OwnerSalaryCostInfo, P4pCompanyCostInfo, P4pPayInfo, TotalLaborInfo,
} from './BudgetNumbersInfo';

export function DivisionPanel({
  division, year, annualWorkingWeeks, onChange, previousResults, previousYear,
}: {
  division: DivisionBudget;
  year: BudgetYear;
  annualWorkingWeeks: number;
  onChange: (d: DivisionBudget) => void;
  previousResults?: ReturnType<typeof computeDivision> | null;
  previousYear?: number;
}) {
  const set = <K extends keyof DivisionBudget>(key: K, val: DivisionBudget[K]) =>
    onChange({ ...division, [key]: val });

  const companyLaborShare = useMemo(
    () => proportionalOverheadLaborShares(year, annualWorkingWeeks).get(division.id) ?? 0,
    [year, annualWorkingWeeks, division.id],
  );
  const results = useMemo(
    () => computeDivision(division, annualWorkingWeeks, companyLaborShare),
    [division, annualWorkingWeeks, companyLaborShare],
  );

  const jpfBaseline = useMemo(
    () => divisionFloorBaseline(division, annualWorkingWeeks, companyLaborShare),
    [division, annualWorkingWeeks, companyLaborShare],
  );

  const cogsAnnual = materialCostAnnual(division);
  const salaryTotal = salaryPayrollAnnual(division) + results.overheadLaborAnnual + results.allocatedCompanyLabor;

  const budgetedForCheckup = useMemo(() => ({
    revenue: results.requiredRevenue,
    laborCost: results.totalLaborCost,
    materialCost: cogsAnnual,
    overheadByCategory: OVERHEAD_CATEGORIES.map(({ key, label }) => ({
      key, label, annual: categoryAnnualAmount(division, key) + (key === 'miscOverhead' ? results.customOverheadAnnual + results.offSeasonPayrollOverhead + results.overheadLaborAnnual + results.allocatedCompanyLabor + results.salaryExpenseAnnual : 0),
    })),
  }), [division, results, cogsAnnual]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* ── Left: Input Sections ── */}
      <div className="lg:col-span-2 space-y-4">

        <Section title="Division revenue" icon={Target}>
          <div className="max-w-xs pt-2">
            <NumField
              label="Division revenue"
              testId="input-division-revenue"
              value={division.revenue ?? 0}
              onChange={v => onChange(divisionWithSharedRevenue(division, v))}
              hint="Annual revenue for this division. The same amount is this division's income on Company Total."
            />
          </div>
        </Section>

        {/* Capacity */}
        <Section title="Company & Work Capacity" icon={Clock}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-2">
            <NumField label="Number of Crews" value={division.crewCount} onChange={v => set('crewCount', v)} prefix="" hint="Field crews producing revenue" />
            <NumField label="Weekly Billable Hours / Technician" value={resolvedWeeklyBillableHours(division)} onChange={v => set('weeklyBillableHours', v)} prefix="" hint="Productive hours each technician can sell in a working week" />
            <NumField label="Production Efficiency %" value={division.productionEfficiencyPct} onChange={v => set('productionEfficiencyPct', Math.min(100, v))} prefix="%" hint="% of hours that are billable (vs. drive time, setup)" />
          </div>
          <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">Owner / manager also works in the field</p>
              <p className="text-xs text-muted-foreground">
                On counts them as a productive worker, including when field employees are already on the crew, and includes their pay in the man-hour rate. Off leaves their pay out of that rate.
              </p>
            </div>
            <Switch
              checked={division.ownerWorksInField !== false}
              onCheckedChange={checked => set('ownerWorksInField', checked)}
              aria-label="Owner or manager also works in the field"
            />
          </div>
          <div className="mt-4 p-3 rounded-lg bg-muted/40 text-sm">
            <span className="inline-flex items-center gap-1">
              <span className="font-medium" data-testid="division-annual-billable-hours">{results.annualBillableHours.toLocaleString()} annual billable hours</span>
              <BudgetInfoButton id="division-billable-hours" label="annual billable hours" title="Annual billable hours"><ManHoursInfo /></BudgetInfoButton>
            </span>
            <span className="text-muted-foreground">
              {' '}across {results.productiveWorkers} productive worker{results.productiveWorkers !== 1 ? 's' : ''} on {division.crewCount} crew{division.crewCount !== 1 ? 's' : ''}
              {results.ownerIsProducing ? ' (including the owner/manager)' : ''}
            </span>
          </div>
        </Section>

        {/* Labor */}
        <Section title="Labor & Payroll" icon={Users}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-2">
            <NumField label="Owner / Operator Salary" value={division.ownerSalaryAnnual} onChange={v => set('ownerSalaryAnnual', v)} hint="Included in the man-hour rate when they work in the field" />
            <NumField label="Employees per Crew" value={division.employeesPerCrew} onChange={v => set('employeesPerCrew', v)} prefix="" hint="Field workers per crew (excl. owner)" />
            <NumField label="Avg. Employee Hourly Rate" value={division.avgEmployeeHourlyRate} onChange={v => set('avgEmployeeHourlyRate', v)} hint="Base wage rate" />
            <NumField label="Avg. Hrs / Week" value={division.avgEmployeeHoursPerWeek} onChange={v => set('avgEmployeeHoursPerWeek', v)} prefix="" hint="Including drive time, meetings" />
            <NumField label="Payroll Burden %" value={division.payrollBurdenPct} onChange={v => set('payrollBurdenPct', v)} prefix="%" hint="Taxes, FICA, WC — typically 18–25%" />
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Technician work schedule</label>
              <Select value={division.technicianSchedule === 'seasonal' ? 'seasonal' : 'year_round'} onValueChange={value => {
                const weeks = divisionWorkingWeeks(division, annualWorkingWeeks);
                if (value === 'seasonal') onChange({ ...division, technicianSchedule: 'seasonal', weeksWorkedPerYear: weeks });
                else onChange({ ...division, technicianSchedule: 'year_round', workingWeeks: weeks });
              }}>
                <SelectTrigger data-testid="select-technician-schedule"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="year_round">Year-round</SelectItem>
                  <SelectItem value="seasonal">Seasonal</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">{division.technicianSchedule === 'seasonal' ? 'Labor, capacity, and hourly overhead use the weeks this crew actually works.' : 'Labor, capacity, and hourly overhead use this division’s working weeks.'}</p>
            </div>
            <NumField
              label="Weeks Worked per Year"
              testId="input-division-working-weeks"
              value={division.technicianSchedule === 'seasonal'
                ? (division.weeksWorkedPerYear ?? division.workWeeksPerYear)
                : (division.workingWeeks ?? annualWorkingWeeks)}
              onChange={v => {
                if (division.technicianSchedule === 'seasonal') set('weeksWorkedPerYear', v);
                else onChange({ ...division, workingWeeks: v > 52 ? 52 : Math.max(0, v) });
              }}
              prefix=""
              hint={division.technicianSchedule === 'seasonal' ? 'Example: 32 weeks for mowing or spraying' : 'This division only. 1–52.'}
            />
          </div>
          {division.technicianSchedule === 'seasonal' && (
            <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Pay technicians year-round</p>
                <p className="text-xs text-muted-foreground">Wages for weeks outside the working season are overhead, spread across the billable hours they do work.</p>
              </div>
              <Switch checked={division.yearRoundPay === true} onCheckedChange={checked => set('yearRoundPay', checked)} aria-label="Pay technicians year-round" />
            </div>
          )}
          <div className="mt-4 p-3 rounded-lg bg-muted/40 text-sm space-y-0.5">
            <p>
              <span className="font-medium">{results.productiveWorkers}</span> productive workers total
              {' '}({results.totalEmployees} employees{results.ownerIsProducing ? ' + 1 owner/manager' : ''})
            </p>
            <p className="flex items-center justify-between gap-2">Annual field labor: <span className="inline-flex items-center gap-1"><span className="font-medium">{$(results.totalLaborCost - division.ownerSalaryAnnual)}</span> (wages + burden) <BudgetInfoButton id="division-field-labor" label="field labor" title="Field labor"><FieldLaborInfo /></BudgetInfoButton></span></p>
            <p className="flex items-center justify-between gap-2">Total labor incl. owner: <span className="inline-flex items-center gap-1"><span className="font-medium">{$(results.totalLaborCost)}</span> <BudgetInfoButton id="division-total-labor" label="total labor" title="Total labor"><TotalLaborInfo /></BudgetInfoButton></span></p>
          </div>
        </Section>

        <Section title="COGS / Supplies & Salary / Payroll" icon={Package}>
          <p className="text-xs text-muted-foreground pt-1 pb-3">
            COGS / supplies is materials at cost. It is included once in this division&apos;s job floor and in the company COGS total, and it is not added to overhead or the break-even rate. Salary / payroll is included once in overhead, the break-even rate, and the job floor. Field wages and the owner salary stay in Labor &amp; Payroll. Roles below are part of the salary total and are not added a second time.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <ExpenseLineEditor
              label="COGS / Supplies"
              amount={division.estimatedAnnualMaterialCost}
              frequency={materialExpenseFrequency(division.materialFrequency)}
              amountTestId="input-cogs-supplies"
              testId="expense-frequency-cogs"
              onAmount={v => set('estimatedAnnualMaterialCost', Math.max(0, v))}
              onFrequency={frequency => set('materialFrequency', frequency)}
            />
            <ExpenseLineEditor
              label="Salary / Payroll"
              amount={division.salaryPayroll ?? 0}
              frequency={expenseFrequency(division.salaryPayrollFrequency)}
              amountTestId="input-salary-payroll"
              testId="expense-frequency-salary"
              onAmount={v => set('salaryPayroll', Math.max(0, v))}
              onFrequency={frequency => set('salaryPayrollFrequency', frequency)}
            />
          </div>
          <OverheadLaborEditor division={division} annualWorkingWeeks={annualWorkingWeeks} companyLaborShare={companyLaborShare} onChange={roles => set('overheadLabor', roles)} />
        </Section>

        {/* Overhead */}
        <Section title="Overhead" icon={Building2}>
          <p className="text-xs text-muted-foreground pt-1 pb-3">Each line is monthly until you choose annual. Totals, man-hour rates, and the job floor use that choice immediately.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {OVERHEAD_CATEGORIES.map(({ key, label }) => {
              const share = companyOverheadShare(
                division.income ?? 0,
                year.divisions.map(item => item.income ?? 0),
                companyCategoryOverheadAnnual(year, key),
              );
              return (
                <ExpenseLineEditor
                  key={key}
                  label={label}
                  amount={division[key] as number}
                  frequency={expenseFrequency(division.overheadFrequency?.[key])}
                  testId={`expense-frequency-${key}`}
                  onAmount={v => set(key, v)}
                  onFrequency={frequency => set('overheadFrequency', { ...division.overheadFrequency, [key]: frequency })}
                  note={share == null ? null : `Share of company overhead: ${$(share)}/yr`}
                  noteTestId={`company-overhead-share-${key}`}
                />
              );
            })}
          </div>
          <div className="mt-4 space-y-2">
            <p className="text-xs font-medium">Custom overhead categories</p>
            {(division.customOverhead ?? []).map(line => (
              <div key={line.id} className="flex flex-wrap items-center gap-2">
                <Input value={line.name} onChange={event => set('customOverhead', (division.customOverhead ?? []).map(item => item.id === line.id ? { ...item, name: event.target.value } : item))} placeholder="Category name" />
                <Input type="number" min={0} className="w-32" value={customLineAmount(line)} onChange={event => set('customOverhead', (division.customOverhead ?? []).map(item => item.id === line.id ? customLineWithAmount(item, parseFloat(event.target.value) || 0) : item))} />
                <FrequencySelect
                  value={customLineFrequency(line)}
                  testId={`expense-frequency-${line.id}`}
                  onChange={frequency => set('customOverhead', (division.customOverhead ?? []).map(item => item.id === line.id ? customLineWithFrequency(item, frequency) : item))}
                />
                <Button type="button" variant="ghost" size="icon" onClick={() => set('customOverhead', (division.customOverhead ?? []).filter(item => item.id !== line.id))} aria-label={`Remove ${line.name || 'custom overhead'}`}><Trash2 className="w-4 h-4" /></Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => set('customOverhead', [...(division.customOverhead ?? []), { id: crypto.randomUUID(), name: '', monthlyAmount: 0, amount: 0, frequency: 'monthly' } satisfies CustomOverheadLine])}><Plus className="w-3.5 h-3.5" /> Add overhead category</Button>
          </div>
          <div className="mt-4 p-3 rounded-lg bg-muted/40 text-sm flex items-center justify-between">
            <span className="text-muted-foreground inline-flex items-center gap-1">Monthly overhead total <BudgetInfoButton id="division-monthly-overhead" label="monthly overhead" title="Monthly overhead"><DivisionMonthlyOverheadInfo /></BudgetInfoButton></span>
            <span className="font-semibold">{$(results.monthlyOverhead)} / mo</span>
          </div>
          <div className="mt-1 p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm flex items-center justify-between">
            <span className="text-amber-800 inline-flex items-center gap-1">Annual overhead total <BudgetInfoButton id="division-annual-overhead" label="annual overhead" title="Annual overhead"><DivisionAnnualOverheadInfo /></BudgetInfoButton></span>
            <span className="font-bold text-amber-900">{$(results.annualOverhead)} / yr</span>
          </div>
        </Section>

        {/* Goals */}
        <Section title="Profit Goals" icon={Target}>
          <div className="grid grid-cols-2 gap-4 pt-2">
            <NumField label="Target Net Margin %" value={division.targetNetMarginPct} onChange={v => set('targetNetMarginPct', Math.min(99, v))} prefix="%" hint="Net profit as % of revenue (10–35% is typical)" />
            <NumField label="Minimum Visit Hours" value={division.minimumVisitHours} onChange={v => set('minimumVisitHours', v)} prefix="" hint="Min. hours billed per stop (drive + setup + minimum job time)" />
          </div>
        </Section>

        {/* P4P Analysis */}
        <Section title="Employee Pay for Performance (P4P)" icon={TrendingUp} defaultOpen={false}>
          <p className="text-xs text-muted-foreground pt-1 pb-3">
            The employee earns whichever is greater: their guaranteed base rate, or their P4P
            percentage of revenue per productive man-hour — never both added together.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <NumField label="Employee Base Rate ($/hr)" value={division.employeeBaseHourlyRate} onChange={v => set('employeeBaseHourlyRate', v)} hint="Minimum guaranteed hourly pay" />
            <NumField label="P4P Percentage (%)" value={division.p4pPercentage} onChange={v => set('p4pPercentage', Math.min(100, v))} prefix="%" hint="% of revenue per productive man-hour the employee earns instead of base (25–45% is typical)" />
          </div>
          {results.requiredHourlyRate > 0 && (
            <div className="mt-4 rounded-lg border p-4 space-y-3">
              <p className="text-sm font-semibold">At your target rate of {$(results.requiredHourlyRate, 2)}/man-hr:</p>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Guaranteed base (with burden)</span>
                  <span>{$(division.employeeBaseHourlyRate * (1 + division.payrollBurdenPct / 100), 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">P4P: {division.p4pPercentage}% of revenue/man-hr</span>
                  <span className={results.isP4PActive ? 'text-emerald-700 font-medium' : 'text-muted-foreground'}>
                    {$(results.requiredHourlyRate * division.p4pPercentage / 100, 2)}/man-hr {results.isP4PActive ? '(active — pays more)' : '(below base — base pays)'}
                  </span>
                </div>
                <Separator />
                <div className="flex justify-between font-semibold">
                  <span className="inline-flex items-center gap-1">Employee earns <BudgetInfoButton id="division-p4p-pay" label="employee pay" title="Employee pay"><P4pPayInfo /></BudgetInfoButton></span>
                  <span className="text-emerald-700">{$(results.employeeTotalPayPerHour, 2)}/hr effective</span>
                </div>
                <div className="flex justify-between text-muted-foreground text-xs">
                  <span className="inline-flex items-center gap-1">Company labor cost/hr (pay + burden) <BudgetInfoButton id="division-p4p-cost" label="company labor cost per hour" title="Company labor cost per hour"><P4pCompanyCostInfo /></BudgetInfoButton></span>
                  <span>{$(results.companyLaborCostPerHour, 2)}</span>
                </div>
              </div>
            </div>
          )}
        </Section>

        {/* Division job pricing floor */}
        <Section title={`Job Pricing Floor — ${division.name}`} icon={Calculator} defaultOpen={false}>
          <ScopedJobPricingFloor
            scopeId={`div-${division.id}`}
            scopeLabel={division.name}
            saved={division.jobPricingFloor}
            baseline={jpfBaseline}
            onChange={next => set('jobPricingFloor', next)}
            baselineNote={`Wage and payroll burden follow this division's field employees. Monthly overhead is annualized expenses (monthly lines × 12, annual lines as entered, including custom categories and overhead/salaried labor) ÷ 12, plus owner salary ÷ 12. Company-wide labor that is split by billable hours is included. Monthly crew hours are crews × weekly billable hours × ${results.capacityWeeks} working weeks ÷ 12. Stop times and direct costs are example values.`}
          />
        </Section>

        {/* Checkups */}
        <Section title="Mid-Year & End-of-Year Checkup" icon={Timer} defaultOpen={false}>
          <p className="text-xs text-muted-foreground pt-1 pb-3">
            Enter actual results partway through the year and compare against what this division budgeted.
          </p>
          <div className="space-y-4">
            <CheckupPanel
              title="6-Month Checkup"
              description="Actuals for the first half of the year vs. this division's full-year budget."
              checkup={division.midYearCheckup}
              onChange={c => set('midYearCheckup', { ...c, completedAt: new Date().toISOString() })}
              budgeted={budgetedForCheckup}
            />
            <CheckupPanel
              title="End-of-Year Checkup"
              description="Final actuals for the year vs. budget."
              checkup={division.endYearCheckup}
              onChange={c => set('endYearCheckup', { ...c, completedAt: new Date().toISOString() })}
              budgeted={budgetedForCheckup}
            />
          </div>
        </Section>
      </div>

      {/* ── Right: Results Panel ── */}
      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card className="bg-primary text-primary-foreground">
          <CardHeader className="pb-2 pt-4">
            <CardTitle className="text-sm text-primary-foreground/70 flex items-center gap-1">Target Man-Hour Rate — {division.name} <BudgetInfoButton id="division-target-rate" label="target man-hour rate" title="Target man-hour rate" tone="inverse"><DivisionTargetRateInfo /></BudgetInfoButton></CardTitle>
            <p className="text-4xl font-extrabold">
              {results.requiredHourlyRate > 0 ? $(results.requiredHourlyRate, 2) : '—'}
              <span className="text-xl font-normal text-primary-foreground/60"> / man-hr</span>
            </p>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-primary-foreground/60">
              Rate needed to hit {division.targetNetMarginPct}% net margin across {results.manHoursYear.toLocaleString()} billable man-hours.
            </p>
            {results.breakEvenRate > 0 && (
              <p className="text-xs text-primary-foreground/60 mt-1 inline-flex items-center gap-1" data-testid="division-break-even">
                Break-even: {$(results.breakEvenRate, 2)}/man-hr
                <BudgetInfoButton id="division-break-even" label="break-even rate" title="Break-even rate" tone="inverse"><DivisionBreakEvenInfo /></BudgetInfoButton>
              </p>
            )}
            {previousResults && previousYear != null && (
              <PriorYearPrice inverse year={previousYear} testId="prior-year-target-rate" text={`${$(previousResults.requiredHourlyRate, 2)}/man-hr · break-even ${$(previousResults.breakEvenRate, 2)}/man-hr`} />
            )}
            {salaryTotal > 0 && (
              <p className="text-xs text-primary-foreground/70 mt-1 inline-flex items-start gap-1" data-testid="division-overhead-labor-rate">
                <span>Recovers {$(salaryTotal)} of salary / payroll across {results.manHoursYear.toLocaleString()} productive hours ({$((results.manHoursYear > 0 ? salaryTotal / results.manHoursYear : 0), 2)}/man-hr).</span>
                <BudgetInfoButton id="division-overhead-labor-rate" label="overhead labor per man-hour" title="Overhead labor per man-hour" tone="inverse"><p>This is non-billable salary recovered on each productive hour.</p><p>Overhead and salaried labor counted on this division, plus the company-wide share split onto it, divided by productive man-hours.</p><p>It is already inside the break-even rate and the job floor. It is not an extra charge on top of those.</p></BudgetInfoButton>
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2 pt-4">
            <CardTitle className="text-sm">How the Man-Hour Rate Is Split</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground inline-flex items-center gap-1">{results.ownerIsProducing ? 'Owner salary + overhead' : 'Overhead'} <BudgetInfoButton id="division-fixed-cost" label="owner salary and overhead per man-hour" title="Owner salary and overhead"><FixedCostPerHourInfo /></BudgetInfoButton></span>
              <span className="font-medium">{$(results.fixedCostPerManHour, 2)}/man-hr</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground inline-flex items-center gap-1">Employee wages + burden <BudgetInfoButton id="division-employee-cost" label="employee wages and burden per man-hour" title="Employee wages and burden"><EmployeeCostPerHourInfo /></BudgetInfoButton></span>
              <span className="font-medium">{$(results.employeeCostPerManHour, 2)}/man-hr</span>
            </div>
            <Separator />
            <div className="flex justify-between gap-4 font-semibold">
              <span className="inline-flex items-center gap-1">Break-even rate <BudgetInfoButton id="division-break-even-split" label="break-even rate" title="Break-even rate"><DivisionBreakEvenInfo /></BudgetInfoButton></span>
              <span>{$(results.breakEvenRate, 2)}/man-hr</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {$(results.hourlyRateRevenue)} required revenue ÷ {results.manHoursYear.toLocaleString()} total productive man-hours
              {' '}= {$(results.requiredHourlyRate, 2)} per man-hour at the {division.targetNetMarginPct}% margin goal.
            </p>
            {results.staffingRaisesRate && (
              <div className="mt-3 flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Adding employees raises this blended rate because each employee currently costs about
                  {' '}{$(results.employeeBurdenedCostPerProductiveHour, 2)} per productive hour after payroll burden,
                  which is above the manager-only break-even cost of {$(results.ownerOnlyBreakEvenRate, 2)} per productive hour.
                  Check the employee wage, paid hours, billable hours, and efficiency inputs.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 gap-3">
          <ResultCard label="Required Revenue" value={$(results.requiredRevenue)} sub="Annual gross" info={<BudgetInfoButton id="division-required-revenue" label="required revenue" title="Required revenue"><DivisionRequiredRevenueInfo /></BudgetInfoButton>} />
          <ResultCard label="Net Profit" value={$(results.netProfit)} sub={`${pct(division.targetNetMarginPct)} margin`} info={<BudgetInfoButton id="division-net-profit" label="net profit" title="Net profit"><DivisionNetProfitInfo /></BudgetInfoButton>} />
          <ResultCard label="Total Costs" value={$(results.totalAnnualCosts)} sub="Labor + overhead" info={<BudgetInfoButton id="division-total-costs" label="total costs" title="Total costs"><DivisionTotalCostsInfo /></BudgetInfoButton>} />
          <ResultCard label="Man-Hours" value={results.manHoursYear.toLocaleString()} sub={`${results.productiveWorkers} workers · per year`} info={<BudgetInfoButton id="division-man-hours" label="man-hours" title="Man-hours"><ManHoursInfo /></BudgetInfoButton>} />
        </div>

        {/* Minimum show-up cost */}
        <Card>
          <CardHeader className="pb-2 pt-4">
            <CardTitle className="text-sm flex items-center gap-2"><Package className="w-4 h-4 text-muted-foreground" /> Job Floor Price <BudgetInfoButton id="division-job-floor" label="job floor price" title="Job floor price"><DivisionJobFloorInfo /></BudgetInfoButton></CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">Calculated cost floor</p>
            <p className="text-3xl font-bold" data-testid="division-job-floor">{results.jobFloorCalculated > 0 ? $(results.jobFloorCalculated, 2) : '—'}</p>
            {previousResults && previousYear != null && (
              <PriorYearPrice year={previousYear} testId="prior-year-job-floor" text={$(previousResults.jobFloorCalculated, 2)} />
            )}
            <p className="text-xs text-muted-foreground mt-1">
              Labor, materials, and overhead for {division.minimumVisitHours} hour{division.minimumVisitHours !== 1 ? 's' : ''}, using {results.capacityWeeks} working weeks.
            </p>
            <p className="text-xs text-muted-foreground mt-1" data-testid="division-cogs-total">
              COGS / Supplies {$(cogsAnnual)} included in this floor
            </p>
            <div className="mt-3">
              <NumField label="Floor price override" value={division.floorPriceOverride ?? 0} onChange={v => set('floorPriceOverride', v > 0 ? v : null)} hint={division.floorPriceOverride != null ? `Using ${$(results.jobFloorPrice, 2)}. Clear to zero to follow the calculated floor.` : 'Leave at zero to keep the calculated floor.'} />
            </div>
          </CardContent>
        </Card>

        {/* Cost breakdown */}
        <Card>
          <CardHeader className="pb-2 pt-4">
            <CardTitle className="text-sm">Cost Breakdown</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {[
              { label: 'Field Labor', id: 'division-cost-field-labor', infoLabel: 'field labor', title: 'Field labor', body: <FieldLaborInfo />, val: results.totalLaborCost - division.ownerSalaryAnnual, testId: undefined as string | undefined },
              { label: 'Owner Salary', id: 'division-cost-owner-salary', infoLabel: 'owner salary', title: 'Owner salary', body: <OwnerSalaryCostInfo />, val: division.ownerSalaryAnnual, testId: undefined as string | undefined },
              { label: 'Salary / Payroll', id: 'division-cost-salary', infoLabel: 'salary and payroll', title: 'Salary / payroll', body: <p>Salary / payroll entered on this division, plus overhead and salaried roles counted here. It is already inside annual overhead, the break-even rate, and the job floor.</p>, val: salaryTotal, testId: 'division-salary-total' },
              { label: 'Other Overhead', id: 'division-cost-overhead', infoLabel: 'annual overhead', title: 'Annual overhead', body: <DivisionAnnualOverheadInfo />, val: results.annualOverhead - salaryTotal, testId: undefined as string | undefined },
              { label: 'COGS / Supplies', id: 'division-cost-cogs', infoLabel: 'COGS and supplies', title: 'COGS / supplies', body: <p>Materials and supplies at cost. Included once in the job floor. Not included in overhead or the break-even rate.</p>, val: cogsAnnual, testId: 'division-cogs-line' },
            ].map(({ label, id, infoLabel, title, body, val, testId }) => (
              <div key={label} className="flex items-center justify-between text-sm" data-testid={testId}>
                <span className="text-muted-foreground inline-flex items-center gap-1">{label} <BudgetInfoButton id={id} label={infoLabel} title={title}>{body}</BudgetInfoButton></span>
                <div className="flex items-center gap-2">
                  <div className="h-1.5 rounded bg-muted overflow-hidden w-16">
                    <div
                      className="h-full rounded bg-primary/60"
                      style={{ width: `${Math.min(100, results.totalAnnualCosts > 0 ? val / results.totalAnnualCosts * 100 : 0)}%` }}
                    />
                  </div>
                  <span className="font-medium w-24 text-right">{$(val)}</span>
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between text-sm font-semibold pt-1" data-testid="division-total-with-cogs">
              <span>Total including COGS</span>
              <span>{$(results.totalAnnualCosts + cogsAnnual)}</span>
            </div>
          </CardContent>
        </Card>

        {/* Material Markup */}
        <Card>
          <CardHeader className="pb-2 pt-4">
            <CardTitle className="text-sm flex items-center gap-1">Recommended Material Markup <BudgetInfoButton id="division-material-markup" label="material markup" title="Material markup"><MaterialMarkupInfo /></BudgetInfoButton></CardTitle>
          </CardHeader>
          <CardContent>
                {cogsAnnual > 0 ? (
              <>
                <p className="text-3xl font-bold">{results.recommendedMarkup}%</p>
                {previousResults && previousYear != null && (
                  <PriorYearPrice year={previousYear} testId="prior-year-material-markup" text={`${previousResults.recommendedMarkup}%`} />
                )}
                <p className="text-xs text-muted-foreground mt-1">
                  Covers this division's share of overhead attributable to materials ({$(results.overheadAllocatedToMaterials)} of {$(results.annualOverhead)} total) plus your {division.targetNetMarginPct}% margin target — not the full overhead burden, since labor billing already covers most of it.
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                Enter COGS / Supplies above to calculate a markup recommendation.
              </p>
            )}
          </CardContent>
        </Card>

        {/* Year over Year */}
        {previousResults && previousYear && (
          <Card>
            <CardHeader className="pb-2 pt-4">
              <CardTitle className="text-sm flex items-center gap-1">Year-over-Year vs. {previousYear} <BudgetInfoButton id="division-year-over-year" label="year-over-year change" title="Year-over-year change"><p>Each line is this year&apos;s figure minus the same figure from {previousYear}, for a division with the same name.</p><p>The badge is that difference as a percent of last year&apos;s number.</p><p>It compares saved budgets. It does not change this year&apos;s rate, floor, or markup.</p></BudgetInfoButton></CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {[
                { label: 'Required Man-Hour Rate', curr: results.requiredHourlyRate, prev: previousResults.requiredHourlyRate, fmt: (v: number) => `${$(v, 2)}/man-hr` },
                { label: 'Total Costs', curr: results.totalAnnualCosts, prev: previousResults.totalAnnualCosts, fmt: $ },
                { label: 'Net Profit', curr: results.netProfit, prev: previousResults.netProfit, fmt: $ },
              ].map(({ label, curr, prev, fmt }) => {
                const diff = curr - prev;
                const pctDiff = prev > 0 ? diff / prev * 100 : 0;
                return (
                  <div key={label} className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted-foreground">{label}</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground" data-testid={`prior-year-${label.toLowerCase().replace(/\s+/g, '-')}`}>{previousYear}: {fmt(prev)}</span>
                      <span className="font-medium">{fmt(curr)}</span>
                      <Badge
                        variant="outline"
                        className={`text-[10px] px-1.5 py-0 ${diff > 0 ? 'text-red-600 border-red-200' : diff < 0 ? 'text-emerald-600 border-emerald-200' : ''}`}
                      >
                        {diff > 0 ? '+' : ''}{pct(pctDiff)}
                      </Badge>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

const ALLOCATION_LABEL: Record<OverheadLaborAllocation, string> = {
  division: 'This division',
  company_proportional: 'Company-wide, split by billable hours',
  company_total: 'Company-wide, company total only',
};

function OverheadLaborEditor({
  division, annualWorkingWeeks, companyLaborShare, onChange,
}: {
  division: DivisionBudget;
  annualWorkingWeeks: number;
  companyLaborShare: number;
  onChange: (roles: OverheadLaborRole[]) => void;
}) {
  const roles = division.overheadLabor ?? [];
  const workingWeeks = divisionWorkingWeeks(division, annualWorkingWeeks);
  const patch = (id: string, next: Partial<OverheadLaborRole>) => onChange(roles.map(role => role.id === id ? { ...role, ...next } : role));
  const divisionAnnual = roles.reduce((sum, role) => role.allocation === 'division' ? sum + overheadLaborAnnualCost(role, workingWeeks, division.payrollBurdenPct) : sum, 0);
  const payrollAnnual = salaryPayrollAnnual(division) + divisionAnnual + companyLaborShare;
  return (
    <div className="mt-6 space-y-3 border-t pt-4" data-testid="overhead-labor-section">
      <div>
        <p className="text-sm font-medium">Salary / Payroll roles</p>
        <p className="text-xs text-muted-foreground">
          Non-billable roles (office, shop, sales, admin). Annual salary, or hourly rate × hours/week × {workingWeeks} working weeks, plus payroll tax and burden. These roles are part of the Salary / Payroll total above, together with the salary / payroll expense line. They are separate from field wages and the owner salary in Labor & Payroll. Division roles are recovered on this division&apos;s productive hours. Company-wide roles are split across divisions by productive hours, or kept in the company total only.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {OVERHEAD_LABOR_PRESETS.map(preset => (
          <Button key={preset.id} type="button" variant="outline" size="sm" data-testid={`overhead-labor-preset-${preset.id}`} onClick={() => onChange([...roles, newOverheadLaborRole(preset.name)])}>
            {preset.name}
          </Button>
        ))}
        <Button type="button" variant="outline" size="sm" className="gap-1" data-testid="overhead-labor-add" onClick={() => onChange([...roles, newOverheadLaborRole()])}>
          <Plus className="w-3.5 h-3.5" /> Add role
        </Button>
      </div>
      {roles.map(role => {
        const burdened = overheadLaborAnnualCost(role, workingWeeks, division.payrollBurdenPct);
        const base = overheadLaborBasePay(role, workingWeeks);
        return (
          <div key={role.id} className="rounded-lg border p-3 space-y-3" data-testid="overhead-labor-role">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[12rem] flex-1 space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Role / employee name</label>
                <Input aria-label="Role or employee name" data-testid="overhead-labor-name" value={role.name} placeholder="Office Manager" onChange={event => patch(role.id, { name: event.target.value })} />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Pay type</label>
                <select
                  aria-label="Pay type"
                  data-testid="overhead-labor-pay-type"
                  className="h-9 rounded-md border bg-background px-2 text-sm"
                  value={role.payType}
                  onChange={event => patch(role.id, { payType: event.target.value as OverheadPayType })}
                >
                  <option value="annual_salary">Annual salary</option>
                  <option value="hourly">Hourly overhead</option>
                </select>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${role.name || 'overhead labor'}`} onClick={() => onChange(roles.filter(item => item.id !== role.id))}><Trash2 className="w-4 h-4" /></Button>
            </div>
            {role.payType === 'hourly' ? (
              <div className="grid grid-cols-2 gap-3">
                <NumField label="Hourly rate" value={role.hourlyRate} onChange={value => patch(role.id, { hourlyRate: value })} hint="Overhead wage, not a field billable rate" />
                <NumField label="Hours / week" value={role.hoursPerWeek} onChange={value => patch(role.id, { hoursPerWeek: value })} prefix="" hint={`× ${workingWeeks} working weeks`} />
              </div>
            ) : (
              <NumField label="Annual salary" value={role.annualAmount} onChange={value => patch(role.id, { annualAmount: value })} hint="Paid whether or not this person bills field hours" />
            )}
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  data-testid="overhead-labor-inherit-burden"
                  checked={role.inheritBurden}
                  onChange={event => patch(role.id, { inheritBurden: event.target.checked })}
                />
                Use division payroll burden ({division.payrollBurdenPct}%)
              </label>
              {!role.inheritBurden && (
                <div className="w-40">
                  <NumField label="Payroll tax & burden %" value={role.payrollBurdenPct} onChange={value => patch(role.id, { payrollBurdenPct: value })} prefix="%" />
                </div>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Allocation</label>
              <select
                aria-label="Allocation"
                data-testid="overhead-labor-allocation"
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={role.allocation}
                onChange={event => patch(role.id, { allocation: event.target.value as OverheadLaborAllocation })}
              >
                {(Object.keys(ALLOCATION_LABEL) as OverheadLaborAllocation[]).map(key => (
                  <option key={key} value={key}>{ALLOCATION_LABEL[key]}</option>
                ))}
              </select>
            </div>
            <p className="text-xs text-muted-foreground" data-testid="overhead-labor-role-cost">
              {role.payType === 'hourly' ? `${$(role.hourlyRate, 2)} × ${role.hoursPerWeek} hrs/wk × ${workingWeeks} wks = ${$(base)} base. ` : ''}
              Burdened {$(burdened)} / yr · {$(burdened / 12)} / mo.
              {role.allocation === 'division' ? ' Counted in this division’s overhead, break-even rate, and job floor.' : role.allocation === 'company_proportional' ? ' Split across divisions by productive hours, then recovered on each division’s billable hours.' : ' Rolled into company total overhead only. This division’s rate does not include it.'}
            </p>
          </div>
        );
      })}
      <div className="rounded-lg bg-muted/40 p-3 text-sm" data-testid="overhead-labor-annual-total">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">Salary / payroll in this division</span>
          <span className="font-semibold">{$(payrollAnnual)} / yr · {$(payrollAnnual / 12)} / mo</span>
        </div>
        {companyLaborShare > 0 && <p className="text-[11px] text-muted-foreground mt-1">Includes {$(companyLaborShare)} of company-wide labor spread by productive hours.</p>}
      </div>
    </div>
  );
}
