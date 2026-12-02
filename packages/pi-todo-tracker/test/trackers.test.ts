import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectDirOf, projectKeyOf } from '../extensions/todo-tracker/paths.ts';
import {
  emptyTracker,
  recordBranch,
  saveTracker,
  writeJsonAtomic,
} from '../extensions/todo-tracker/store.ts';
import {
  bindingOf,
  completeUse,
  findSiblingTrackers,
  qualifiedName,
  refFromBinding,
  resolveUse,
} from '../extensions/todo-tracker/trackers.ts';
import { useTempHome } from './helpers.ts';

useTempHome();

const REPO = '/work/kibana-main';
const here = '/work/kibana-b';
const other = '/work/kibana-a';
const elsewhere = '/work/unrelated';

const makeProject = (cwd: string, repoRoot: string, trackers: string[], branch = 'main'): void => {
  const dir = projectDirOf(cwd);
  writeJsonAtomic(join(dir, '.project.json'), {
    cwd,
    repoRoot,
    repo: 'kibana-main',
    branch,
    lastSeen: Date.now(),
  });
  for (const name of trackers) saveTracker(dir, name, emptyTracker());
};

makeProject(other, REPO, ['travel', 'shared'], 'feature-x');
makeProject(here, REPO, ['shared', 'local']);
makeProject(elsewhere, '/work/other-repo', ['secret']);

test('a binding without key means the session cwd; a foreign key resolves to that folder', () => {
  const own = refFromBinding(here, { name: 'local' });
  assert.equal(own?.dir, projectDirOf(here));
  const same = refFromBinding(here, { name: 'local', key: projectKeyOf(here) });
  assert.equal(same?.dir, projectDirOf(here));
  const foreign = refFromBinding(here, { name: 'travel', key: projectKeyOf(other) });
  assert.equal(foreign?.dir, projectDirOf(other));
});

test('malformed names and keys never resolve', () => {
  assert.equal(refFromBinding(here, { name: '../x' }), undefined);
  assert.equal(refFromBinding(here, { name: 'ok', key: '../../etc' }), undefined);
  assert.equal(refFromBinding(here, { name: 'ok', key: '--a/b--' }), undefined);
});

test('bindingOf writes the key only for trackers outside the session cwd', () => {
  const own = refFromBinding(here, { name: 'local' });
  const foreign = refFromBinding(here, { name: 'travel', key: projectKeyOf(other) });
  assert.ok(own && foreign);
  assert.deepEqual(bindingOf(here, own), { name: 'local' });
  assert.deepEqual(bindingOf(here, foreign), { name: 'travel', key: projectKeyOf(other) });
});

test('siblings are the other worktrees of the same repository only', () => {
  const siblings = findSiblingTrackers({ cwd: here, repoRoot: REPO });
  assert.deepEqual(siblings.map(qualifiedName).sort(), ['kibana-a/shared', 'kibana-a/travel']);
  assert.equal(siblings[0].branch, 'feature-x');
});

test('use: own directory wins, then a unique sibling match', () => {
  const local = resolveUse({ cwd: here, repoRoot: REPO, input: 'shared' });
  assert.ok('ref' in local);
  assert.equal(local.ref.dir, projectDirOf(here));
  const travelled = resolveUse({ cwd: here, repoRoot: REPO, input: 'travel' });
  assert.ok('ref' in travelled);
  assert.equal(travelled.ref.dir, projectDirOf(other));
});

test('use: a qualified name picks the sibling even when the plain name is local', () => {
  const result = resolveUse({ cwd: here, repoRoot: REPO, input: 'kibana-a/shared' });
  assert.ok('ref' in result);
  assert.equal(result.ref.dir, projectDirOf(other));
  const own = resolveUse({ cwd: here, repoRoot: REPO, input: 'kibana-b/shared' });
  assert.ok('ref' in own);
  assert.equal(own.ref.dir, projectDirOf(here));
});

test('use: unknown, foreign-repo and ambiguous names return errors', () => {
  const miss = resolveUse({ cwd: here, repoRoot: REPO, input: 'nope' });
  assert.ok('error' in miss && /not found/.test(miss.error));
  const foreignRepo = resolveUse({ cwd: here, repoRoot: REPO, input: 'secret' });
  assert.ok('error' in foreignRepo);
  const badWorktree = resolveUse({ cwd: here, repoRoot: REPO, input: 'kibana-z/travel' });
  assert.ok('error' in badWorktree);
  const badName = resolveUse({ cwd: here, repoRoot: REPO, input: 'kibana-a/../x' });
  assert.ok('error' in badName);

  const third = '/work/kibana-c';
  makeProject(third, REPO, ['travel']);
  const ambiguous = resolveUse({ cwd: here, repoRoot: REPO, input: 'travel' });
  assert.ok('error' in ambiguous && /several worktrees/.test(ambiguous.error));
  assert.match(ambiguous.error, /kibana-a\/travel/);
  assert.match(ambiguous.error, /kibana-c\/travel/);
});

test('completeUse lists own trackers first, then qualified sibling trackers', () => {
  const all = completeUse({ cwd: here, repoRoot: REPO, prefix: '' });
  assert.deepEqual(all.slice(0, 2).sort(), ['local', 'shared']);
  assert.ok(all.slice(2).includes('kibana-a/shared'));
  assert.ok(all.slice(2).includes('kibana-a/travel'));
  assert.deepEqual(completeUse({ cwd: here, repoRoot: REPO, prefix: 'kibana-a/t' }), [
    'kibana-a/travel',
  ]);
  assert.equal(completeUse({ cwd: here, repoRoot: REPO, prefix: '' }).includes('secret'), false);
});

test('completeUse puts trackers recorded on the current branch first', () => {
  const wt = '/work/kibana-d';
  makeProject(wt, REPO, ['alpha', 'beta'], 'main');
  recordBranch(projectDirOf(wt), 'beta', 'feature-x');
  const own = completeUse({ cwd: wt, repoRoot: REPO, prefix: '', branch: 'feature-x' });
  assert.deepEqual(own.slice(0, 2), ['beta', 'alpha']);
  makeProject('/work/kibana-e', REPO, ['empty'], 'main');
  recordBranch(projectDirOf(other), 'travel', 'feature-q');
  const fromEmpty = completeUse({
    cwd: '/work/kibana-e',
    repoRoot: REPO,
    prefix: 'kibana-',
    branch: 'feature-q',
  });
  assert.equal(fromEmpty[0], 'kibana-a/travel');
});
