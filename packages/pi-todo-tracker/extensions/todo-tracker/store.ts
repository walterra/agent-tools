/**
 * Tracker storage: one JSON file per named tracker in a project directory (see paths.ts),
 * plus .bindings.json recording which live pi session uses which tracker.
 * Node builtins only; no pi imports, so it is testable with plain node.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { blockingDecisions } from './decisions.ts';

export type Status = 'open' | 'done' | 'dropped';

export interface Item {
  id: number;
  text: string;
  status: Status;
  parent?: number;
  by?: 'user';
  evidence?: string;
  reason?: string;
  notes: string[];
}

export type DecisionStatus = 'pending' | 'decided' | 'superseded' | 'withdrawn';

export interface DecisionOption {
  key: string;
  label: string;
  pros?: string;
  cons?: string;
}

export interface Decision {
  id: number;
  question: string;
  options: DecisionOption[];
  recommendation?: string;
  default?: string;
  status: DecisionStatus;
  chosen?: string;
  decidedBy?: 'user' | 'agent-assumed' | 'default-applied';
  decidedVia?: 'chat' | 'web-ui';
  decidedAt?: number;
  rationale?: string;
  /** Item ids that cannot be checked while this decision is pending. */
  blocks: number[];
  supersedes?: number;
}

/**
 * v1: items only, no schemaVersion field (all files written before decisions existed).
 * v2: adds decisions and nextDecisionId. Purely additive, so a v1-only build that reads and
 * rewrites a v2 file keeps the new fields intact.
 * v3: adds the optional branch the tracker was last bound on, so a branch that moves to another
 * worktree finds its tracker. Purely additive; v2 files migrate in memory on read.
 */
export const CURRENT_SCHEMA_VERSION = 3;

export interface Tracker {
  schemaVersion: number;
  nextId: number;
  items: Item[];
  decisions: Decision[];
  nextDecisionId: number;
  updatedAt: number;
  /** Branch checked out when the tracker was created or last bound; absent outside git. */
  branch?: string;
}

export interface Binding {
  sessionId: string;
  tracker: string;
  label: string;
  pid: number;
  at: number;
  /** The session's own directory; differs from the tracker's folder when bound across worktrees. */
  cwd?: string;
}

export interface TrackerSummary {
  name: string;
  total: number;
  done: number;
  updatedAt: number;
  sessions: string[];
  branch?: string;
}

export interface OpParams {
  op: 'list' | 'add' | 'split' | 'check' | 'drop' | 'reopen' | 'note';
  text?: string;
  parent?: number;
  texts?: string[];
  id?: number;
  evidence?: string;
  reason?: string;
  /** check only: proceed although pending decisions block the item; needs reason. */
  force?: boolean;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export const isValidName = (name: string): boolean => NAME_PATTERN.test(name);

const trackerPath = (dir: string, name: string): string => join(dir, `${name}.json`);

const bindingsPath = (dir: string): string => join(dir, '.bindings.json');

/** Write to a temp file and rename, so readers never see a partial file. */
export const writeJsonAtomic = (path: string, value: unknown): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
};

const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

export const emptyTracker = (): Tracker => ({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  nextId: 1,
  items: [],
  decisions: [],
  nextDecisionId: 1,
  updatedAt: Date.now(),
});

/**
 * Upgrades a parsed file to the current shape in memory; the file itself is only rewritten by the
 * next save. A schemaVersion above CURRENT_SCHEMA_VERSION is left untouched (see isReadOnly).
 */
export const normalizeTracker = (raw: Partial<Tracker>): Tracker => {
  const version = raw.schemaVersion ?? 1;
  if (version > CURRENT_SCHEMA_VERSION) return raw as Tracker;
  const decisions = Array.isArray(raw.decisions) ? raw.decisions : [];
  return {
    ...raw,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    nextId: raw.nextId ?? 1,
    items: raw.items ?? [],
    updatedAt: raw.updatedAt ?? Date.now(),
    decisions,
    nextDecisionId:
      raw.nextDecisionId ?? decisions.reduce((max, decision) => Math.max(max, decision.id), 0) + 1,
  };
};

/** True when a newer build wrote the file; this build must not write it back. */
export const isReadOnly = (tracker: Tracker): boolean =>
  tracker.schemaVersion > CURRENT_SCHEMA_VERSION;

export const readTracker = (dir: string, name: string): Tracker | undefined => {
  if (!isValidName(name)) return undefined;
  const raw = readJson<Partial<Tracker>>(trackerPath(dir, name));
  return raw ? normalizeTracker(raw) : undefined;
};

export const saveTracker = (dir: string, name: string, tracker: Tracker): void => {
  if (isReadOnly(tracker))
    throw new Error(
      `tracker "${name}" uses schema v${tracker.schemaVersion}; update pi-todo-tracker`
    );
  tracker.updatedAt = Date.now();
  writeJsonAtomic(trackerPath(dir, name), tracker);
};

/** Re-reads the file, applies fn, saves. Error string means nothing was written. */
export const mutateTracker = (
  dir: string,
  name: string,
  fn: (tracker: Tracker) => string | undefined
): { error?: string; tracker: Tracker } => {
  const tracker = readTracker(dir, name) ?? emptyTracker();
  if (isReadOnly(tracker))
    return {
      error: `tracker "${name}" uses schema v${tracker.schemaVersion}; update pi-todo-tracker`,
      tracker,
    };
  const error = fn(tracker);
  if (error) return { error, tracker };
  saveTracker(dir, name, tracker);
  return { tracker };
};

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === 'EPERM';
  }
};

/** Bindings of sessions whose pi process is still running. */
export const readBindings = (dir: string): Binding[] => {
  const all = readJson<Record<string, Binding>>(bindingsPath(dir)) ?? {};
  return Object.values(all).filter((binding) => isAlive(binding.pid));
};

export const bindSession = (dir: string, binding: Binding): void => {
  const all = readJson<Record<string, Binding>>(bindingsPath(dir)) ?? {};
  all[binding.sessionId] = binding;
  writeJsonAtomic(bindingsPath(dir), all);
};

export const unbindSession = (dir: string, sessionId: string): void => {
  const all = readJson<Record<string, Binding>>(bindingsPath(dir)) ?? {};
  delete all[sessionId];
  writeJsonAtomic(bindingsPath(dir), all);
};

export const listTrackers = (dir: string): TrackerSummary[] => {
  let files: string[] = [];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const bindings = readBindings(dir);
  return files
    .filter((file) => file.endsWith('.json') && !file.startsWith('.'))
    .map((file) => file.slice(0, -'.json'.length))
    .filter(isValidName)
    .flatMap((name) => {
      const tracker = readTracker(dir, name);
      if (!tracker) return [];
      return [
        {
          name,
          total: tracker.items.length,
          done: tracker.items.filter((item) => item.status !== 'open').length,
          updatedAt: tracker.updatedAt,
          sessions: bindings
            .filter((binding) => binding.tracker === name)
            .map((binding) => binding.label),
          branch: tracker.branch,
        },
      ];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
};

/** Stores the branch a tracker was bound on; skips the write when nothing changes. */
export const recordBranch = (dir: string, name: string, branch: string | undefined): void => {
  if (!branch) return;
  const tracker = readTracker(dir, name);
  if (!tracker || isReadOnly(tracker) || tracker.branch === branch) return;
  saveTracker(dir, name, { ...tracker, branch });
};

/** Top-level items in order, each followed by its children. */
export const orderedItems = (tracker: Tracker): Item[] =>
  tracker.items
    .filter((item) => item.parent === undefined)
    .flatMap((item) => [item, ...tracker.items.filter((child) => child.parent === item.id)]);

export const renderLines = (tracker: Tracker): string[] =>
  orderedItems(tracker).map((item) => {
    const box = item.status === 'done' ? '[x]' : item.status === 'dropped' ? '[-]' : '[ ]';
    const tail = item.evidence
      ? ` (${item.evidence})`
      : item.reason
        ? ` (dropped: ${item.reason})`
        : '';
    const indent = item.parent === undefined ? '' : '  ';
    const origin = item.by === 'user' ? ' [added by user]' : '';
    return `${indent}${box} #${item.id} ${item.text}${origin}${tail}`;
  });

/** Enforces one nesting level: the parent must exist, be open, and be top-level. */
const checkParent = (tracker: Tracker, parentId: number): string | undefined => {
  const parent = tracker.items.find((candidate) => candidate.id === parentId);
  if (!parent) return `parent #${parentId} not found`;
  if (parent.parent !== undefined)
    return `#${parentId} is already a child; only one nesting level allowed`;
  if (parent.status !== 'open') return `parent #${parentId} is not open`;
  return undefined;
};

/** Returns an error string, or undefined on success. Mutates the tracker. */
export const applyOp = (tracker: Tracker, params: OpParams): string | undefined => {
  if (params.op === 'list') return undefined;
  if (params.op === 'add') {
    if (!params.text) return 'text required for add';
    if (params.parent !== undefined) {
      const parentError = checkParent(tracker, params.parent);
      if (parentError) return parentError;
    }
    tracker.items.push({
      id: tracker.nextId++,
      text: params.text,
      status: 'open',
      parent: params.parent,
      notes: [],
    });
    return undefined;
  }
  const item = tracker.items.find((candidate) => candidate.id === params.id);
  if (!item) return `item #${params.id} not found`;
  if (params.op === 'split') {
    if (!params.texts || params.texts.length === 0) return 'texts required for split';
    const parentError = checkParent(tracker, item.id);
    if (parentError) return parentError;
    for (const text of params.texts) {
      tracker.items.push({
        id: tracker.nextId++,
        text,
        status: 'open',
        parent: item.id,
        notes: [],
      });
    }
    return undefined;
  }
  if (params.op === 'check' || params.op === 'drop') {
    const openChildren = tracker.items.filter(
      (child) => child.parent === item.id && child.status === 'open'
    );
    if (openChildren.length > 0)
      return `open children: ${openChildren.map((child) => `#${child.id}`).join(', ')}`;
  }
  if (params.op === 'check') {
    if (!params.evidence) return 'evidence required for check';
    const blockers = blockingDecisions(tracker, item.id);
    if (blockers.length > 0) {
      const ids = blockers.map((decision) => `d-${decision.id}`).join(', ');
      if (!params.force)
        return `#${item.id} is blocked by pending ${ids}; resolve it, or pass force with a reason`;
      if (!params.reason) return 'reason required with force';
      item.notes.push(`forced past ${ids}: ${params.reason}`);
    }
    item.status = 'done';
    item.evidence = params.evidence;
    return undefined;
  }
  if (params.op === 'drop') {
    if (!params.reason) return 'reason required for drop';
    item.status = 'dropped';
    item.reason = params.reason;
    return undefined;
  }
  if (params.op === 'reopen') {
    const parent = tracker.items.find((candidate) => candidate.id === item.parent);
    if (parent && parent.status !== 'open') return `reopen parent #${parent.id} first`;
    item.status = 'open';
    delete item.evidence;
    delete item.reason;
    return undefined;
  }
  if (params.op === 'note') {
    if (!params.text) return 'text required for note';
    item.notes.push(params.text);
    return undefined;
  }
  return 'unknown op';
};
