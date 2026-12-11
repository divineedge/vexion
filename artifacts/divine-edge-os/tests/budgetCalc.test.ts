import { describe, expect, it } from "vitest";
import {
  OVERHEAD_CATEGORIES,
  computeDivision,
  computeCompanyTotal,
  defaultBudgetYear,
  defaultDivision,
  annualizedExpense,
  monthlyExpense,
  clampAnnualWorkingWeeks,
  migrateBudgetPayload,
  overheadLaborAnnualCost,
  newOverheadLaborRole,
  carryForwardBudgetYear,
  resolveBudgetYear,
  companyOverheadShare,
  companyCategoryOverheadAnnual,
  materialCostAnnual,
  salaryPayrollAnnual,
  companyCogsAnnual,
  companySalaryAnnual,
  divisionWithSharedRevenue,
  type DivisionBudget,
  type OverheadLaborRole,
} from "../src/lib/budgetCalc";
import { companyFloorBaseline, divisionFloorBaseline } from "../src/lib/jobPricingFloorBaseline";

function budgetWithWorkers(employeeCount: number, payrollBurdenPct = 0): DivisionBudget {
  const division = defaultDivision("Man-hour test");
  for (const { key } of OVERHEAD_CATEGORIES) division[key] = 0;
  return {
    ...division,
    crewCount: 1,
    employeesPerCrew: employeeCount,
    ownerWorksInField: true,
    ownerSalaryAnnual: 100_000,
    avgEmployeeHourlyRate: 25,
    avgEmployeeHoursPerWeek: 40,
    payrollBurdenPct,
    workWeeksPerYear: 50,
    workDaysPerWeek: 5,
    billableHoursPerDay: 8,
    productionEfficiencyPct: 100,
    targetNetMarginPct: 0,
  };
}

describe("budget man-hour rate", () => {
  it("counts the productive manager when no field employees exist", () => {
    const result = computeDivision(budgetWithWorkers(0));

    expect(result.productiveWorkers).toBe(1);
    expect(result.manHoursYear).toBe(2_000);
    expect(result.requiredHourlyRate).toBe(50);
  });

  it("spreads manager and employee costs over both workers' man-hours", () => {
    const result = computeDivision(budgetWithWorkers(1));

    expect(result.productiveWorkers).toBe(2);
    expect(result.manHoursYear).toBe(4_000);
    expect(result.totalAnnualCosts).toBe(150_000);
    expect(result.requiredHourlyRate).toBe(37.5);
  });

  it("spreads costs over manager plus two employees", () => {
    const result = computeDivision(budgetWithWorkers(2));

    expect(result.productiveWorkers).toBe(3);
    expect(result.manHoursYear).toBe(6_000);
    expect(result.totalAnnualCosts).toBe(200_000);
    expect(result.requiredHourlyRate).toBeCloseTo(33.3333, 4);
  });

  it("includes payroll burden without dropping the manager's capacity", () => {
    const result = computeDivision(budgetWithWorkers(1, 20));

    expect(result.employeeLaborCost).toBe(60_000);
    expect(result.manHoursYear).toBe(4_000);
    expect(result.requiredHourlyRate).toBe(40);
  });

  it("leaves the owner's pay out of the rate when they are not in the field", () => {
    const on = computeDivision(budgetWithWorkers(1));
    const division = budgetWithWorkers(1);
    division.ownerWorksInField = false;

    const result = computeDivision(division);

    expect(result.productiveWorkers).toBe(1);
    expect(result.manHoursYear).toBe(2_000);
    expect(result.totalLaborCost).toBe(150_000);
    expect(result.laborCostInRate).toBe(50_000);
    expect(result.requiredHourlyRate).toBe(25);
    expect(result.breakEvenRate).toBe(25);
    expect(result.requiredHourlyRate).toBeLessThan(on.requiredHourlyRate);
    expect(result.jobFloorCalculated).toBeCloseTo(150_000 / 2_000, 5);
    expect(result.recommendedMarkup).toBe(on.recommendedMarkup);
  });

  it("counts the owner as the worker when no field employees exist and the toggle is on", () => {
    const year = defaultBudgetYear(2026);
    const solo = { ...year.divisions[0], crewCount: 1, employeesPerCrew: 0 };
    const on = computeDivision({ ...solo, ownerWorksInField: true }, year.annualWorkingWeeks);
    const off = computeDivision({ ...solo, ownerWorksInField: false }, year.annualWorkingWeeks);

    expect(on.totalEmployees).toBe(0);
    expect(on.productiveWorkers).toBe(1);
    expect(on.manHoursYear).toBe(1_536);
    expect(on.laborCostInRate).toBe(on.totalLaborCost);
    expect(on.requiredHourlyRate).toBeCloseTo(112.69, 2);
    expect(on.breakEvenRate).toBeCloseTo(78.88, 2);
    expect(off.productiveWorkers).toBe(0);
    expect(off.manHoursYear).toBe(0);
    expect(off.laborCostInRate).toBe(0);
    expect(off.requiredHourlyRate).toBe(0);
    expect(on.requiredHourlyRate).toBeGreaterThan(off.requiredHourlyRate);
    expect(on.totalLaborCost).toBe(off.totalLaborCost);
    expect(on.jobFloorCalculated).toBeCloseTo((on.totalLaborCost + on.annualOverhead) / on.manHoursYear, 5);
    expect(off.recommendedMarkup).toBe(on.recommendedMarkup);
  });

  it("still includes the owner when field employees exist and raises the rate while the toggle is on", () => {
    const year = defaultBudgetYear(2026);
    const division = year.divisions[0];
    const on = computeDivision({ ...division, ownerWorksInField: true }, year.annualWorkingWeeks);
    const off = computeDivision({ ...division, ownerWorksInField: false }, year.annualWorkingWeeks);

    expect(on.totalEmployees).toBe(4);
    expect(on.productiveWorkers).toBe(5);
    expect(off.productiveWorkers).toBe(4);
    expect(on.manHoursYear).toBe(7_680);
    expect(off.manHoursYear).toBe(6_144);
    expect(on.laborCostInRate).toBe(on.totalLaborCost);
    expect(off.laborCostInRate).toBe(on.totalLaborCost - division.ownerSalaryAnnual);
    expect(on.requiredHourlyRate).toBeCloseTo(53.91, 2);
    expect(off.requiredHourlyRate).toBeCloseTo(52.27, 2);
    expect(on.breakEvenRate).toBeCloseTo(37.74, 2);
    expect(off.breakEvenRate).toBeCloseTo(36.59, 2);
    expect(on.requiredHourlyRate).toBeGreaterThan(off.requiredHourlyRate);
    expect(on.jobFloorCalculated).toBeCloseTo((on.totalLaborCost + on.annualOverhead) / on.manHoursYear, 5);
    expect(off.jobFloorCalculated).toBeCloseTo((off.totalLaborCost + off.annualOverhead) / off.manHoursYear, 5);
    expect(off.totalLaborCost).toBe(on.totalLaborCost);
    expect(off.recommendedMarkup).toBe(on.recommendedMarkup);
  });

  it("rolls multiple divisions up using all productive man-hours", () => {
    const oneEmployee = budgetWithWorkers(1);
    const twoEmployees = budgetWithWorkers(2);
    const year = {
      ...defaultBudgetYear(2026),
      annualWorkingWeeks: 50,
      divisions: [oneEmployee, twoEmployees],
    };

    const result = computeCompanyTotal(year);

    expect(result.combinedProductiveWorkers).toBe(5);
    expect(result.combinedManHours).toBe(10_000);
    expect(result.combinedTotalAnnualCosts).toBe(350_000);
    expect(result.combinedRequiredHourlyRate).toBe(35);

    oneEmployee.ownerWorksInField = false;
    twoEmployees.ownerWorksInField = false;
    const officeOnly = computeCompanyTotal(year);
    expect(officeOnly.combinedProductiveWorkers).toBe(3);
    expect(officeOnly.combinedManHours).toBe(6_000);
    expect(officeOnly.combinedLaborCost).toBe(350_000);
    expect(officeOnly.combinedBreakEvenRate).toBe(150_000 / 6_000);
    expect(officeOnly.combinedRequiredHourlyRate).toBe(25);
    expect(officeOnly.companyJobFloorCalculated).toBeCloseTo(350_000 / 6_000, 5);
    expect(result.monthlyOverheadExpense).toBe(result.combinedAnnualOverhead / 12);
  });

  it("prices seasonal labor on weeks worked and parks year-round off-season pay in overhead", () => {
    const division = budgetWithWorkers(1);
    division.technicianSchedule = "seasonal";
    division.weeksWorkedPerYear = 32;
    division.yearRoundPay = true;
    division.weeklyBillableHours = 35;
    const result = computeDivision(division, 48);
    expect(result.capacityWeeks).toBe(32);
    expect(result.payrollWeeks).toBe(48);
    expect(result.annualBillableHours).toBe(Math.round(2 * 35 * 32));
    expect(result.employeeLaborCost).toBe(25 * 40 * 32 * 1);
    expect(result.offSeasonPayrollOverhead).toBe(25 * 40 * 16);
  });

  it("keeps each year-round division on its own working weeks", () => {
    const lawn = budgetWithWorkers(1);
    lawn.id = "lawn";
    lawn.workingWeeks = 40;
    lawn.weeklyBillableHours = 35;
    const snow = budgetWithWorkers(1);
    snow.id = "snow";
    snow.workingWeeks = 20;
    snow.weeklyBillableHours = 35;
    const year = { ...defaultBudgetYear(2026), annualWorkingWeeks: 48, divisions: [lawn, snow] };

    const totals = computeCompanyTotal(year);
    expect(totals.rows[0].results.capacityWeeks).toBe(40);
    expect(totals.rows[1].results.capacityWeeks).toBe(20);
    expect(totals.rows[0].results.employeeLaborCost).toBe(25 * 40 * 40);
    expect(totals.rows[1].results.employeeLaborCost).toBe(25 * 40 * 20);
    expect(totals.rows[0].results.annualBillableHours).toBe(Math.round(2 * 35 * 40));
    expect(totals.rows[1].results.annualBillableHours).toBe(Math.round(2 * 35 * 20));
    expect(totals.combinedManHours).toBe(totals.rows[0].results.manHoursYear + totals.rows[1].results.manHoursYear);

    lawn.workingWeeks = 30;
    const changed = computeCompanyTotal(year);
    expect(changed.rows[0].results.capacityWeeks).toBe(30);
    expect(changed.rows[0].results.annualBillableHours).toBe(Math.round(2 * 35 * 30));
    expect(changed.rows[1].results.capacityWeeks).toBe(20);
    expect(changed.rows[1].results.annualBillableHours).toBe(totals.rows[1].results.annualBillableHours);
    expect(changed.rows[1].division.workingWeeks).toBe(20);
  });

  it("rolls custom division overhead into company miscellaneous", () => {
    const division = budgetWithWorkers(0);
    division.customOverhead = [{ id: "storage", name: "Storage yard", monthlyAmount: 100 }];
    const year = { ...defaultBudgetYear(2026), annualWorkingWeeks: 50, divisions: [division] };
    const result = computeCompanyTotal(year);
    const misc = result.overheadByCategory.find(line => line.key === "miscOverhead");
    expect(misc?.effective).toBe(1200);
    expect(result.monthlyOverheadExpense).toBe(100);
  });
});

describe("expense frequency", () => {
  it("annualizes a monthly amount and leaves an annual amount unchanged", () => {
    expect(annualizedExpense(100, "monthly")).toBe(1_200);
    expect(monthlyExpense(100, "monthly")).toBe(100);
    expect(annualizedExpense(1_200, "annual")).toBe(1_200);
    expect(monthlyExpense(1_200, "annual")).toBe(100);
  });

  it("treats a division line with no frequency as monthly", () => {
    const division = budgetWithWorkers(0);
    division.fuelMaintenance = 100;
    const result = computeDivision(division);
    expect(result.annualOverhead).toBe(1_200);
    expect(result.monthlyOverhead).toBe(100);
    division.overheadFrequency = { fuelMaintenance: "annual" };
    const annual = computeDivision(division);
    expect(annual.annualOverhead).toBe(100);
    expect(annual.monthlyOverhead).toBeCloseTo(100 / 12, 5);
    expect(annual.breakEvenRate).toBeCloseTo(annual.totalAnnualCosts / annual.manHoursYear, 5);
  });

  it("rolls an annual line into the company total without multiplying it by 12", () => {
    const division = budgetWithWorkers(0);
    division.generalLiabilityInsurance = 3600;
    division.overheadFrequency = { generalLiabilityInsurance: "annual" };
    const totals = computeCompanyTotal({ ...defaultBudgetYear(2026), divisions: [division] });
    const insurance = totals.overheadByCategory.find(row => row.key === "generalLiabilityInsurance");
    expect(insurance?.effective).toBe(3600);
    expect(totals.monthlyOverheadExpense).toBeCloseTo(totals.combinedAnnualOverhead / 12, 5);
    expect(computeDivision(division).monthlyOverhead).toBeCloseTo(300, 5);
  });

  it("adds custom lines using each line's frequency", () => {
    const division = budgetWithWorkers(0);
    division.customOverhead = [
      { id: "m", name: "Shop", monthlyAmount: 50, amount: 50, frequency: "monthly" },
      { id: "a", name: "License", monthlyAmount: 50, amount: 600, frequency: "annual" },
    ];
    expect(computeDivision(division).annualOverhead).toBe(1_200);
    const year = { ...defaultBudgetYear(2026), divisions: [division] };
    expect(computeCompanyTotal(year).combinedAnnualOverhead).toBe(1_200);
    expect(computeCompanyTotal(year).monthlyOverheadExpense).toBe(100);
  });

  it("defaults saved lines and weeks when the frequency key is missing", () => {
    const [year] = migrateBudgetPayload({
      year: 2026,
      divisions: [{ name: "Main", fuelMaintenance: 10, customOverhead: [{ id: "yard", name: "Yard", monthlyAmount: 25 }] }],
    });
    expect(year.annualWorkingWeeks).toBe(48);
    expect(year.divisions[0].technicianSchedule).not.toBe("seasonal");
    expect(year.divisions[0].workingWeeks).toBe(48);
    expect(year.divisions[0].overheadFrequency).toEqual({});
    expect(year.divisions[0].fuelMaintenance).toBe(10);
    expect(year.divisions[0].customOverhead[0].frequency).toBe("monthly");
    expect(year.divisions[0].customOverhead[0].monthlyAmount).toBe(25);
    expect(year.divisions[0].overheadLabor).toEqual([]);
    expect(clampAnnualWorkingWeeks("", 40)).toBe(40);
    expect(clampAnnualWorkingWeeks("40", 48)).toBe(40);
    expect(clampAnnualWorkingWeeks("0", 48)).toBe(1);
    expect(clampAnnualWorkingWeeks("99", 48)).toBe(52);
  });
});

function salaried(over: Partial<OverheadLaborRole> = {}): OverheadLaborRole {
  return { ...newOverheadLaborRole("Office Manager"), annualAmount: 60_000, ...over, id: over.id ?? "office" };
}

describe("overhead and salaried labor", () => {
  it("adds a burdened annual salary to division overhead, break-even, and the job floor", () => {
    const division = budgetWithWorkers(0);
    division.overheadLabor = [salaried({ annualAmount: 12_000, inheritBurden: true })];
    const result = computeDivision(division);
    expect(overheadLaborAnnualCost(division.overheadLabor[0], 50, 0)).toBe(12_000);
    expect(result.overheadLaborAnnual).toBe(12_000);
    expect(result.annualOverhead).toBe(12_000);
    expect(result.monthlyOverhead).toBe(1_000);
    expect(result.totalAnnualCosts).toBe(112_000);
    expect(result.breakEvenRate).toBe(56);
    expect(result.requiredHourlyRate).toBe(56);
    expect(result.jobFloorCalculated).toBe(56);
    expect(divisionFloorBaseline(division).monthlyOverhead).toBeCloseTo(result.monthlyOverhead + 100_000 / 12, 2);
  });

  it("annualizes hourly overhead as rate × hours/week × working weeks and can use its own burden", () => {
    const division = budgetWithWorkers(0);
    division.payrollBurdenPct = 22;
    division.overheadLabor = [salaried({
      payType: "hourly", hourlyRate: 20, hoursPerWeek: 10, annualAmount: 0,
      inheritBurden: false, payrollBurdenPct: 10,
    })];
    const result = computeDivision(division, 48);
    expect(result.overheadLaborAnnual).toBe(20 * 10 * 48 * 1.1);
    expect(result.monthlyOverhead).toBeCloseTo(result.overheadLaborAnnual / 12, 5);
    expect(result.breakEvenRate).toBeCloseTo(result.totalAnnualCosts / result.manHoursYear, 5);
  });

  it("uses each division's own weeks for hourly overhead, including a seasonal crew", () => {
    const yearRound = budgetWithWorkers(0);
    yearRound.id = "office";
    yearRound.workingWeeks = 30;
    yearRound.overheadLabor = [salaried({
      id: "hourly-office", payType: "hourly", hourlyRate: 20, hoursPerWeek: 10, annualAmount: 0, inheritBurden: false, payrollBurdenPct: 0,
    })];
    const seasonal = budgetWithWorkers(0);
    seasonal.id = "shop";
    seasonal.technicianSchedule = "seasonal";
    seasonal.weeksWorkedPerYear = 16;
    seasonal.overheadLabor = [salaried({
      id: "hourly-shop", payType: "hourly", hourlyRate: 15, hoursPerWeek: 8, annualAmount: 0, inheritBurden: false, payrollBurdenPct: 0,
    })];
    const year = { ...defaultBudgetYear(2026), annualWorkingWeeks: 50, divisions: [yearRound, seasonal] };
    const totals = computeCompanyTotal(year);
    expect(totals.rows[0].results.overheadLaborAnnual).toBe(20 * 10 * 30);
    expect(totals.rows[1].results.overheadLaborAnnual).toBe(15 * 8 * 16);
    expect(totals.rows[0].results.capacityWeeks).toBe(30);
    expect(totals.rows[1].results.capacityWeeks).toBe(16);
    expect(totals.overheadLaborAnnual).toBe(20 * 10 * 30 + 15 * 8 * 16);
  });

  it("snapshots company weeks onto a year-round division and keeps an edited value", () => {
    const [loaded] = migrateBudgetPayload({
      year: 2026,
      annualWorkingWeeks: 44,
      divisions: [
        { name: "Lawn", technicianSchedule: "year_round" },
        { name: "Snow", technicianSchedule: "year_round", workingWeeks: 18 },
        { name: "Spray", technicianSchedule: "seasonal", weeksWorkedPerYear: 28 },
      ],
    });
    expect(loaded.divisions[0].workingWeeks).toBe(44);
    expect(loaded.divisions[1].workingWeeks).toBe(18);
    expect(loaded.divisions[2].workingWeeks).toBeUndefined();
    expect(loaded.divisions[2].weeksWorkedPerYear).toBe(28);
    loaded.annualWorkingWeeks = 50;
    const totals = computeCompanyTotal(loaded);
    expect(totals.rows[0].results.capacityWeeks).toBe(44);
    expect(totals.rows[1].results.capacityWeeks).toBe(18);
    expect(totals.rows[2].results.capacityWeeks).toBe(28);
  });

  it("inherits the division payroll burden when the role does not set its own", () => {
    const division = budgetWithWorkers(0, 25);
    division.overheadLabor = [salaried({ annualAmount: 40_000, inheritBurden: true, payrollBurdenPct: 0 })];
    expect(computeDivision(division).overheadLaborAnnual).toBe(50_000);
  });

  it("keeps company-total labor out of the division rate and inside the company overhead and floor", () => {
    const division = budgetWithWorkers(0);
    division.overheadLabor = [salaried({ annualAmount: 12_000, allocation: "company_total" })];
    const alone = computeDivision(division, 50);
    expect(alone.overheadLaborAnnual).toBe(0);
    expect(alone.annualOverhead).toBe(0);
    expect(alone.breakEvenRate).toBe(50);
    const year = { ...defaultBudgetYear(2026), annualWorkingWeeks: 50, divisions: [division] };
    const totals = computeCompanyTotal(year);
    expect(totals.overheadLaborAnnual).toBe(12_000);
    expect(totals.overheadLaborMonthly).toBe(1_000);
    expect(totals.combinedAnnualOverhead).toBe(12_000);
    expect(totals.monthlyOverheadExpense).toBe(1_000);
    expect(totals.combinedBreakEvenRate).toBe(112_000 / 2_000);
    expect(totals.companyJobFloorCalculated).toBeCloseTo(112_000 / 2_000, 5);
    const without = companyFloorBaseline({ ...year, divisions: [{ ...division, overheadLabor: [] }] });
    expect(companyFloorBaseline(year).monthlyOverhead - without.monthlyOverhead).toBeCloseTo(1_000, 2);
  });

  it("splits company-wide labor across divisions in proportion to productive hours", () => {
    const lawn = budgetWithWorkers(0);
    lawn.id = "lawn";
    lawn.overheadLabor = [salaried({ annualAmount: 10_000, allocation: "company_proportional" })];
    const snow = budgetWithWorkers(1);
    snow.id = "snow";
    snow.ownerSalaryAnnual = 0;
    const year = { ...defaultBudgetYear(2026), annualWorkingWeeks: 50, divisions: [lawn, snow] };
    const totals = computeCompanyTotal(year);
    const lawnHours = totals.rows[0].results.manHoursYear;
    const snowHours = totals.rows[1].results.manHoursYear;
    expect(lawnHours).toBe(2_000);
    expect(snowHours).toBe(4_000);
    expect(totals.rows[0].results.allocatedCompanyLabor).toBeCloseTo(10_000 * 2_000 / 6_000, 5);
    expect(totals.rows[1].results.allocatedCompanyLabor).toBeCloseTo(10_000 * 4_000 / 6_000, 5);
    expect(totals.rows[0].results.overheadLaborAnnual).toBe(0);
    expect(totals.overheadLaborAnnual).toBe(10_000);
    expect(totals.combinedAnnualOverhead).toBe(10_000);
    expect(totals.monthlyOverheadExpense).toBeCloseTo(10_000 / 12, 5);
    expect(totals.combinedTotalAnnualCosts).toBe(100_000 + 50_000 + 10_000);
    const floor = divisionFloorBaseline(lawn, 50, totals.rows[0].results.allocatedCompanyLabor);
    expect(floor.monthlyOverhead).toBeCloseTo(totals.rows[0].results.monthlyOverhead + 100_000 / 12, 2);
  });

  it("drops unnamed roles on reload and keeps a saved salary", () => {
    const [year] = migrateBudgetPayload({
      year: 2026,
      divisions: [{
        name: "Main",
        overheadLabor: [
          { id: "ok", name: "Shop Mechanic", payType: "annual_salary", annualAmount: 30_000, inheritBurden: false, payrollBurdenPct: 10, allocation: "division" },
          { name: "   " },
        ],
      }],
    });
    expect(year.divisions[0].overheadLabor).toHaveLength(1);
    expect(year.divisions[0].overheadLabor?.[0].name).toBe("Shop Mechanic");
    expect(computeDivision(year.divisions[0], 48).overheadLaborAnnual).toBe(33_000);
  });
});

describe("budget year carry-forward", () => {
  it("keeps divisions and checkup numbers the first time a later year is opened", () => {
    const prior = defaultBudgetYear(2026);
    prior.savedAt = "2026-06-01T00:00:00.000Z";
    prior.companyTotalRevenue = 120_000;
    prior.companyOverhead = { fuelMaintenance: 1_000, vehiclePayments: 500 };
    prior.companyOverheadFrequency = { fuelMaintenance: "annual", vehiclePayments: "monthly" };
    prior.divisions = [
      { ...defaultDivision("Lawn"), id: "lawn", income: 60_000, revenue: 70_000, fuelMaintenance: 100 },
      { ...defaultDivision("Snow"), id: "snow", income: 40_000, revenue: 50_000, vehiclePayments: 80 },
    ];

    const opened = resolveBudgetYear([prior], 2027);

    expect(opened.year).toBe(2027);
    expect(opened.savedAt).toBeUndefined();
    expect(opened.divisions.map(division => division.name)).toEqual(["Lawn", "Snow"]);
    expect(opened.divisions.map(division => division.id)).toEqual(["lawn", "snow"]);
    expect(opened.divisions[0].fuelMaintenance).toBe(100);
    expect(opened.divisions[0].revenue).toBe(70_000);
    expect(opened.divisions[1].income).toBe(40_000);
    expect(opened.companyTotalRevenue).toBe(120_000);
    expect(opened.companyOverhead?.vehiclePayments).toBe(500);
    expect(opened.divisions[0]).not.toBe(prior.divisions[0]);
    opened.divisions[0].fuelMaintenance = 1;
    expect(prior.divisions[0].fuelMaintenance).toBe(100);
  });

  it("does not copy again once that year has been stored", () => {
    const prior = defaultBudgetYear(2026);
    prior.divisions = [
      { ...defaultDivision("Lawn"), id: "lawn", revenue: 70_000, income: 60_000, fuelMaintenance: 100 },
      { ...defaultDivision("Snow"), id: "snow", revenue: 50_000, income: 40_000 },
    ];
    const first = carryForwardBudgetYear(prior, 2027);
    const saved = {
      ...first,
      savedAt: "2027-01-02T00:00:00.000Z",
      companyTotalRevenue: 90_000,
      divisions: first.divisions.map(division => division.id === "lawn" ? { ...division, fuelMaintenance: 250, revenue: 80_000 } : division),
    };
    const changedPrior = {
      ...prior,
      companyTotalRevenue: 10,
      divisions: prior.divisions.map(division => ({ ...division, fuelMaintenance: 1, revenue: 1, income: 1 })),
    };

    const again = resolveBudgetYear([changedPrior, saved], 2027);

    expect(again).toBe(saved);
    expect(again.divisions.find(division => division.id === "lawn")?.fuelMaintenance).toBe(250);
    expect(again.divisions.find(division => division.id === "lawn")?.revenue).toBe(80_000);
    expect(again.companyTotalRevenue).toBe(90_000);
    expect(again.divisions.map(division => division.name)).toEqual(["Lawn", "Snow"]);
  });

  it("splits company overhead by division income and skips a zero total", () => {
    expect(companyOverheadShare(60_000, [60_000, 40_000], 1_000)).toBe(600);
    expect(companyOverheadShare(0, [0, 50_000], 1_000)).toBe(0);
    expect(companyOverheadShare(10, [0, 0], 1_000)).toBeNull();
    const year = defaultBudgetYear(2026);
    year.companyOverhead = { fuelMaintenance: 100 };
    year.companyOverheadFrequency = { fuelMaintenance: "monthly" };
    expect(companyCategoryOverheadAnnual(year, "fuelMaintenance")).toBe(1_200);
    expect(companyOverheadShare(25, [25, 75], companyCategoryOverheadAnnual(year, "fuelMaintenance"))).toBe(300);
  });

  it("reloads company revenue, division income, and company overhead", () => {
    const [year] = migrateBudgetPayload({
      year: 2026,
      companyTotalRevenue: 150_000,
      companyOverhead: { fuelMaintenance: 40, marketingAdvertising: -5 },
      companyOverheadFrequency: { fuelMaintenance: "annual" },
      divisions: [
        { id: "lawn", name: "Lawn", revenue: 80_000, income: 70_000 },
        { id: "snow", name: "Snow", revenue: 20_000, income: 15_000 },
      ],
    });
    expect(year.companyTotalRevenue).toBe(150_000);
    expect(year.companyOverhead?.fuelMaintenance).toBe(40);
    expect(year.companyOverhead?.marketingAdvertising).toBeUndefined();
    expect(year.companyOverheadFrequency?.fuelMaintenance).toBe("annual");
    expect(year.divisions.map(division => [division.revenue, division.income])).toEqual([[80_000, 70_000], [20_000, 15_000]]);
  });

  it("carries COGS and salary lines into the next year", () => {
    const prior = defaultBudgetYear(2026);
    prior.companyCogs = 300;
    prior.companyCogsFrequency = "annual";
    prior.companySalaryPayroll = 1_000;
    prior.companySalaryPayrollFrequency = "monthly";
    prior.divisions = [{
      ...defaultDivision("Lawn"),
      id: "lawn",
      estimatedAnnualMaterialCost: 4_000,
      materialFrequency: "annual",
      salaryPayroll: 500,
      salaryPayrollFrequency: "monthly",
    }];

    const opened = resolveBudgetYear([prior], 2027);

    expect(opened.companyCogs).toBe(300);
    expect(opened.companyCogsFrequency).toBe("annual");
    expect(opened.companySalaryPayroll).toBe(1_000);
    expect(opened.divisions[0].estimatedAnnualMaterialCost).toBe(4_000);
    expect(opened.divisions[0].materialFrequency).toBe("annual");
    expect(opened.divisions[0].salaryPayroll).toBe(500);
    expect(opened.divisions[0]).not.toBe(prior.divisions[0]);
  });
});

describe("COGS and salary payroll", () => {
  it("keeps a saved annual material total annual and puts it in the job floor once", () => {
    const division = budgetWithWorkers(0);
    division.estimatedAnnualMaterialCost = 2_400;
    const without = computeDivision({ ...division, estimatedAnnualMaterialCost: 0 });
    const result = computeDivision(division);
    expect(materialCostAnnual(division)).toBe(2_400);
    expect(result.breakEvenRate).toBe(without.breakEvenRate);
    expect(result.annualOverhead).toBe(without.annualOverhead);
    expect(result.jobFloorCalculated).toBeCloseTo(without.jobFloorCalculated + 2_400 / result.manHoursYear, 5);
  });

  it("annualizes monthly COGS into the floor once", () => {
    const division = budgetWithWorkers(0);
    division.estimatedAnnualMaterialCost = 100;
    division.materialFrequency = "monthly";
    const result = computeDivision(division);
    expect(materialCostAnnual(division)).toBe(1_200);
    expect(result.jobFloorCalculated).toBeCloseTo((result.totalAnnualCosts + 1_200) / result.manHoursYear, 5);
    expect(result.breakEvenRate).toBeCloseTo(result.totalAnnualCosts / result.manHoursYear, 5);
  });

  it("adds the salary line to overhead, break-even, and the floor once", () => {
    const division = budgetWithWorkers(0);
    division.salaryPayroll = 100;
    division.salaryPayrollFrequency = "monthly";
    division.overheadLabor = [salaried({ annualAmount: 12_000, inheritBurden: true })];
    const result = computeDivision(division);
    expect(salaryPayrollAnnual(division)).toBe(1_200);
    expect(result.salaryExpenseAnnual).toBe(1_200);
    expect(result.overheadLaborAnnual).toBe(12_000);
    expect(result.annualOverhead).toBe(13_200);
    expect(result.monthlyOverhead).toBeCloseTo(13_200 / 12, 5);
    expect(result.breakEvenRate).toBeCloseTo(result.totalAnnualCosts / result.manHoursYear, 5);
    expect(result.jobFloorCalculated).toBeCloseTo(result.breakEvenRate, 5);
    expect(divisionFloorBaseline(division).monthlyOverhead).toBeCloseTo(result.monthlyOverhead + 100_000 / 12, 2);
  });

  it("adds company COGS to the company floor once and company salary to break-even once", () => {
    const division = budgetWithWorkers(0);
    division.estimatedAnnualMaterialCost = 1_000;
    division.salaryPayroll = 2_000;
    division.salaryPayrollFrequency = "annual";
    const year = {
      ...defaultBudgetYear(2026),
      annualWorkingWeeks: 50,
      divisions: [division],
      companyCogs: 500,
      companyCogsFrequency: "annual" as const,
      companySalaryPayroll: 1_000,
      companySalaryPayrollFrequency: "monthly" as const,
    };
    const alone = computeDivision(division, 50);
    expect(alone.breakEvenRate).toBeCloseTo((100_000 + 2_000) / 2_000, 5);
    expect(alone.jobFloorCalculated).toBeCloseTo((100_000 + 2_000 + 1_000) / 2_000, 5);
    const totals = computeCompanyTotal(year);
    expect(companyCogsAnnual(year)).toBe(500);
    expect(companySalaryAnnual(year)).toBe(12_000);
    expect(totals.combinedMaterialCost).toBe(1_500);
    expect(totals.salaryPayrollAnnual).toBe(2_000 + 12_000);
    expect(totals.combinedBreakEvenRate).toBeCloseTo((100_000 + 2_000 + 12_000) / 2_000, 5);
    expect(totals.companyJobFloorCalculated).toBeCloseTo((100_000 + 2_000 + 12_000 + 1_500) / 2_000, 5);
    const salaryLine = totals.overheadByCategory.find(line => line.key === "overheadLabor");
    expect(salaryLine?.label).toBe("Salary / Payroll");
    expect(salaryLine?.effective).toBe(totals.salaryPayrollAnnual);
    expect(totals.combinedAnnualOverhead).toBe(totals.salaryPayrollAnnual);
    const withoutCompanySalary = companyFloorBaseline({ ...year, companySalaryPayroll: 0 });
    expect(companyFloorBaseline(year).monthlyOverhead - withoutCompanySalary.monthlyOverhead).toBeCloseTo(1_000, 2);
    const withCogs = companyFloorBaseline(year);
    const withoutCogs = companyFloorBaseline({ ...year, companyCogs: 0, divisions: [{ ...division, estimatedAnnualMaterialCost: 0 }] });
    expect(withCogs.monthlyOverhead).toBeCloseTo(withoutCogs.monthlyOverhead, 2);
  });

  it("writes Company Total income onto division revenue and back", () => {
    const division = defaultDivision("Lawn");
    division.revenue = 10;
    division.income = 20;
    const fromCompany = divisionWithSharedRevenue(division, 45000);
    expect(fromCompany.income).toBe(45_000);
    expect(fromCompany.revenue).toBe(45_000);
    expect(fromCompany.name).toBe("Lawn");
    const fromDivision = divisionWithSharedRevenue(fromCompany, -5);
    expect(fromDivision.income).toBe(0);
    expect(fromDivision.revenue).toBe(0);
  });

  it("reloads COGS frequency and salary lines", () => {
    const [year] = migrateBudgetPayload({
      year: 2026,
      companyCogs: 40,
      companyCogsFrequency: "annual",
      companySalaryPayroll: 25,
      companySalaryPayrollFrequency: "monthly",
      divisions: [{
        name: "Main",
        estimatedAnnualMaterialCost: 800,
        salaryPayroll: 90,
        salaryPayrollFrequency: "annual",
      }],
    });
    expect(year.companyCogs).toBe(40);
    expect(year.companyCogsFrequency).toBe("annual");
    expect(year.companySalaryPayroll).toBe(25);
    expect(materialCostAnnual(year.divisions[0])).toBe(800);
    expect(salaryPayrollAnnual(year.divisions[0])).toBe(90);
    expect(computeDivision(year.divisions[0]).jobFloorCalculated).toBeGreaterThan(0);
  });
});