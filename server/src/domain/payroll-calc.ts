import { round2 } from '../lib/util.js';

export interface PayrollRates {
  standard_hours_per_day: number;
  ot_multiplier: number;
  sso_rate: number;
  sso_wage_floor: number;
  sso_wage_cap: number;
  pit_personal_allowance: number;
  pit_expense_rate: number;
  pit_expense_cap: number;
  /** 1 = include OT pay in the SSO contribution base (configurable interpretation, see LEGAL_COMPLIANCE_CHECKLIST) */
  sso_include_ot: number;
  /** statutory minimum daily wage effective at period end */
  min_daily_wage: number;
}

export interface EmployeePayInput {
  employmentType: 'daily' | 'monthly';
  dailyWage: number;
  monthlySalary: number;
  positionAllowance: number; // monthly amount
  travelAllowance: number; // monthly amount
  diligenceAllowance: number; // monthly amount, paid only with perfect attendance
  ssoEnrolled: boolean;
  /** one entry per attendance record */
  attendance: { workedMinutes: number; lateMinutes: number }[];
  absenceDays: number; // absent / no-show scheduled shifts
  approvedOt: { hours: number; multiplier: number }[];
  advances: number; // sum of advances attached to this run
  adjustmentsIncome: number;
  adjustmentsDeduction: number;
  /** fraction of a month covered by the run (1 = full month) */
  periodFraction: number;
  /** adjustment-only runs skip wage computation */
  adjustmentOnly?: boolean;
}

export interface PayResult {
  days_worked: number;
  hours_worked: number;
  regular_pay: number;
  ot_hours: number;
  ot_pay: number;
  position_allowance: number;
  travel_allowance: number;
  diligence_allowance: number;
  other_income: number;
  gross_income: number;
  advance_deduction: number;
  absence_days: number;
  absence_deduction: number;
  late_minutes: number;
  late_deduction: number;
  sso_employee: number;
  sso_employer: number;
  withholding_tax: number;
  other_deduction: number;
  total_deduction: number;
  net_pay: number;
  calc_detail: Record<string, unknown>;
}

/** Thai personal income tax progressive brackets (annual). */
export const PIT_BRACKETS: [number, number][] = [
  [150_000, 0],
  [300_000, 0.05],
  [500_000, 0.1],
  [750_000, 0.15],
  [1_000_000, 0.2],
  [2_000_000, 0.25],
  [5_000_000, 0.3],
  [Infinity, 0.35],
];

export function annualTax(taxable: number): number {
  let tax = 0;
  let prev = 0;
  for (const [limit, rate] of PIT_BRACKETS) {
    if (taxable <= prev) break;
    const slice = Math.min(taxable, limit) - prev;
    tax += slice * rate;
    prev = limit;
  }
  return round2(tax);
}

/** SSO: contribution base clamped to [floor, cap] (pro-rated), rounded half-up to whole baht. */
export function ssoContribution(wageBase: number, rates: PayrollRates, fraction: number): number {
  if (wageBase <= 0) return 0;
  const floor = rates.sso_wage_floor * fraction;
  const cap = rates.sso_wage_cap * fraction;
  const base = Math.min(Math.max(wageBase, floor), cap);
  return Math.round(base * rates.sso_rate);
}

/** Estimated monthly withholding by annualising this run's taxable income. */
export function withholdingTax(taxableIncome: number, ssoEmployee: number, rates: PayrollRates, fraction: number): number {
  if (taxableIncome <= 0 || fraction <= 0) return 0;
  const annualIncome = (taxableIncome / fraction) * 12;
  const expense = Math.min(annualIncome * rates.pit_expense_rate, rates.pit_expense_cap);
  const ssoAnnual = (ssoEmployee / fraction) * 12;
  const taxable = Math.max(0, annualIncome - expense - rates.pit_personal_allowance - ssoAnnual);
  const tax = annualTax(taxable);
  return round2((tax / 12) * fraction);
}

export function calculatePay(input: EmployeePayInput, rates: PayrollRates): PayResult {
  const std = rates.standard_hours_per_day;
  const f = input.periodFraction;
  const hourly =
    input.employmentType === 'daily' ? input.dailyWage / std : input.monthlySalary / 30 / std;
  const warnings: string[] = [];

  let daysWorked = 0;
  let regularHours = 0;
  let autoOtHours = 0;
  let lateMinutes = 0;
  if (!input.adjustmentOnly) {
    for (const a of input.attendance) {
      const h = Math.max(0, a.workedMinutes) / 60;
      if (h > 0) daysWorked++;
      regularHours += Math.min(h, std);
      autoOtHours += Math.max(0, h - std);
      lateMinutes += Math.max(0, a.lateMinutes);
    }
  }

  let regularPay = 0;
  let absenceDeduction = 0;
  let lateDeduction = 0;
  if (!input.adjustmentOnly) {
    if (input.employmentType === 'daily') {
      // Daily staff are paid for hours actually worked (late time already excluded from worked minutes)
      regularPay = regularHours * hourly;
    } else {
      regularPay = input.monthlySalary * f;
      absenceDeduction = input.absenceDays * (input.monthlySalary / 30);
      lateDeduction = lateMinutes * (hourly / 60);
    }
  }

  const otFromRequests = input.adjustmentOnly ? [] : input.approvedOt;
  const otHours = autoOtHours + otFromRequests.reduce((s, o) => s + o.hours, 0);
  const otPay =
    autoOtHours * hourly * rates.ot_multiplier + otFromRequests.reduce((s, o) => s + o.hours * hourly * o.multiplier, 0);

  const prorate = (amt: number) => (input.adjustmentOnly ? 0 : amt * f);
  const position = prorate(input.positionAllowance);
  const travel = daysWorked > 0 || input.employmentType === 'monthly' ? prorate(input.travelAllowance) : 0;
  const perfect = input.absenceDays === 0 && lateMinutes === 0 && (daysWorked > 0 || input.employmentType === 'monthly');
  const diligence = perfect ? prorate(input.diligenceAllowance) : 0;
  if (!perfect && input.diligenceAllowance > 0 && !input.adjustmentOnly) warnings.push('ไม่ได้รับเบี้ยขยัน (ขาด/สาย)');

  const r = {
    regular: round2(regularPay),
    ot: round2(otPay),
    position: round2(position),
    travel: round2(travel),
    diligence: round2(diligence),
    other: round2(input.adjustmentsIncome),
  };
  const gross = round2(r.regular + r.ot + r.position + r.travel + r.diligence + r.other);

  // SSO base: wages for normal working time (+ fixed position allowance); excludes OT and reimbursements
  const ssoBase = Math.max(0, r.regular + r.position + (rates.sso_include_ot ? r.ot : 0) - absenceDeduction - lateDeduction);
  const ssoEmp = input.ssoEnrolled && !input.adjustmentOnly ? ssoContribution(ssoBase, rates, f) : 0;
  const tax = input.adjustmentOnly ? 0 : withholdingTax(gross - absenceDeduction - lateDeduction, ssoEmp, rates, f);

  const d = {
    advance: round2(input.advances),
    absence: round2(absenceDeduction),
    late: round2(lateDeduction),
    other: round2(input.adjustmentsDeduction),
  };
  const totalDeduction = round2(d.advance + d.absence + d.late + ssoEmp + tax + d.other);
  const net = round2(gross - totalDeduction);
  if (net < 0) warnings.push('ยอดสุทธิติดลบ ต้องตรวจสอบก่อนอนุมัติ');
  // Statutory minimum wage: compare the contractual daily rate (monthly / 30) with the minimum daily wage
  const dailyRate = input.employmentType === 'daily' ? input.dailyWage : input.monthlySalary / 30;
  const belowMinWage = !input.adjustmentOnly && rates.min_daily_wage > 0 && dailyRate + 0.005 < rates.min_daily_wage;
  if (belowMinWage) warnings.push(`ค่าจ้างต่อวัน ${round2(dailyRate)} ต่ำกว่าค่าจ้างขั้นต่ำ ${rates.min_daily_wage}`);

  return {
    days_worked: daysWorked,
    hours_worked: round2(regularHours + autoOtHours),
    regular_pay: r.regular,
    ot_hours: round2(otHours),
    ot_pay: r.ot,
    position_allowance: r.position,
    travel_allowance: r.travel,
    diligence_allowance: r.diligence,
    other_income: r.other,
    gross_income: gross,
    advance_deduction: d.advance,
    absence_days: input.absenceDays,
    absence_deduction: d.absence,
    late_minutes: lateMinutes,
    late_deduction: d.late,
    sso_employee: ssoEmp,
    sso_employer: ssoEmp,
    withholding_tax: tax,
    other_deduction: d.other,
    total_deduction: totalDeduction,
    net_pay: net,
    calc_detail: {
      hourly_rate: round2(hourly),
      regular_hours: round2(regularHours),
      auto_ot_hours: round2(autoOtHours),
      requested_ot_hours: round2(otFromRequests.reduce((s, o) => s + o.hours, 0)),
      period_fraction: round2(f),
      sso_base: round2(ssoBase),
      sso_includes_ot: !!rates.sso_include_ot,
      daily_rate: round2(dailyRate),
      below_min_wage: belowMinWage,
      perfect_attendance: perfect,
      warnings,
    },
  };
}

/** Fraction of a month covered by [start, end] inclusive, based on the month of `start`. */
export function periodFraction(start: string, end: string): number {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const days = Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1;
  const dim = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.min(1, Math.max(0, days / dim));
}
