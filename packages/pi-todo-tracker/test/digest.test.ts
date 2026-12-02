import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askDecision, resolveDecision } from '../extensions/todo-tracker/decisions.ts';
import {
  DECISION_REMINDER,
  DIGEST_ENTRY,
  digestToInject,
  formatDigest,
  lastDigestIn,
  MAX_DIGEST_ITEMS,
  PLAN_NUDGE,
  RULES,
} from '../extensions/todo-tracker/digest.ts';
import { applyOp, emptyTracker } from '../extensions/todo-tracker/store.ts';

test('rules name the todo_tracker tool', () => {
  assert.match(RULES, /todo_tracker/);
});

test('rules declare decide.ask precedence', () => {
  assert.match(RULES, /PRECEDENCE/);
  assert.match(RULES, /decide\.ask/);
});

test('empty tracker has no digest; all done says so', () => {
  assert.equal(formatDigest('x', emptyTracker()), undefined);
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'a' });
  applyOp(tracker, { op: 'check', id: 1, evidence: 'e' });
  assert.equal(
    formatDigest('x', tracker),
    `tracker x: 1/1 done; no open items\n${PLAN_NUDGE}\n${DECISION_REMINDER}`
  );
});

test('digest lists open items only, children under open parents', () => {
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'parent' });
  applyOp(tracker, { op: 'split', id: 1, texts: ['c1', 'c2'] });
  applyOp(tracker, { op: 'check', id: 2, evidence: 'e' });
  const digest = formatDigest('n', tracker) ?? '';
  assert.match(digest, /1\/3 done/);
  assert.ok(!digest.includes('c1'));
  assert.ok(digest.includes('  [ ] #3 c2'));
});

test('digest is capped and says how many are hidden', () => {
  const tracker = emptyTracker();
  for (let i = 0; i < MAX_DIGEST_ITEMS + 5; i++) applyOp(tracker, { op: 'add', text: `item ${i}` });
  const lines = (formatDigest('n', tracker) ?? '').split('\n');
  assert.equal(lines.length, 1 + MAX_DIGEST_ITEMS + 2);
  assert.equal(lines.at(-1), DECISION_REMINDER);
  assert.match(lines.at(-2) ?? '', /5 more open \(use todo_tracker op=list\)/);
});

test('digest is injected only when the context lacks the same one', () => {
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'a' });
  const first = digestToInject('n', tracker, []);
  assert.ok(first);
  const context = [{ type: 'custom_message', customType: DIGEST_ENTRY, content: first }];
  assert.equal(digestToInject('n', tracker, context), undefined);
  applyOp(tracker, { op: 'add', text: 'b' });
  assert.ok(digestToInject('n', tracker, context));
  assert.ok(digestToInject('n', tracker, []), 'compaction removed the digest: inject again');
  assert.equal(digestToInject(undefined, tracker, []), undefined, 'unbound session');
  assert.equal(
    lastDigestIn([{ type: 'custom_message', customType: 'other', content: 'z' }]),
    undefined
  );
});

test('digest lists pending decisions with options and unconfirmed assumptions', () => {
  const tracker = emptyTracker();
  applyOp(tracker, { op: 'add', text: 'a' });
  const options = [
    { key: 'A', label: 'one' },
    { key: 'B', label: 'two' },
  ];
  askDecision(tracker, { question: 'pick?', options, blocks: [1] });
  askDecision(tracker, { question: 'assumed?', options });
  askDecision(tracker, { question: 'settled?', options });
  resolveDecision(tracker, { id: 2, chosen: 'A', decidedBy: 'agent-assumed', decidedVia: 'chat' });
  resolveDecision(tracker, { id: 3, chosen: 'A', decidedBy: 'user', decidedVia: 'chat' });
  const digest = formatDigest('x', tracker) ?? '';
  assert.match(digest, /decisions:/);
  assert.match(digest, /d-1 \[pending\] pick\? blocks #1/);
  assert.match(digest, /A: one/);
  assert.match(digest, /d-2 .*unconfirmed/);
  assert.doesNotMatch(digest, /settled/);
});

test('a tracker with only decisions still gets a digest', () => {
  const tracker = emptyTracker();
  askDecision(tracker, {
    question: 'q?',
    options: [
      { key: 'A', label: 'one' },
      { key: 'B', label: 'two' },
    ],
  });
  assert.match(formatDigest('x', tracker) ?? '', /d-1 \[pending\]/);
});

test('bound empty tracker digest tells the agent to plan into it', () => {
  const digest = digestToInject('n', emptyTracker(), []) ?? '';
  assert.match(digest, /^tracker n: 0\/0 done/);
  assert.ok(digest.includes(PLAN_NUDGE));
});

test('rules forbid listing requested work under next', () => {
  assert.match(RULES, /Complete all work the user already requested/);
  assert.match(PLAN_NUDGE, /do not end a turn while requested items remain open/);
});
