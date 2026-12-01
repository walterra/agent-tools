/**
 * Decision operations on a Tracker. Pure functions: each mutates the tracker it is given and
 * returns an error string (nothing changed) or undefined. Persisting is the caller's job
 * (see mutateTracker in store.ts). Node builtins only.
 */
import type { Decision, DecisionOption, OpParams, Tracker } from './store.ts';

export interface AskParams {
  question?: string;
  options?: DecisionOption[];
  recommendation?: string;
  default?: string;
  blocks?: number[];
}

export interface ResolveParams {
  id?: number;
  /** An option key, or free text for a custom answer. */
  chosen?: string;
  decidedBy?: 'user' | 'agent-assumed' | 'default-applied';
  decidedVia?: 'chat' | 'web-ui';
  rationale?: string;
}

export const DECISION_OPS = [
  'decide.ask',
  'decide.resolve',
  'decide.supersede',
  'decide.withdraw',
  'decide.list',
] as const;

export interface DecisionOpParams extends AskParams {
  op: (typeof DECISION_OPS)[number];
  decisionId?: number;
  chosen?: string;
  decidedBy?: ResolveParams['decidedBy'];
  rationale?: string;
  reason?: string;
}

const OPTION_KEY_PATTERN = /^[A-Za-z0-9_-]{1,16}$/;

const findDecision = (tracker: Tracker, id: number | undefined): Decision | undefined =>
  tracker.decisions.find((decision) => decision.id === id);

const validateOptions = (options: DecisionOption[] | undefined): string | undefined => {
  if (!options || options.length < 2) return 'at least 2 options required';
  const keys = new Set<string>();
  for (const option of options) {
    if (!OPTION_KEY_PATTERN.test(option.key)) return `invalid option key "${option.key}"`;
    if (!option.label) return `option ${option.key} needs a label`;
    if (keys.has(option.key)) return `duplicate option key ${option.key}`;
    keys.add(option.key);
  }
  return undefined;
};

const validateAsk = (tracker: Tracker, params: AskParams): string | undefined => {
  if (!params.question) return 'question required';
  const optionsError = validateOptions(params.options);
  if (optionsError) return optionsError;
  const keys = (params.options ?? []).map((option) => option.key);
  if (params.recommendation && !keys.includes(params.recommendation))
    return `recommendation ${params.recommendation} is not an option key`;
  if (params.default && !keys.includes(params.default))
    return `default ${params.default} is not an option key`;
  for (const itemId of params.blocks ?? []) {
    if (!tracker.items.some((item) => item.id === itemId))
      return `blocked item #${itemId} not found`;
  }
  return undefined;
};

const pushDecision = (tracker: Tracker, params: AskParams, supersedes?: number): Decision => {
  const decision: Decision = {
    id: tracker.nextDecisionId++,
    question: params.question ?? '',
    options: params.options ?? [],
    status: 'pending',
    blocks: [...new Set(params.blocks ?? [])],
  };
  if (params.recommendation) decision.recommendation = params.recommendation;
  if (params.default) decision.default = params.default;
  if (supersedes !== undefined) decision.supersedes = supersedes;
  tracker.decisions.push(decision);
  return decision;
};

export const askDecision = (tracker: Tracker, params: AskParams): string | undefined => {
  const error = validateAsk(tracker, params);
  if (error) return error;
  pushDecision(tracker, params);
  return undefined;
};

/**
 * Resolves a pending decision. A decision recorded as agent-assumed or default-applied stays
 * resolvable, so the user can confirm or change it; a user decision is final (supersede instead).
 */
export const resolveDecision = (tracker: Tracker, params: ResolveParams): string | undefined => {
  const decision = findDecision(tracker, params.id);
  if (!decision) return `decision d-${params.id} not found`;
  if (!params.chosen) return 'chosen required';
  if (!params.decidedBy) return 'decidedBy required';
  if (!params.decidedVia) return 'decidedVia required';
  const reopenable = decision.status === 'decided' && decision.decidedBy !== 'user';
  if (decision.status !== 'pending' && !reopenable)
    return `d-${decision.id} is ${decision.status}; supersede it to change the outcome`;
  if (params.decidedBy === 'default-applied') {
    if (!decision.default) return `d-${decision.id} has no default`;
    if (params.chosen !== decision.default)
      return `default-applied must choose ${decision.default}`;
  }
  decision.status = 'decided';
  decision.chosen = params.chosen;
  decision.decidedBy = params.decidedBy;
  decision.decidedVia = params.decidedVia;
  decision.decidedAt = Date.now();
  if (params.rationale) decision.rationale = params.rationale;
  else delete decision.rationale;
  return undefined;
};

/** Marks a decision superseded and opens a replacement that inherits its blocks by default. */
export const supersedeDecision = (
  tracker: Tracker,
  params: AskParams & { id?: number }
): string | undefined => {
  const old = findDecision(tracker, params.id);
  if (!old) return `decision d-${params.id} not found`;
  if (old.status === 'superseded' || old.status === 'withdrawn')
    return `d-${old.id} is already ${old.status}`;
  const next = { ...params, blocks: params.blocks ?? old.blocks };
  const error = validateAsk(tracker, next);
  if (error) return error;
  old.status = 'superseded';
  pushDecision(tracker, next, old.id);
  return undefined;
};

export const withdrawDecision = (
  tracker: Tracker,
  params: { id?: number; reason?: string }
): string | undefined => {
  const decision = findDecision(tracker, params.id);
  if (!decision) return `decision d-${params.id} not found`;
  if (!params.reason) return 'reason required for withdraw';
  if (decision.status !== 'pending') return `d-${decision.id} is ${decision.status}, not pending`;
  decision.status = 'withdrawn';
  decision.rationale = params.reason;
  return undefined;
};

/** Pending decisions that currently block the item. */
export const blockingDecisions = (tracker: Tracker, itemId: number): Decision[] =>
  tracker.decisions.filter(
    (decision) => decision.status === 'pending' && decision.blocks.includes(itemId)
  );

const describeOutcome = (decision: Decision): string => {
  if (decision.status === 'decided') {
    const mark = decision.decidedBy === 'user' ? '' : ` [${decision.decidedBy}, unconfirmed]`;
    return ` -> ${decision.chosen}${mark}`;
  }
  if (decision.status === 'withdrawn') return ` (withdrawn: ${decision.rationale})`;
  if (decision.status === 'superseded') return ' (superseded)';
  return '';
};

export const renderDecisionLines = (tracker: Tracker): string[] =>
  tracker.decisions.flatMap((decision) => {
    const blocks = decision.blocks.length
      ? ` blocks ${decision.blocks.map((id) => `#${id}`).join(', ')}`
      : '';
    const head = `d-${decision.id} [${decision.status}] ${decision.question}${blocks}${describeOutcome(decision)}`;
    if (decision.status !== 'pending') return [head];
    const options = decision.options.map((option) => {
      const tags = [
        option.key === decision.recommendation ? 'recommended' : '',
        option.key === decision.default ? 'default' : '',
      ].filter(Boolean);
      return `  ${option.key}: ${option.label}${tags.length ? ` (${tags.join(', ')})` : ''}`;
    });
    return [head, ...options];
  });

export const isDecisionOp = (params: OpParams | DecisionOpParams): params is DecisionOpParams =>
  (DECISION_OPS as readonly string[]).includes(params.op);

/** Tool entry point. The tool is the chat channel, so resolutions are recorded as decidedVia chat. */
export const applyDecisionOp = (tracker: Tracker, params: DecisionOpParams): string | undefined => {
  switch (params.op) {
    case 'decide.ask':
      return askDecision(tracker, params);
    case 'decide.resolve':
      return resolveDecision(tracker, {
        id: params.decisionId,
        chosen: params.chosen,
        decidedBy: params.decidedBy,
        decidedVia: 'chat',
        rationale: params.rationale,
      });
    case 'decide.supersede':
      return supersedeDecision(tracker, { ...params, id: params.decisionId });
    case 'decide.withdraw':
      return withdrawDecision(tracker, { id: params.decisionId, reason: params.reason });
    case 'decide.list':
      return undefined;
  }
};
