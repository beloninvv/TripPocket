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

// A notebook can embed the entire report even when its source JSON is ignored.
// Check the v4 output containers here. Source cells still need manual review.
function isCleanNotebook(value) {
  return value?.nbformat === 4 && Array.isArray(value.cells) && !value.metadata?.widgets &&
    value.cells.every(cell => cell && !Object.keys(cell.attachments ?? {}).length &&
      (cell.cell_type === 'code'
        ? Array.isArray(cell.outputs) && cell.outputs.length === 0
        : (cell.cell_type === 'markdown' || cell.cell_type === 'raw') && cell.outputs === undefined));
}

function countBlockedFiles(entries, seen) {
  let blocked = 0;
  for (const entry of entries.split('\0')) {
    if (!entry) continue;
    const split = entry.indexOf('\t');
    const [mode, oid, stage] = entry.slice(0, split).split(' ');
    if (split < 0 || !/^[a-f0-9]+$/.test(oid) || stage !== '0') throw new Error();
    const name = entry.slice(split + 1);
    if (/(?:^|\/)trippocket-(?:(?:backup|import).*\.json|.*\.csv|metrics.*\.html)$/is.test(name)) {
      blocked++;
      continue;
    }
    if (!mode.startsWith('100') || !/\.(?:json|txt|ipynb)$/i.test(name)) continue;
    const notebook = /\.ipynb$/i.test(name);
    // History often contains unchanged blobs. Check names every time and
    // revalidate content if a blob has been renamed to a notebook.
    const key = (notebook ? 'notebook:' : 'data:') + oid;
    if (seen.has(key)) continue;
    seen.add(key);
    const body = git('cat-file', 'blob', oid).trim();
    if (!notebook && !body.startsWith('{') && !body.startsWith('[')) continue;
    let value;
    try { value = JSON.parse(body); } catch {
      if (notebook) blocked++;
      continue;
    }
    if (isWallet(value) || (notebook && !isCleanNotebook(value))) blocked++;
  }
  return blocked;
}

function checkHistory() {
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw new Error('Full checkout required');
  }
  const commits = git('rev-list', 'HEAD').trim().split('\n');
  const seen = new Set();
  for (const commit of commits) {
    // Match ls-files --stage without checking out a commit or touching the index.
    const entries = git('ls-tree', '-r', '-z', '--format=%(objectmode) %(objectname) 0%x09%(path)', commit);
    if (countBlockedFiles(entries, seen)) {
      console.error('Wallet exports or unsafe notebooks in Git history. Stop publication and review locally.');
      process.exitCode = 1;
      return;
    }
  }
  console.log('Git history checked: ' + commits.length + ' reachable commits.');
}

function checkIndex() {
  const count = countBlockedFiles(git('ls-files', '--stage', '-z'), new Set());
  if (!count) {
    console.log('Git index checked. No recognized TripPocket exports or unsafe notebooks.');
    return;
  }
  console.error('Wallet exports or unsafe notebooks in the Git index: ' + count + '. Review git diff --cached --name-only before committing.');
  process.exitCode = 1;
}

try {
  const args = process.argv.slice(2);
  if (!args.length) checkIndex();
  else if (args.length === 1 && args[0] === '--history') checkHistory();
  else throw new Error('Unknown option');
} catch {
  // Do not surface stdout from cat-file, e.g. on maxBuffer errors.
  console.error('Unable to verify Git data. Check command options, full history, conflicts and file sizes.');
  process.exitCode = 2;
}
