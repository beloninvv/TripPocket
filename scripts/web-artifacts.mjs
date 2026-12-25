import { readdir, lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';

// Public documents are individually reviewed. A renamed JSON wallet, CSV,
// private HTML report or copied folder must never silently become public.
const documents = new Set([
  '_headers', '_redirects', 'manifest.json', 'index.html', 'login/index.html', 'login/login.js',
  'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'pwa-icon.png',
]);
const generated = new Set(['metadata.json', 'favicon.ico', '_expo/.routes.json']);

export function approvedWebFile(name, built) {
  if (documents.has(name)) return true;
  if (!built || name.split('/').some(part => part === '..' || part === '' || part === '.')) return false;
  return generated.has(name) ||
    /^_expo\/static\/js\/web\/[^/.][^/]*\.js$/.test(name) ||
    /^assets\/(?:[^/.][^/]*\/)*[^/.][^/]*\.(?:png|ttf|wasm)$/.test(name);
}

export async function collectWebFiles(root, built = false) {
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected an ordinary web directory');
  const files = [];
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = posix.join(prefix, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) await visit(join(directory, entry.name), name);
      else if (entry.isFile() && approvedWebFile(name, built)) files.push(name);
      else throw new Error('Unreviewed file in public web resources. Check the release inputs.');
    }
  }
  await visit(root);
  for (const name of documents) {
    if (!files.includes(name)) throw new Error('Missing public web resource: ' + name);
  }
  return files.sort();
}
