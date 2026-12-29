/** Offline-only migration rehearsal. Errors and stdout intentionally omit wallet contents. */
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { text } from 'node:stream/consumers';
import { rehearseBackup } from './backup-rehearsal';

async function main(args: string[]) {
  // The Excel converter validates its result before creating a file. Keep this
  // path read-only and silent, including the wallet statistics.
  if (args.length === 1 && args[0] === '--stdin') {
    await rehearseBackup(await text(process.stdin));
    return;
  }
  const [file, ...flags] = args;
  const usage = 'npm run backup:check -- file.json [--decisions private.json] [--output new-file.json]';
  if (!file || file.startsWith('--') || flags.length % 2 !== 0) throw new Error(usage);
  const options = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    if (!['--decisions', '--output'].includes(flags[i]) || options.has(flags[i])) throw new Error(usage);
    options.set(flags[i], flags[i + 1]);
  }

  const decisions = options.get('--decisions');
  const raw = await readFile(file, 'utf8');
  const result = await rehearseBackup(raw, decisions ? JSON.parse(await readFile(decisions, 'utf8')) : undefined);
  console.log(JSON.stringify(result.stats));
  const output = options.get('--output');
  if (output) {
    if (result.stats.unknownShares > 0 || !decisions || !output.endsWith('.json')) throw new Error();
    const directory = await realpath(dirname(resolve(output)));
    const fromRepo = relative(await realpath('.'), directory);
    if (!fromRepo.startsWith('..' + sep) && fromRepo !== '..' && fromRepo !== '.local' &&
        !fromRepo.startsWith('.local' + sep)) throw new Error();
    await writeFile(output, JSON.stringify(result.data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Created a new private copy with the reviewed decisions.');
  }
  console.log('Two in-memory SQLite restores passed. Input left untouched.');
}

main(process.argv.slice(2)).catch(error => {
  // Never interpolate SQLite errors, names, notes, identifiers or filesystem paths.
  console.error(error instanceof Error && error.message.startsWith('npm run backup:check --')
    ? error.message : 'Check failed. Verify the input, exact decisions and optional new output path.');
  process.exitCode = 1;
});
