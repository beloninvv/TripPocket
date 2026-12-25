import type { TransactionWithCategory } from '../repositories/transactionsRepo';

/** Keep user-entered labels as spreadsheet text. The JSON backup always
 * preserves original strings, and numeric fields remain numeric here. */
function csvCell(value: string | number | null): string {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  const s = /^(?:[\t\r\n]|\s*[=+@\-＝＋＠－])/.test(value) ? "'" + value : value;
  return /[",\r\n;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function transactionsToCsv(
  rows: TransactionWithCategory[],
  labelCategory: (row: TransactionWithCategory) => string
): string {
  const header = [
    'date', 'type', 'sphere', 'trip', 'category', 'amount', 'currency',
    'amount_home', 'note', 'one_time', 'fund', 'fund_operation', 'personal_amount', 'personal_amount_home', 'payment_method',
  ].join(',');

  const lines = rows.map((r) => {
    const category = labelCategory(r);
    return [
      csvCell(new Date(r.spent_at).toISOString()),
      csvCell(r.fund_operation && r.fund_operation !== 'purchase' ? 'transfer' : r.type),
      csvCell(r.sphere_name),
      csvCell(r.trip_name ?? null),
      csvCell(category),
      csvCell(r.amount),
      csvCell(r.currency),
      csvCell(r.amount_home),
      csvCell(r.note),
      csvCell(r.one_time),
      csvCell(r.fund_id ? category : null),
      csvCell(r.fund_operation ?? null),
      csvCell(r.fund_operation ? r.fund_share ?? null : r.amount),
      csvCell(!r.fund_operation ? r.amount_home : r.fund_share != null && r.rate_home != null
        ? r.fund_share * r.rate_home : null),
      csvCell(r.fund_operation ? null : r.payment_method ?? null),
    ].join(',');
  });

  return [header, ...lines].join('\n');
}
