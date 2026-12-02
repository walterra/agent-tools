import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyOp,
  CURRENT_SCHEMA_VERSION,
  emptyTracker,
  listTrackers,
  mutateTracker,
  normalizeTracker,
  readTracker,
  recordBranch,
  saveTracker,
  type Tracker,
} from '../extensions/todo-tracker/store.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'todo-tracker-schema-'));

/** A file exactly as written by builds before decisions existed. */
const V1_FILE = {
  nextId: 3,
  items: [
    { id: 1, text: 'first', status: 'done', evidence: 'ran', notes: [] },
    { id: 2, text: 'second', status: 'open', notes: ['n'] },
  ],
  updatedAt: 1700000000000,
};

test('a v1 file (no schemaVersion) is migrated in memory on read', () => {
  const dir = freshDir();
  writeFileSync(join(dir, 'old.json'), JSON.stringify(V1_FILE));
  const tracker = readTracker(dir, 'old');
  assert.ok(tracker);
  assert.equal(tracker.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.deepEqual(tracker.decisions, []);
  assert.equal(tracker.nextDecisionId, 1);
  assert.equal(tracker.items.length, 2);
  assert.equal(tracker.nextId, 3);
});

test('reading a v1 file does not rewrite it; the next mutation persists v2', () => {
  const dir = freshDir();
  const path = join(dir, 'old.json');
  writeFileSync(path, JSON.stringify(V1_FILE));
  const before = readFileSync(path, 'utf8');
  readTracker(dir, 'old');
  assert.equal(readFileSync(path, 'utf8'), before);
  mutateTracker(dir, 'old', (tracker) => applyOp(tracker, { op: 'add', text: 'third' }));
  const onDisk = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(onDisk.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(onDisk.items.length, 3);
  assert.equal(onDisk.items[0].evidence, 'ran');
});

test('a partial or damaged v1 file gets safe defaults', () => {
  const dir = freshDir();
  writeFileSync(
    join(dir, 'odd.json'),
    JSON.stringify({ items: [{ id: 5, text: 'x', status: 'open', notes: [] }] })
  );
  const tracker = readTracker(dir, 'odd');
  assert.ok(tracker);
  assert.equal(tracker.nextId, 1);
  assert.equal(tracker.decisions.length, 0);
});

test('nextDecisionId is derived from existing decisions when missing', () => {
  const dir = freshDir();
  const decision = { id: 7, question: 'q', options: [], status: 'pending', blocks: [] };
  writeFileSync(
    join(dir, 'd.json'),
    JSON.stringify({ ...V1_FILE, schemaVersion: 2, decisions: [decision] })
  );
  assert.equal(readTracker(dir, 'd')?.nextDecisionId, 8);
});

test('unknown fields survive a read-mutate-save round trip', () => {
  const dir = freshDir();
  writeFileSync(join(dir, 'x.json'), JSON.stringify({ ...V1_FILE, futureField: { a: 1 } }));
  mutateTracker(dir, 'x', (tracker) => applyOp(tracker, { op: 'add', text: 'y' }));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'x.json'), 'utf8')).futureField, { a: 1 });
});

test('a tracker from a newer schema is read-only: mutate and save refuse', () => {
  const dir = freshDir();
  const path = join(dir, 'new.json');
  const future = { ...V1_FILE, schemaVersion: CURRENT_SCHEMA_VERSION + 1, shiny: true };
  writeFileSync(path, JSON.stringify(future));
  const before = readFileSync(path, 'utf8');
  const result = mutateTracker(dir, 'new', (tracker) => applyOp(tracker, { op: 'add', text: 'z' }));
  assert.match(result.error ?? '', /update pi-todo-tracker/);
  const tracker = readTracker(dir, 'new');
  assert.ok(tracker);
  assert.throws(() => saveTracker(dir, 'new', tracker), /update pi-todo-tracker/);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('emptyTracker is written at the current version', () => {
  assert.equal(emptyTracker().schemaVersion, CURRENT_SCHEMA_VERSION);
});

test('a v2 file migrates to v3 without a branch and keeps its decisions', () => {
  const v2 = { ...V1_FILE, schemaVersion: 2, decisions: [], nextDecisionId: 1 };
  const tracker = normalizeTracker(v2 as Partial<Tracker>);
  assert.equal(tracker.schemaVersion, 3);
  assert.equal(tracker.branch, undefined);
});

test('recordBranch stores the branch once and skips identical or empty writes', () => {
  const dir = freshDir();
  saveTracker(dir, 'main', emptyTracker());
  recordBranch(dir, 'main', undefined);
  assert.equal(readTracker(dir, 'main')?.branch, undefined);
  recordBranch(dir, 'main', 'feature-x');
  const first = readTracker(dir, 'main');
  assert.equal(first?.branch, 'feature-x');
  recordBranch(dir, 'main', 'feature-x');
  assert.equal(readTracker(dir, 'main')?.updatedAt, first?.updatedAt);
  recordBranch(dir, 'main', 'feature-y');
  assert.equal(readTracker(dir, 'main')?.branch, 'feature-y');
  assert.equal(listTrackers(dir)[0]?.branch, 'feature-y');
});
