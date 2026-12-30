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

function runCleanup(t, script, env, commands, shell = '/bin/sh') {
  const cwd = mkdtempSync(join(tmpdir(), 'tp-cleanup-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(new URL('../../' + script, import.meta.url), join(cwd, 'cleanup.sh'));
  const root = join(cwd, 'stack');
  mkdirSync(root);
  // Keep the mock's trace separate from Docker output captured by the scripts.
  const result = spawnSync(shell, ['-eu', '-c', 'exec 3>&1\n' + commands], {
    cwd, encoding: 'utf8', timeout: 5000,
    env: { HOME: cwd, PATH: '/usr/bin:/bin', TEST_ROOT: root, ...env },
  });
  assert.ifError(result.error);
  return result;
}

test('deploy cleanup removes both local tags only with the explicit stack build label', t => {
  for (const owner of ['fixture', '', 'other']) {
    const own = owner === 'fixture';
    const result = runCleanup(t, 'deploy/tests/scripts/cleanup-stack.sh', {
      PROJECT: 'fixture', STACK_LABEL: owner, COMPOSE_LABEL: own ? '' : 'fixture',
    }, `
      die() { exit 1; }
      dc() { :; }
      docker() {
        case "$*" in
          "container ls"*|"network ls"*|"volume ls"*) ;;
          "image ls"*) if [ "$built" = yes ]; then echo 123456789abc; fi ;;
          "image inspect "*trippocket.ci.stack*) echo "$STACK_LABEL" ;;
          "image inspect "*com.docker.compose.project*) echo "$COMPOSE_LABEL" ;;
          "image rm "*) echo "$*" >&3 ;;
          *) echo "Unexpected: $*" >&3; return 99 ;;
        esac
      }
      built=no
      . ./cleanup.sh
      built=yes
    `);
    assert.equal(result.status, own ? 0 : 1, result.stderr);
    const removed = result.stdout.split('\n').filter(Boolean).sort();
    assert.deepEqual(removed, own ? ['image rm fixture-backup:local', 'image rm fixture-server:local'] : []);
  }
});

test('CI starts the worker without automatic removal', t => {
  const result = runCleanup(t, 'scripts/ci.sh', { ID: 'd'.repeat(64) }, `
    source ./cleanup.sh
    tmp=$TEST_ROOT
    mkdir -p scripts/ci
    : > scripts/ci/image.sh
    : > scripts/ci/Dockerfile
    echo 1.2.3 > .nvmrc
    openssl() { echo "\${ID:0:32}"; }
    check_worker_network() { :; }
    docker() {
      case "$*" in
        "build "*) echo "sha256:$ID" ;;
        "network create "*) echo "$ID" ;;
        "run "*) echo "$*" >&3; echo "$ID" ;;
        "cp "*|"exec "*) ;;
        *) echo "Unexpected: $*" >&3; return 99 ;;
      esac
    }
    start_worker
  `, '/bin/bash');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^run .*--label trippocket\.ci=worker /);
  assert.doesNotMatch(result.stdout, / --rm(?:[\s=]|$)/);
});

test('CI exit trap removes the confirmed worker before cleaning up its image', t => {
  const worker = 'c'.repeat(64);
  function run(state, fault = '', status = 0) {
    return runCleanup(t, 'scripts/ci.sh', {
      TRIPPOCKET_CI_WORKER: fault === 'interrupted' ? undefined : worker,
      LISTED: fault === 'id' ? worker.slice(0, -1) + 'd' : worker,
      STATE: state, FAULT: fault, STATUS: String(status),
      OWNER: fault === 'owner' ? 'other' : 'run',
    }, `
      source ./cleanup.sh
      tmp=$TEST_ROOT
      worker_label=trippocket.ci.run=run
      rm() { rmdir "$TEST_ROOT"; }
      sleep() { :; }
      ci_remove_image() { echo "image \${3:-}" >&3; [[ -e removed ]]; }
      docker() {
        case "$*" in
          # A stopped container keeps its image in use however long CI polls.
          "ps "*" label=$worker_label")
            if [[ $FAULT == interrupted && ! -e polled ]]; then : > polled; return 0; fi
            if [[ ! -e removed ]]; then echo "$LISTED"; fi ;;
          "inspect --type container "*" $LISTED") echo "$LISTED worker $OWNER $STATE" ;;
          "stop --time 10 $LISTED")
            echo stop >&3
            [[ $FAULT != stop ]] || return 1
            STATE=exited ;;
          "rm $LISTED")
            echo rm >&3
            [[ $STATE != running && $FAULT != rm ]] || return 1
            if [[ $FAULT != stillListed ]]; then : > removed; fi ;;
          *) echo "Unexpected: $*" >&3; return 99 ;;
        esac
      }
      trap cleanup EXIT
      exit "$STATUS"
    `, '/bin/bash');
  }
  for (const state of ['running', 'created', 'exited']) {
    const result = run(state);
    assert.equal(result.stdout, (state === 'running' ? 'stop\n' : '') + `rm\nimage ${worker}\n`, state);
    assert.equal(result.status, 0, result.stderr);
  }
  const interrupted = run('running', 'interrupted', 143);
  assert.equal(interrupted.stdout, `stop\nrm\nimage ${worker}\n`);
  assert.equal(interrupted.status, 143, interrupted.stderr);
  for (const [fault, status, trace] of [
    ['owner', 0, ''], ['id', 0, ''], ['stop', 0, 'stop\n'],
    ['rm', 0, 'stop\nrm\n'], ['stillListed', 0, 'stop\nrm\n'], ['rm', 23, 'stop\nrm\n'],
  ]) {
    const result = run('running', fault, status);
    assert.equal(result.stdout, trace, fault);
    assert.equal(result.status, status || 1, result.stderr);
  }
});

test('worker cleanup retries only its own stopped container and rechecks the untagged image', t => {
  const worker = 'abcdef012345'.padEnd(64, '0');
  function run(confirmed, nextOwner = '0 run', mode = 'transient') {
    return runCleanup(t, 'scripts/ci/image.sh', {
      IMAGE: 'sha256:' + 'a'.repeat(64), CONFIRMED: confirmed, NEXT_OWNER: nextOwner, MODE: mode,
    }, `
      sleep() { :; }
      docker() {
        case "$*" in
          "image inspect "*RepoTags*trippocket.ci.run*" $IMAGE")
            echo inspect >&3
            if [ -e tried ]; then echo "$NEXT_OWNER"; else echo "0 run"; fi ;;
          "image rm --no-prune $IMAGE")
            echo rm >&3
            if [ -e tried ] && [ "$MODE" != permanent ]; then return 0; fi
            : > tried
            if [ "$MODE" = mixed ]; then echo "Error response from daemon: access denied" >&2; fi
            echo "Error response from daemon: conflict: unable to delete aaaaaaaaaaaa (must be forced) - image is being used by stopped container abcdef012345" >&2
            return 37 ;;
          *) echo "Unexpected: $*" >&3; return 99 ;;
        esac
      }
      . ./cleanup.sh
      echo "$IMAGE" > worker.iid
      ci_remove_image trippocket.ci.run=run worker.iid \${CONFIRMED:+"$CONFIRMED"}
    `);
  }
  const success = run(worker);
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout, 'inspect\nrm\ninspect\nrm\n');
  for (const id of ['', worker.slice(0, 12), 'b'.repeat(64)]) {
    const result = run(id);
    assert.equal(result.status, 37, result.stderr);
    assert.equal(result.stdout, 'inspect\nrm\n');
  }
  for (const changed of ['1 run', '0 other']) {
    const result = run(worker, changed);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, 'inspect\nrm\ninspect\n');
  }
  const mixed = run(worker, '0 run', 'mixed');
  assert.equal(mixed.status, 37, mixed.stderr);
  assert.equal(mixed.stdout, 'inspect\nrm\n');
  assert.match(mixed.stderr, /access denied\n.*stopped container abcdef012345/);
  const failure = run(worker, '0 run', 'permanent');
  assert.equal(failure.status, 37, failure.stderr);
  assert.match(failure.stderr, /stopped container abcdef012345/);
  assert.match(failure.stdout, /^(inspect\nrm\n){2,4}$/);
});
