import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'tp-ci-runner-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'repo');
  mkdirSync(join(cwd, 'scripts'), { recursive: true });
  copyFileSync(new URL('../../scripts/ci.sh', import.meta.url), join(cwd, 'scripts/ci.sh'));
  const env = {
    HOME: home, PATH: `${home}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '',
  };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const put = (name, body) => writeFileSync(join(cwd, name), body);
  git('init', '-q', '--template=');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('remote', 'add', 'origin', join(home, 'unused'));
  git('commit', '-qm', 'Base', '--allow-empty');
  env.BASE_SHA = git('rev-parse', 'HEAD');
  put('.gitignore', '.env\n');
  put('edited', 'head');
  put('removed', 'head');
  git('add', '.');
  git('commit', '-qm', 'Head');

  // Record the snapshot before the runner cleans it up. Never reach a daemon.
  writeFileSync(join(home, 'docker'), `#!/bin/sh
set -eu
out=$(dirname "$0")
printf '%s\\n' "$*" >> "$out/calls"
case "$*" in
  "context inspect"|"context inspect "*) ;;
  *) echo "Unexpected docker call: $*" >&2; exit 99 ;;
esac
{
  git rev-parse HEAD HEAD^
  git write-tree
  git diff --name-only
  git ls-files --others
  git remote
  git config --local --get user.email || test "$?" = 1
} > "$out/snapshot"
echo tcp://remote.invalid:2375
`, { mode: 0o755 });

  function check(reason, ...args) {
    writeFileSync(join(home, 'calls'), '');
    const result = spawnSync('bash', ['scripts/ci.sh', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stdout + result.stderr, /private-marker/);
    return readFileSync(join(home, 'calls'), 'utf8');
  }
  return { git, put, check, env, home };
}

test('CI snapshots HEAD or the exact index without local files, remotes or Git identity', t => {
  const { git, put, check, home } = fixture(t);
  put('edited', 'staged');
  put('added', 'staged');
  git('add', 'edited', 'added');
  git('rm', '-q', 'removed');
  put('edited', 'unstaged');
  put('removed', 'untracked');
  put('.env', 'private-marker');
  const staged = git('write-tree');
  const history = git('rev-parse', 'HEAD', 'HEAD^');
  for (const [tree, ...args] of [[git('rev-parse', 'HEAD^{tree}')], [staged, '--staged']]) {
    const calls = check(/local Docker Unix socket/i, ...args);
    assert.match(calls, /^context inspect[^\n]*\n$/);
    assert.equal(readFileSync(join(home, 'snapshot'), 'utf8'), `${history}\n${tree}\n`);
    assert.equal(git('write-tree'), staged);
  }
});

test('CI rejects an abbreviated base and shallow history before Docker', t => {
  const { git, put, check, env } = fixture(t);
  const base = env.BASE_SHA;
  env.BASE_SHA = base.slice(0, 12);
  assert.equal(check(/BASE_SHA/), '');
  env.BASE_SHA = base;
  put('.git/shallow', git('rev-parse', 'HEAD') + '\n');
  assert.equal(check(/full Git history/i), '');
});

test('CI rejects a staged .env even if replaced on disk before the run', t => {
  const { git, put, check } = fixture(t);
  put('.env', 'private-marker');
  git('add', '-f', '.env');
  put('.env', '');
  assert.equal(check(/private configuration/i, '--staged'), '');
});

test('deploy preflight protects an unlabelled volume with the same Compose name', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'tp-stack-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(new URL('../../deploy/tests/scripts/cleanup-stack.sh', import.meta.url), join(cwd, 'cleanup-stack.sh'));
  const root = join(cwd, 'stack');
  const writes = join(cwd, 'writes');
  for (const volume of ['other_postgres_tls', 'fixture_postgres_tls']) {
    mkdirSync(root);
    writeFileSync(writes, '');
    const result = spawnSync('/bin/sh', ['-eu', '-c', `
      die() { echo "$*" >&2; exit 1; }
      dc() { docker compose "$@"; }
      docker() {
        case "$*" in
          "container ls"*|"network ls"*|"image ls"*) ;;
          "volume ls"*label=*) echo "$OWNED" ;;
          "volume ls"*)
            for arg do
              case "$arg" in
                *name=*) echo "$VOLUME" | grep -Eq "\${arg#*name=}" || return 0 ;;
              esac
            done
            echo "$VOLUME" ;;
          "compose up "*)
            echo "$*" >> "$HOME/writes"
            VOLUME=fixture_postgres_tls
            OWNED=$VOLUME ;;
          "compose "*) echo "$*" >> "$HOME/writes" ;;
          *) echo "Unexpected: $*" >> "$HOME/writes"; return 99 ;;
        esac
      }
      OWNED=
      . ./cleanup-stack.sh
      dc up -d --build
    `], {
      cwd, encoding: 'utf8',
      env: { HOME: cwd, PATH: '/usr/bin:/bin', TEST_ROOT: root, PROJECT: 'fixture', VOLUME: volume },
    });
    const operations = readFileSync(writes, 'utf8');
    assert.equal(existsSync(root), false, result.stderr);
    if (volume === 'fixture_postgres_tls') {
      assert.equal(operations, '');
      assert.equal(result.status, 1, result.stderr);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.match(operations, /^compose up .*\ncompose .*down -v\b.*\n$/);
    }
  }
});
