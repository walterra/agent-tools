import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleWebAction, parseWebAction } from '../extensions/todo-tracker/actions.ts';
import { askDecision } from '../extensions/todo-tracker/decisions.ts';
import { claimPendingEvents } from '../extensions/todo-tracker/inbox.ts';
import {
  applyOp,
  emptyTracker,
  readTracker,
  saveTracker,
} from '../extensions/todo-tracker/store.ts';
import { tempProjectDir } from './helpers.ts';

test('parseWebAction rejects malformed bodies', () => {
  const bad: unknown[] = [
    null,
    'x',
    {},
    { kind: 'delete', id: 1 },
    { kind: 'tick' },
    { kind: 'tick', id: -1 },
    { kind: 'tick', id: 1.5 },
    { kind: 'drop', id: 1 },
    { kind: 'comment', id: 1, text: '  ' },
    { kind: 'add', text: 'x'.repeat(2001) },
    { kind: 'add', text: 'ok', parent: '1' },
  ];
  for (const body of bad) assert.equal(typeof parseWebAction(body), 'string', JSON.stringify(body));
  assert.deepEqual(parseWebAction({ kind: 'add', text: ' hi ', parent: 2 }), {
    kind: 'add',
    text: 'hi',
    parent: 2,
  });
});

test('web actions use the same guards, mark user items, and queue inbox events', () => {
  const dir = tempProjectDir('actions');
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'parent' });
  applyOp(tracker, { op: 'split', id: 1, texts: ['child'] });
  saveTracker(dir, 'dev', tracker);

  assert.match(handleWebAction(dir, 'dev', { kind: 'tick', id: 1 }) ?? '', /open children/);
  assert.equal(handleWebAction(dir, 'dev', { kind: 'tick', id: 2 }), undefined);
  assert.equal(handleWebAction(dir, 'dev', { kind: 'comment', id: 1, text: 'hello' }), undefined);
  assert.equal(handleWebAction(dir, 'dev', { kind: 'add', text: 'from browser' }), undefined);
  assert.match(
    handleWebAction(dir, 'dev', { kind: 'add', text: 'deep', parent: 2 }) ?? '',
    /only one nesting level/
  );

  const items = readTracker(dir, 'dev')?.items ?? [];
  assert.equal(items[1].evidence, 'ticked by user in web UI');
  assert.deepEqual(items[0].notes, ['[user] hello']);
  assert.equal(items[2].by, 'user');

  const events = claimPendingEvents(dir, 'dev');
  assert.deepEqual(
    events.map((e) => [e.kind, e.deliver]),
    [
      ['tick', 'nextTurn'],
      ['comment', 'steer'],
      ['add', 'nextTurn'],
    ]
  );
  assert.deepEqual(claimPendingEvents(dir, 'dev'), [], 'each event is claimed once');
});

test('a web tick is not blocked by a pending decision and leaves a note', () => {
  const dir = tempProjectDir('actions-blocked');
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'blocked item' });
  askDecision(tracker, {
    question: 'q?',
    options: [
      { key: 'A', label: 'one' },
      { key: 'B', label: 'two' },
    ],
    blocks: [1],
  });
  saveTracker(dir, 'dev', tracker);
  assert.equal(handleWebAction(dir, 'dev', { kind: 'tick', id: 1 }), undefined);
  const [item] = readTracker(dir, 'dev')?.items ?? [];
  assert.equal(item.status, 'done');
  assert.deepEqual(item.notes, ['forced past d-1: user ticked in web UI']);
});

const pendingDecisionTracker = (): ReturnType<typeof emptyTracker> => {
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'blocked item' });
  askDecision(tracker, {
    question: 'scope?',
    options: [
      { key: 'A', label: 'verify only' },
      { key: 'B', label: 'verify and fix' },
    ],
    blocks: [1],
  });
  return tracker;
};

test('parseWebAction validates decide bodies', () => {
  for (const body of [
    { kind: 'decide' },
    { kind: 'decide', id: 1 },
    { kind: 'decide', id: 1, chosen: ' ' },
    { kind: 'decide', id: 1, chosen: 'x'.repeat(2001) },
    { kind: 'decide', id: 1, chosen: 'A', rationale: 5 },
  ]) {
    assert.equal(typeof parseWebAction(body), 'string', JSON.stringify(body));
  }
  assert.deepEqual(parseWebAction({ kind: 'decide', id: 2, chosen: ' B ', rationale: 'parity' }), {
    kind: 'decide',
    id: 2,
    chosen: 'B',
    rationale: 'parity',
  });
});

test('web decide records the user choice, unblocks items and queues a steering event', () => {
  const dir = tempProjectDir('actions-decide');
  saveTracker(dir, 'dev', pendingDecisionTracker());

  assert.equal(
    handleWebAction(dir, 'dev', { kind: 'decide', id: 1, chosen: 'B', rationale: 'parity' }),
    undefined
  );
  const tracker = readTracker(dir, 'dev');
  const [decision] = tracker?.decisions ?? [];
  assert.deepEqual(
    [decision.status, decision.chosen, decision.decidedBy, decision.decidedVia, decision.rationale],
    ['decided', 'B', 'user', 'web-ui', 'parity']
  );
  assert.equal(handleWebAction(dir, 'dev', { kind: 'tick', id: 1 }), undefined);
  assert.deepEqual(readTracker(dir, 'dev')?.items[0].notes, []);

  const [event] = claimPendingEvents(dir, 'dev');
  assert.equal(event.kind, 'decide');
  assert.equal(event.decisionId, 1);
  assert.equal(event.deliver, 'steer');
  assert.match(event.summary, /user decided d-1 "scope\?" in the web UI: B \(verify and fix\)/);
  assert.match(event.summary, /rationale: parity/);
});

test('web decide accepts a custom answer; unknown ids and final decisions are rejected', () => {
  const dir = tempProjectDir('actions-decide-custom');
  saveTracker(dir, 'dev', pendingDecisionTracker());
  assert.match(
    handleWebAction(dir, 'dev', { kind: 'decide', id: 9, chosen: 'A' }) ?? '',
    /not found/
  );
  assert.equal(
    handleWebAction(dir, 'dev', { kind: 'decide', id: 1, chosen: 'neither, defer' }),
    undefined
  );
  assert.equal(readTracker(dir, 'dev')?.decisions[0].chosen, 'neither, defer');
  assert.match(
    handleWebAction(dir, 'dev', { kind: 'decide', id: 1, chosen: 'A' }) ?? '',
    /supersede/
  );
  const [event] = claimPendingEvents(dir, 'dev');
  assert.match(event.summary, /custom answer: neither, defer/);
});
