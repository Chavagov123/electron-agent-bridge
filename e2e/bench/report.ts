import type { Attempt } from './types.js';

export interface Row {
  readonly task: string;
  readonly driver: string;
  readonly runs: number;
  readonly success: number;
  readonly calls: number;
  readonly bytes: number;
  readonly tokens: number;
  readonly p50: number;
  readonly p95: number;
  readonly openMs: number;
  readonly errors: readonly string[];
}

const median = (values: readonly number[]): number => quantile(values, 0.5);

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
}

/** One row per task and driver: success rate, median calls/bytes, p50/p95 task time. */
export function summarize(attempts: readonly Attempt[]): Row[] {
  const groups = new Map<string, Attempt[]>();
  for (const attempt of attempts) {
    const key = `${attempt.task}\u0000${attempt.driver}`;
    groups.set(key, [...(groups.get(key) ?? []), attempt]);
  }
  return [...groups.values()].map((group) => {
    const ok = group.filter((attempt) => attempt.ok);
    const bytes = median(group.map((attempt) => attempt.bytes));
    return {
      task: group[0]!.task,
      driver: group[0]!.driver,
      runs: group.length,
      success: ok.length / group.length,
      calls: median(group.map((attempt) => attempt.calls)),
      bytes,
      tokens: Math.round(bytes / 4),
      p50: median(group.map((attempt) => attempt.ms)),
      p95: quantile(
        group.map((attempt) => attempt.ms),
        0.95,
      ),
      openMs: median(group.map((attempt) => attempt.openMs)),
      errors: [...new Set(group.flatMap((attempt) => (attempt.error ? [attempt.error] : [])))],
    };
  });
}

/** A markdown table of the summary, plus totals per driver. */
export function markdown(rows: readonly Row[], meta: string): string {
  const lines = [
    `# Agent task benchmark (scripted)`,
    '',
    meta,
    '',
    '| Task | Driver | Success | Calls | Bytes read | ≈ Tokens | p50 ms | p95 ms | Launch ms |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| ${row.task} | ${row.driver} | ${Math.round(row.success * 100)}% | ${row.calls} | ` +
        `${row.bytes.toLocaleString('en-US')} | ${row.tokens.toLocaleString('en-US')} | ${Math.round(row.p50)} | ` +
        `${Math.round(row.p95)} | ${Math.round(row.openMs)} |`,
    ),
    '',
    '| Driver | Tasks passed | Total calls | Total ≈ tokens | Total p50 ms |',
    '|---|---|---|---|---|',
  ];
  for (const driver of [...new Set(rows.map((row) => row.driver))]) {
    const mine = rows.filter((row) => row.driver === driver);
    const passed = mine.filter((row) => row.success === 1).length;
    const sum = (pick: (row: Row) => number): number => mine.reduce((total, row) => total + pick(row), 0);
    lines.push(
      `| ${driver} | ${passed}/${mine.length} | ${sum((row) => row.calls)} | ` +
        `${sum((row) => row.tokens).toLocaleString('en-US')} | ${Math.round(sum((row) => row.p50))} |`,
    );
  }
  const failures = rows.filter((row) => row.errors.length > 0);
  if (failures.length > 0) {
    lines.push('', '## Errors', '');
    for (const row of failures) lines.push(`- ${row.task} / ${row.driver}: ${row.errors.join('; ')}`);
  }
  return `${lines.join('\n')}\n`;
}
