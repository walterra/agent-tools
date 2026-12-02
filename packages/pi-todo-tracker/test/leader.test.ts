import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { SERVER_PROTOCOL } from '../extensions/todo-tracker/build.ts';
import { describeOutdatedLeader, outdatedLeader } from '../extensions/todo-tracker/leader.ts';
import { projectDirOf, serverLockPath } from '../extensions/todo-tracker/paths.ts';
import { registerProject } from '../extensions/todo-tracker/project.ts';
import { bindSession, writeJsonAtomic } from '../extensions/todo-tracker/store.ts';
import { tempProjectDir, useTempHome } from './helpers.ts';

useTempHome();

/** A pid that is alive and is not this process. */
const otherAlivePid = process.ppid;

const deadPid = (): number => {
  const child = spawnSync(process.execPath, ['-e', '0']);
  return child.pid;
};

const writeLock = (lock: object): void => writeJsonAtomic(serverLockPath(), lock);

test('a lock without protocol (older release) is reported as outdated', () => {
  writeLock({ pid: otherAlivePid, port: 7331 });
  const leader = outdatedLeader();
  assert.equal(leader?.protocol, 1);
  assert.equal(leader?.pid, otherAlivePid);
});

test('a leader on the same or a newer protocol is fine', () => {
  writeLock({ pid: otherAlivePid, port: 7331, protocol: SERVER_PROTOCOL });
  assert.equal(outdatedLeader(), undefined);
  writeLock({ pid: otherAlivePid, port: 7331, protocol: SERVER_PROTOCOL + 1 });
  assert.equal(outdatedLeader(), undefined);
});

test('no warning for no lock, a stopped server, a dead leader, or this process', () => {
  writeLock({ pid: 0, port: 7331 });
  assert.equal(outdatedLeader(), undefined);
  writeLock({ pid: deadPid(), port: 7331 });
  assert.equal(outdatedLeader(), undefined);
  writeLock({ pid: process.pid, port: 7331 });
  assert.equal(outdatedLeader(), undefined);
});

test('the message names the session that holds the old server', () => {
  const cwd = tempProjectDir('leader');
  registerProject(cwd);
  bindSession(projectDirOf(cwd), {
    sessionId: 'abc',
    tracker: 't',
    label: 'sess-old',
    pid: otherAlivePid,
    at: 1,
  });
  writeLock({ pid: otherAlivePid, port: 7331, version: '0.1.1' });
  const leader = outdatedLeader();
  assert.ok(leader);
  assert.match(leader.session ?? '', /^sess-old in todo-tracker-leader-/);
  assert.match(describeOutdatedLeader(leader), /\/reload session sess-old in /);
  assert.equal(leader.version, '0.1.1');
});

test('the message falls back to the pid when the session is unknown', () => {
  const message = describeOutdatedLeader({ pid: 4242, protocol: 1 });
  assert.match(message, /\/reload pid 4242/);
  assert.match(message, /protocol 1/);
});
