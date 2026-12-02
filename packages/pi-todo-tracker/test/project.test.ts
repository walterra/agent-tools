import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isValidProjectKey, projectKeyOf } from '../extensions/todo-tracker/paths.ts';
import { describeProject } from '../extensions/todo-tracker/project.ts';
import { useTempHome } from './helpers.ts';

useTempHome();

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('project keys follow the session directory naming and reject traversal', () => {
  assert.equal(projectKeyOf('/Users/me/dev/repo'), '--Users-me-dev-repo--');
  assert.equal(isValidProjectKey('--Users-me-dev-repo--'), true);
  for (const bad of ['a/b', '--../x--', '--a/b--', 'plain', ''])
    assert.equal(isValidProjectKey(bad), false, bad);
});

test('worktrees group under their repository and report their branch', { skip: !hasGit }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'todo-tracker-git-')));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd,
      stdio: 'ignore',
    });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', join(root, 'wt'), '-b', 'feature');

  const main = describeProject(repo);
  const worktree = describeProject(join(root, 'wt'));
  assert.equal(main.repoRoot, repo);
  assert.equal(worktree.repoRoot, repo);
  assert.equal(worktree.repo, 'repo');
  assert.equal(worktree.branch, 'feature');
});

test('a directory outside git is its own group', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'todo-tracker-plain-')));
  const info = describeProject(dir);
  assert.equal(info.repoRoot, dir);
  assert.equal(info.branch, undefined);
});

test(
  'listing labels: repo from origin, worktree name, main checkout, live branch',
  { skip: !hasGit },
  async () => {
    const { listProjects, registerProject } = await import('../extensions/todo-tracker/project.ts');
    const { bindSession, emptyTracker, saveTracker } = await import(
      '../extensions/todo-tracker/store.ts'
    );
    const { projectDirOf } = await import('../extensions/todo-tracker/paths.ts');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'todo-tracker-label-')));
    const repo = join(root, 'repo-main');
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        cwd,
        stdio: 'ignore',
      });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    git(repo, 'worktree', 'add', '-q', join(root, 'wt'), '-b', 'feature');
    const wt = join(root, 'wt');
    for (const cwd of [repo, wt]) {
      registerProject(cwd);
      saveTracker(projectDirOf(cwd), 't', emptyTracker());
    }
    bindSession(projectDirOf(wt), {
      sessionId: 's',
      tracker: 't',
      label: 'x',
      pid: process.pid,
      at: Date.now(),
    });
    // The branch moves after registration; a live session's listing follows it.
    git(wt, 'checkout', '-q', '-b', 'moved');

    const listed = listProjects().filter((p) => p.repoRoot === repo);
    const main = listed.find((p) => p.cwd === repo);
    const linked = listed.find((p) => p.cwd === wt);
    assert.equal(main?.repo, 'widgets');
    assert.equal(main?.mainCheckout, true);
    assert.equal(main?.worktree, 'repo-main');
    assert.equal(linked?.mainCheckout, false);
    assert.equal(linked?.worktree, 'wt');
    assert.equal(linked?.branch, 'moved');
  }
);

test(
  'a worktree with only a linked session counts as live and follows its branch',
  { skip: !hasGit },
  async () => {
    const { listProjects, registerProject } = await import('../extensions/todo-tracker/project.ts');
    const { bindSession, emptyTracker, saveTracker } = await import(
      '../extensions/todo-tracker/store.ts'
    );
    const { projectDirOf } = await import('../extensions/todo-tracker/paths.ts');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'todo-tracker-linked-')));
    const repo = join(root, 'home');
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        cwd,
        stdio: 'ignore',
      });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'worktree', 'add', '-q', join(root, 'away'), '-b', 'feature');
    const away = join(root, 'away');
    registerProject(repo);
    registerProject(away);
    saveTracker(projectDirOf(repo), 't', emptyTracker());
    // The session runs in `away` but is recorded in the tracker's home folder.
    bindSession(projectDirOf(repo), {
      cwd: away,
      sessionId: 's',
      tracker: 't',
      label: 'x (from away)',
      pid: process.pid,
      at: Date.now(),
    });
    git(away, 'checkout', '-q', '-b', 'moved');
    const linked = listProjects().find((p) => p.cwd === away);
    assert.equal(linked?.live, true);
    assert.equal(linked?.branch, 'moved');
  }
);
