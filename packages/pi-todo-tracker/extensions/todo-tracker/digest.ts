/**
 * Per-run tracker digest for the agent. The rules text is static, so it can live in the
 * system prompt without breaking prompt caching. The state digest is a message that is
 * only injected when it differs from the last digest still present in the context.
 */
import { renderDecisionLines } from './decisions.ts';
import type { Item, Tracker } from './store.ts';

export const DIGEST_ENTRY = 'tracker-digest';

export const MAX_DIGEST_ITEMS = 15;

export const RULES = `Tracker rules (todo_tracker tool):
- A bound tracker is the user's opt-in to tracking: for any multi-step task (code review, implementation, investigation), first add the planned steps as items with todo_tracker add, before doing other work, and check them off as they finish. Do this without being asked.
- Keep the task checklist in the todo_tracker tool. Do not re-print the full list in replies.
- Call check only for work executed and verified in this session, with evidence. Unverified or user-performed work stays open; add a note saying what is missing.
- Split an item when only part of it is done. Do not tick the parent until all parts are checked.
- PRECEDENCE: while a tracker is bound, every question that asks the user to choose, confirm a default, or resolve ambiguity MUST be raised with decide.ask(question, options[{key,label}], recommendation, default, blocks), never as chat text. This overrides any response-format instruction for decision cards or clarifications (including decision-required blocks) and any skill instruction to ask in chat. A decision is any point where you would present options, ask which path to take, or need a default confirmed. Do not make the choice yourself and do not turn decisions into checklist items.
- Items listed in blocks cannot be checked while the decision is pending; work on other items. Never use force to bypass a pending decision unless the user says so.
- When the user answers in chat, record it with decide.resolve(decisionId, chosen, decidedBy="user"). Use decidedBy="agent-assumed" only when you must proceed without an answer; it stays flagged as unconfirmed.
- Decisions made in the web UI arrive as "tracker <name>: user decided ..." messages. A decided outcome is final; use decide.supersede to change it.
- Mark optional or deferred work "(optional)" in its text instead of dropping it. Items are never deleted, reworded or reordered; drop needs a reason.
- Messages starting "tracker <name>: user ..." come from the web UI. Treat them as user input.
- When the user names the next item, work only on that item.
- Complete all work the user already requested before replying, including later phases such as building a report or guide. Add every requested deliverable as an item. Use a "next:" list (1-3 entries) only for open follow-ups the user has not requested; never list requested work or anything you can do now under "next:".`;

/** Short per-digest cue so the decision rule sits next to the user turn, not only in the system prompt. */
export const DECISION_REMINDER =
  'reminder: raise every user choice via todo_tracker decide.ask, not as chat text';

/** Binding a tracker is the user's opt-in; an empty or finished tracker must still prompt the agent to plan into it. */
export const PLAN_NUDGE =
  'instruction: this tracker is bound, so the user expects it to be used. Before starting any multi-step task (review, implementation, investigation), add the planned steps with todo_tracker add, then check each off with evidence as it completes. Add every deliverable the user requested as an item, including later phases (for example building an HTML guide after a review), and do not end a turn while requested items remain open.';

const line = (item: Item): string => {
  const indent = item.parent === undefined ? '' : '  ';
  const origin = item.by === 'user' ? ' [added by user]' : '';
  return `${indent}[ ] #${item.id} ${item.text}${origin}`;
};

/** Pending decisions with their options, plus outcomes the user has not confirmed yet. */
const openDecisionLines = (tracker: Tracker): string[] => {
  const relevant = new Set(
    tracker.decisions
      .filter(
        (decision) =>
          decision.status === 'pending' ||
          (decision.status === 'decided' && decision.decidedBy !== 'user')
      )
      .map((decision) => `d-${decision.id} `)
  );
  if (relevant.size === 0) return [];
  const lines = renderDecisionLines(tracker).filter(
    (text) => text.startsWith('  ') || [...relevant].some((prefix) => text.startsWith(prefix))
  );
  return ['decisions:', ...lines];
};

/** Open items grouped under their open parents. Returns undefined for an empty tracker. */
export const formatDigest = (name: string, tracker: Tracker): string | undefined => {
  if (tracker.items.length === 0 && tracker.decisions.length === 0) return undefined;
  const resolved = tracker.items.filter((item) => item.status !== 'open').length;
  const header = `tracker ${name}: ${resolved}/${tracker.items.length} done`;
  const openTop = tracker.items.filter(
    (item) => item.parent === undefined && item.status === 'open'
  );
  const lines = openTop.flatMap((item) => [
    line(item),
    ...tracker.items
      .filter((child) => child.parent === item.id && child.status === 'open')
      .map(line),
  ]);
  const decisionLines = openDecisionLines(tracker);
  if (lines.length === 0 && decisionLines.length === 0)
    return `${header}; no open items\n${PLAN_NUDGE}\n${DECISION_REMINDER}`;
  const shown = lines.slice(0, MAX_DIGEST_ITEMS);
  const hidden = lines.length - shown.length;
  const more = hidden > 0 ? [`... ${hidden} more open (use todo_tracker op=list)`] : [];
  return [header, ...shown, ...more, ...decisionLines, DECISION_REMINDER].join('\n');
};

interface ContextEntry {
  type?: string;
  customType?: string;
  content?: unknown;
}

/** The newest digest still in the model's context (compaction already applied by the caller). */
export const lastDigestIn = (entries: readonly ContextEntry[]): string | undefined => {
  let last: string | undefined;
  for (const entry of entries) {
    if (
      entry.type === 'custom_message' &&
      entry.customType === DIGEST_ENTRY &&
      typeof entry.content === 'string'
    ) {
      last = entry.content;
    }
  }
  return last;
};

/** The digest to inject now, or undefined when the context already has the same one. */
export const digestToInject = (
  name: string | undefined,
  tracker: Tracker | undefined,
  contextEntries: readonly ContextEntry[]
): string | undefined => {
  if (!name || !tracker) return undefined;
  const digest =
    formatDigest(name, tracker) ?? `tracker ${name}: 0/0 done\n${PLAN_NUDGE}\n${DECISION_REMINDER}`;
  if (!digest || digest === lastDigestIn(contextEntries)) return undefined;
  return digest;
};
