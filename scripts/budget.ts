/* Performance budget for the headless bench.

   A bench run fails when a measured number is above its limit. A limit is a
   lower baseline plus a fraction of headroom, not a hard number from one run:
   frame times on a shared machine move by 10-15% between runs, while canvas
   call counts repeat exactly. Canvas 2D has no draw-call counter, so the bench
   counts canvas calls per frame; that count stands in for draw calls. Call
   counts cover the heavy gameplay frame (90 enemies, a walked-over street),
   the title screen and the dense night.

   A baseline is the number the tolerance is added to; it is not a median.
   Record the isolated runs, median and max in the note below. Keep a raised
   baseline only when the observed range, including older runs in the same
   distribution, is above the old limit; do not raise it just because the
   median moved. The baselines below are for this shared VM; a different host
   needs new ones. */

export type BudgetUnit = 'ms' | 'calls';

export interface BudgetRow {
  /** Key of the value in the bench result. */
  key: string;
  label: string;
  unit: BudgetUnit;
  /** Number the tolerance is added to; the measured runs are in the note. */
  baseline: number;
  /** Allowed fraction over the baseline. */
  tolerance: number;
  /** Decimal places of the limit. */
  digits: number;
}

/* The final measured-run note and its single desktop derivation are at the top
   of scripts/frame.ts. This file keeps only the values the gate uses; the
   baseline is the number the tolerance is added to, not a median. */
export const BUDGET: readonly BudgetRow[] = [
  // walk-in rooms add path cells and props: the step and the first street bake
  // carry that deliberate cost, still far inside a 60 Hz frame. 2026-12-16:
  // raised from 0.24 to 0.30. The same bench measured 0.29-0.33 ms on the
  // unchanged code on the audit machine; the new town (driveways, cars, stocked
  // stores), the second player's flow field and searching measure 0.35-0.36 ms.
  // Steer calls per step did not change; each steer sees denser geometry.
  { key: 'simMsPerStep', label: 'simulation step', unit: 'ms', baseline: 0.30, tolerance: 0.25, digits: 2 },
  { key: 'desktopFreshMsPerFrame', label: 'desktop frame, fresh street', unit: 'ms', baseline: 18.7, tolerance: 0.25, digits: 1 },
  { key: 'desktopMsPerFrame', label: 'desktop frame, after fight', unit: 'ms', baseline: 21.8, tolerance: 0.25, digits: 1 },
  { key: 'phoneFreshMsPerFrame', label: 'phone frame, fresh street', unit: 'ms', baseline: 16.7, tolerance: 0.3, digits: 1 },
  { key: 'phoneMsPerFrame', label: 'phone frame, after fight', unit: 'ms', baseline: 13.4, tolerance: 0.25, digits: 1 },
  { key: 'denseNightHighMsPerFrame', label: 'dense night, high', unit: 'ms', baseline: 43.1, tolerance: 0.25, digits: 1 },
  { key: 'denseNightMedMsPerFrame', label: 'dense night, medium', unit: 'ms', baseline: 38.7, tolerance: 0.25, digits: 1 },
  { key: 'denseNightLowMsPerFrame', label: 'dense night, low', unit: 'ms', baseline: 29.4, tolerance: 0.25, digits: 1 },
  { key: 'denseNightAutoMsPerFrame', label: 'dense night, auto fallback', unit: 'ms', baseline: 15.9, tolerance: 0.25, digits: 1 },
  { key: 'menuMsPerFrame', label: 'title screen frame', unit: 'ms', baseline: 19.6, tolerance: 0.25, digits: 1 },
  { key: 'opTotalPerFrame', label: 'canvas calls, with actors', unit: 'calls', baseline: 655, tolerance: 0.01, digits: 0 },
  { key: 'opTotalWorldOnly', label: 'canvas calls, world only', unit: 'calls', baseline: 397, tolerance: 0.01, digits: 0 },
  { key: 'opTotalMenu', label: 'canvas calls, title screen', unit: 'calls', baseline: 377, tolerance: 0.01, digits: 0 },
  { key: 'opTotalDenseNight', label: 'canvas calls, dense night', unit: 'calls', baseline: 3603, tolerance: 0.01, digits: 0 }
];

export interface BudgetResult {
  key: string;
  label: string;
  unit: BudgetUnit;
  baseline: number;
  tolerance: number;
  /** Measured value, or null when the bench did not report it. */
  value: number | null;
  limit: number;
  ok: boolean;
}

export interface BudgetReport {
  ok: boolean;
  rows: BudgetResult[];
  failed: string[];
  /** Bench metrics that look like frame times or call totals but have no row. */
  unbudgeted: string[];
}

const BUDGETED_METRIC = /(MsPerFrame$)|(^opTotal)/;

/** Baseline plus tolerance, rounded up so the printed limit is also the limit. */
export function budgetLimit(row: BudgetRow): number {
  const f = 10 ** row.digits;
  return Math.ceil(row.baseline * (1 + row.tolerance) * f) / f;
}

/** Check a bench result against the budget. A missing value fails the run. */
export function checkBudget(out: Record<string, unknown>): BudgetReport {
  const covered = new Set(BUDGET.map((row) => row.key));
  const unbudgeted = Object.keys(out).filter((k) => BUDGETED_METRIC.test(k) && !covered.has(k));
  const rows: BudgetResult[] = BUDGET.map((row) => {
    const raw = out[row.key];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const limit = budgetLimit(row);
    return {
      key: row.key,
      label: row.label,
      unit: row.unit,
      baseline: row.baseline,
      tolerance: row.tolerance,
      value,
      limit,
      ok: value !== null && value <= limit
    };
  });
  const failed = rows.filter((r) => !r.ok).map((r) => r.key);
  return { ok: failed.length === 0 && unbudgeted.length === 0, rows, failed, unbudgeted };
}

/** One line per budget row, for the bench runner's table. */
export function budgetLine(r: BudgetResult): string {
  const fmt = (n: number): string => (r.unit === 'calls' ? `${Math.round(n)} calls` : `${n.toFixed(2)}ms`);
  const value = r.value === null ? 'missing' : fmt(r.value);
  return `${r.ok ? 'ok  ' : 'FAIL'} ${r.label.padEnd(32)} ${value.padStart(13)} <= ${fmt(r.limit)}`;
}
