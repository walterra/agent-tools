import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyDecisionOp,
  askDecision,
  blockingDecisions,
  renderDecisionLines,
  resolveDecision,
  supersedeDecision,
  withdrawDecision,
} from '../extensions/todo-tracker/decisions.ts';
import { applyOp, emptyTracker, type Tracker } from '../extensions/todo-tracker/store.ts';

const OPTIONS = [
  { key: 'A', label: 'verify only' },
  { key: 'B', label: 'verify and fix' },
];

const trackerWithItem = (): Tracker => {
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'item one' });
  return tracker;
};

const asked = (extra: object = {}): Tracker => {
  const tracker = trackerWithItem();
  const error = askDecision(tracker, {
    question: 'scope?',
    options: OPTIONS,
    recommendation: 'B',
    default: 'A',
    blocks: [1],
    ...extra,
  });
  assert.equal(error, undefined);
  return tracker;
};

test('ask creates a pending decision with a stable increasing id', () => {
  const tracker = asked();
  askDecision(tracker, { question: 'second?', options: OPTIONS });
  assert.deepEqual(
    tracker.decisions.map((decision) => [decision.id, decision.status]),
    [
      [1, 'pending'],
      [2, 'pending'],
    ]
  );
  assert.equal(tracker.nextDecisionId, 3);
});

test('ask validates question, options, keys, recommendation, default and blocks', () => {
  const tracker = trackerWithItem();
  const cases: Array<[object, RegExp]> = [
    [{ options: OPTIONS }, /question/],
    [{ question: 'q', options: [OPTIONS[0]] }, /at least 2/],
    [{ question: 'q', options: [OPTIONS[0], { key: 'A', label: 'dup' }] }, /duplicate/],
    [
      { question: 'q', options: [OPTIONS[0], { key: 'bad key', label: 'x' }] },
      /invalid option key/,
    ],
    [{ question: 'q', options: OPTIONS, recommendation: 'Z' }, /recommendation/],
    [{ question: 'q', options: OPTIONS, default: 'Z' }, /default/],
    [{ question: 'q', options: OPTIONS, blocks: [99] }, /#99 not found/],
  ];
  for (const [params, pattern] of cases) {
    assert.match(askDecision(tracker, params) ?? '', pattern);
  }
  assert.equal(tracker.decisions.length, 0);
  assert.equal(tracker.nextDecisionId, 1);
});

test('resolve records who decided, how, and when', () => {
  const tracker = asked();
  const error = resolveDecision(tracker, {
    id: 1,
    chosen: 'B',
    decidedBy: 'user',
    decidedVia: 'web-ui',
    rationale: 'parity with DSL',
  });
  assert.equal(error, undefined);
  const [decision] = tracker.decisions;
  assert.equal(decision.status, 'decided');
  assert.equal(decision.chosen, 'B');
  assert.equal(decision.decidedVia, 'web-ui');
  assert.equal(decision.rationale, 'parity with DSL');
  assert.ok(decision.decidedAt);
});

test('resolve accepts free-text custom answers', () => {
  const tracker = asked();
  resolveDecision(tracker, {
    id: 1,
    chosen: 'neither, defer',
    decidedBy: 'user',
    decidedVia: 'chat',
  });
  assert.equal(tracker.decisions[0].chosen, 'neither, defer');
});

test('default-applied must choose the declared default', () => {
  const tracker = asked();
  const wrong = resolveDecision(tracker, {
    id: 1,
    chosen: 'B',
    decidedBy: 'default-applied',
    decidedVia: 'chat',
  });
  assert.match(wrong ?? '', /must choose A/);
  const ok = resolveDecision(tracker, {
    id: 1,
    chosen: 'A',
    decidedBy: 'default-applied',
    decidedVia: 'chat',
  });
  assert.equal(ok, undefined);
});

test('an agent-assumed decision can be confirmed by the user; a user decision is final', () => {
  const tracker = asked();
  resolveDecision(tracker, { id: 1, chosen: 'A', decidedBy: 'agent-assumed', decidedVia: 'chat' });
  assert.equal(
    resolveDecision(tracker, { id: 1, chosen: 'B', decidedBy: 'user', decidedVia: 'web-ui' }),
    undefined
  );
  assert.equal(tracker.decisions[0].decidedBy, 'user');
  const again = resolveDecision(tracker, {
    id: 1,
    chosen: 'A',
    decidedBy: 'user',
    decidedVia: 'chat',
  });
  assert.match(again ?? '', /supersede/);
  assert.equal(tracker.decisions[0].chosen, 'B');
});

test('supersede keeps history, opens a replacement and inherits blocks', () => {
  const tracker = asked();
  resolveDecision(tracker, { id: 1, chosen: 'A', decidedBy: 'user', decidedVia: 'chat' });
  const error = supersedeDecision(tracker, {
    id: 1,
    question: 'scope, revised?',
    options: OPTIONS,
  });
  assert.equal(error, undefined);
  assert.equal(tracker.decisions[0].status, 'superseded');
  assert.equal(tracker.decisions[1].supersedes, 1);
  assert.deepEqual(tracker.decisions[1].blocks, [1]);
  assert.match(
    supersedeDecision(tracker, { id: 1, question: 'x', options: OPTIONS }) ?? '',
    /already/
  );
});

test('withdraw needs a reason and only works on pending decisions', () => {
  const tracker = asked();
  assert.match(withdrawDecision(tracker, { id: 1 }) ?? '', /reason/);
  assert.equal(withdrawDecision(tracker, { id: 1, reason: 'moot' }), undefined);
  assert.equal(tracker.decisions[0].status, 'withdrawn');
  assert.match(withdrawDecision(tracker, { id: 1, reason: 'again' }) ?? '', /not pending/);
});

test('only pending decisions block their items', () => {
  const tracker = asked();
  assert.equal(blockingDecisions(tracker, 1).length, 1);
  assert.equal(blockingDecisions(tracker, 2).length, 0);
  resolveDecision(tracker, { id: 1, chosen: 'A', decidedBy: 'user', decidedVia: 'chat' });
  assert.equal(blockingDecisions(tracker, 1).length, 0);
});

test('render shows options with tags while pending and the outcome afterwards', () => {
  const tracker = asked();
  const pending = renderDecisionLines(tracker);
  assert.match(pending[0], /^d-1 \[pending\] scope\? blocks #1$/);
  assert.match(pending[1], /A: verify only \(default\)/);
  assert.match(pending[2], /B: verify and fix \(recommended\)/);
  resolveDecision(tracker, { id: 1, chosen: 'A', decidedBy: 'agent-assumed', decidedVia: 'chat' });
  assert.deepEqual(renderDecisionLines(tracker), [
    'd-1 [decided] scope? blocks #1 -> A [agent-assumed, unconfirmed]',
  ]);
});

test('check is blocked by a pending decision; force with a reason records a note', () => {
  const tracker = asked();
  assert.match(
    applyOp(tracker, { op: 'check', id: 1, evidence: 'e' }) ?? '',
    /blocked by pending d-1/
  );
  assert.equal(tracker.items[0].status, 'open');
  assert.match(
    applyOp(tracker, { op: 'check', id: 1, evidence: 'e', force: true }) ?? '',
    /reason required with force/
  );
  assert.equal(
    applyOp(tracker, { op: 'check', id: 1, evidence: 'e', force: true, reason: 'user said go' }),
    undefined
  );
  assert.equal(tracker.items[0].status, 'done');
  assert.deepEqual(tracker.items[0].notes, ['forced past d-1: user said go']);
});

test('check works again once the decision is resolved or withdrawn', () => {
  const resolved = asked();
  resolveDecision(resolved, { id: 1, chosen: 'A', decidedBy: 'user', decidedVia: 'chat' });
  assert.equal(applyOp(resolved, { op: 'check', id: 1, evidence: 'e' }), undefined);
  const withdrawn = asked();
  withdrawDecision(withdrawn, { id: 1, reason: 'moot' });
  assert.equal(applyOp(withdrawn, { op: 'check', id: 1, evidence: 'e' }), undefined);
});

test('applyDecisionOp maps tool ops and records decidedVia chat', () => {
  const tracker = trackerWithItem();
  assert.equal(
    applyDecisionOp(tracker, { op: 'decide.ask', question: 'q?', options: OPTIONS, blocks: [1] }),
    undefined
  );
  assert.equal(
    applyDecisionOp(tracker, {
      op: 'decide.resolve',
      decisionId: 1,
      chosen: 'A',
      decidedBy: 'user',
    }),
    undefined
  );
  assert.equal(tracker.decisions[0].decidedVia, 'chat');
  assert.equal(applyDecisionOp(tracker, { op: 'decide.list' }), undefined);
  assert.match(
    applyDecisionOp(tracker, { op: 'decide.resolve', decisionId: 1, chosen: 'B' }) ?? '',
    /decidedBy required/
  );
});
