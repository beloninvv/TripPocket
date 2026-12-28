// Check what Git would commit, even if a staged file was later edited or
// deleted on disk. Neither file names nor wallet contents belong in logs.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
});

function isWallet(value) {
  if (!value || typeof value !== 'object') return false;
  const financialRows = rows => Array.isArray(rows) && rows.some(row =>
    row && typeof row === 'object' && 'amount' in row && 'spent_at' in row &&
    ('category_id' in row || 'fund_id' in row || 'trip_id' in row));
  if (financialRows(value)) return true;
  const sections = [value.transactions, value.expenses, value.fundEntries];
  if (sections.some(financialRows)) return true;
  return sections.some(Array.isArray) &&
    [value.categories, value.spheres, value.trips, value.funds, value.settings].some(Array.isArray);
}

function countExports() {
  let blocked = 0;
  const entries = git('ls-files', '--stage', '-z').split('\0');
  for (const entry of entries) {
    if (!entry) continue;
    const split = entry.indexOf('\t');
    const [mode, oid, stage] = entry.slice(0, split).split(' ');
    if (split < 0 || !/^[a-f0-9]+$/.test(oid) || stage !== '0') throw new Error();
    const name = entry.slice(split + 1);
    if (/(?:^|\/)trippocket-(?:(?:backup|import).*\.json|.*\.csv|metrics.*\.html)$/is.test(name)) {
      blocked++;
      continue;
    }
    if (!mode.startsWith('100') || !/\.(?:json|txt)$/i.test(name)) continue;
    const body = git('cat-file', 'blob', oid).trim();
    if (!body.startsWith('{') && !body.startsWith('[')) continue;
    let value;
    try { value = JSON.parse(body); } catch { continue; }
    if (isWallet(value)) blocked++;
  }
  return blocked;
}

try {
  const count = countExports();
  if (count) {
    console.error('Wallet exports in the Git index: ' + count + '. Review git diff --cached --name-only before committing.');
    process.exitCode = 1;
  } else console.log('Git index checked. No recognized TripPocket exports.');
} catch {
  // Do not surface stdout from cat-file, e.g. on maxBuffer errors.
  console.error('Unable to verify the Git index. Check the repository, conflicts and file sizes.');
  process.exitCode = 2;
}
