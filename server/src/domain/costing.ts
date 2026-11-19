import { round2 } from '../lib/util.js';

export interface CostingPostInput {
  name: string;
  day_guards: number; // positions on day shift
  night_guards: number; // positions on night shift
  hours_per_shift: number; // e.g. 12
  days_per_month: number; // e.g. 30 for 24/7
  daily_wage: number; // wage for standard hours
}

export interface CostingParams {
  standard_hours: number; // 8
  ot_multiplier: number; // 1.5
  relief_ratio: number; // 0.2
  sso_rate: number; // 0.05
  sso_wage_cap: number; // 17500
  welfare_per_guard: number;
  uniform_per_guard: number;
  equipment_per_post: number;
  patrol_per_site: number;
  guard_scan_per_site: number;
  include_patrol: boolean;
  include_guard_scan: boolean;
  admin_rate: number;
  risk_reserve_rate: number;
  target_margin: number; // 0..0.95
  vat_rate: number;
  working_days_per_guard: number; // for SSO wage base estimate
}

export interface CostingLine {
  name: string;
  positions: number;
  headcount: number;
  mandays: number;
  regular_cost: number;
  ot_cost: number;
  relief_cost: number;
  sso_cost: number;
  welfare_cost: number;
  uniform_cost: number;
  equipment_cost: number;
  direct_cost: number;
}

export interface CostingResult {
  lines: CostingLine[];
  totals: {
    positions: number;
    headcount: number;
    labour_cost: number;
    ot_cost: number;
    relief_cost: number;
    sso_cost: number;
    welfare_cost: number;
    uniform_cost: number;
    equipment_cost: number;
    patrol_cost: number;
    guard_scan_cost: number;
    direct_cost: number;
    admin_cost: number;
    risk_reserve: number;
    total_cost: number;
    price_before_vat: number;
    vat_amount: number;
    net_price: number;
    profit: number;
    margin: number;
    cost_per_guard: number;
    cost_per_post: number;
    price_per_post: number;
    break_even_price: number;
    break_even_margin_buffer: number;
  };
}

/** ราคาขายก่อน VAT = ต้นทุนรวม ÷ (1 - Target Margin) */
export function priceFromCost(totalCost: number, targetMargin: number): number {
  if (targetMargin < 0 || targetMargin >= 1) throw new Error('target margin must be within [0, 1)');
  return round2(totalCost / (1 - targetMargin));
}

export function calculateCosting(posts: CostingPostInput[], p: CostingParams): CostingResult {
  const lines: CostingLine[] = posts.map((post) => {
    const positions = post.day_guards + post.night_guards;
    const mandays = positions * post.days_per_month;
    const otHours = Math.max(0, post.hours_per_shift - p.standard_hours);
    const hourly = post.daily_wage / p.standard_hours;
    const regular = mandays * post.daily_wage;
    const ot = mandays * otHours * hourly * p.ot_multiplier;
    const relief = (regular + ot) * p.relief_ratio;
    const headcount = Math.ceil(positions * (1 + p.relief_ratio));
    const ssoBase = Math.min(post.daily_wage * p.working_days_per_guard, p.sso_wage_cap);
    const sso = headcount * ssoBase * p.sso_rate;
    const welfare = headcount * p.welfare_per_guard;
    const uniform = headcount * p.uniform_per_guard;
    const equipment = positions > 0 ? p.equipment_per_post : 0;
    const direct = regular + ot + relief + sso + welfare + uniform + equipment;
    return {
      name: post.name,
      positions,
      headcount,
      mandays,
      regular_cost: round2(regular),
      ot_cost: round2(ot),
      relief_cost: round2(relief),
      sso_cost: round2(sso),
      welfare_cost: round2(welfare),
      uniform_cost: round2(uniform),
      equipment_cost: round2(equipment),
      direct_cost: round2(direct),
    };
  });
  const sum = (k: keyof CostingLine) => round2(lines.reduce((a, l) => a + (l[k] as number), 0));
  const patrol = p.include_patrol ? p.patrol_per_site : 0;
  const scan = p.include_guard_scan ? p.guard_scan_per_site : 0;
  const direct = round2(sum('direct_cost') + patrol + scan);
  const admin = round2(direct * p.admin_rate);
  const risk = round2(direct * p.risk_reserve_rate);
  const total = round2(direct + admin + risk);
  const price = priceFromCost(total, p.target_margin);
  const vat = round2(price * p.vat_rate);
  const positions = lines.reduce((a, l) => a + l.positions, 0);
  const headcount = lines.reduce((a, l) => a + l.headcount, 0);
  const profit = round2(price - total);
  return {
    lines,
    totals: {
      positions,
      headcount,
      labour_cost: sum('regular_cost'),
      ot_cost: sum('ot_cost'),
      relief_cost: sum('relief_cost'),
      sso_cost: sum('sso_cost'),
      welfare_cost: sum('welfare_cost'),
      uniform_cost: sum('uniform_cost'),
      equipment_cost: sum('equipment_cost'),
      patrol_cost: round2(patrol),
      guard_scan_cost: round2(scan),
      direct_cost: direct,
      admin_cost: admin,
      risk_reserve: risk,
      total_cost: total,
      price_before_vat: price,
      vat_amount: vat,
      net_price: round2(price + vat),
      profit,
      margin: price > 0 ? round2((profit / price) * 10000) / 10000 : 0,
      cost_per_guard: headcount ? round2(total / headcount) : 0,
      cost_per_post: positions ? round2(total / positions) : 0,
      price_per_post: positions ? round2(price / positions) : 0,
      // Break-even: minimum monthly price before VAT covering total cost (0% margin)
      break_even_price: total,
      break_even_margin_buffer: price > 0 ? round2(((price - total) / price) * 10000) / 10000 : 0,
    },
  };
}
