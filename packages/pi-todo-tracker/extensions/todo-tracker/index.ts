/**
 * tracker: model-managed checklists stored as named trackers outside the repo, in
 * ~/.pi/agent/tracker/projects/<project key>/<name>.json (see paths.ts). Each pi session
 * binds to one tracker (stored as a session entry); several sessions may bind to the same
 * one. One global web server (see server.ts) shows all projects and trackers live.
 * Commands: /todo-tracker (alias /tt) [open|use|new|list|where]. Tool: todo_tracker.
 */
import { type FSWatcher, mkdirSync, watch } from 'node:fs';
import { basename } from 'node:path';
import { StringEnum } from '@earendil-works/pi-ai';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  applyDecisionOp,
  DECISION_OPS,
  type DecisionOpParams,
  isDecisionOp,
  renderDecisionLines,
} from './decisions.ts';
import { DIGEST_ENTRY, digestToInject, RULES } from './digest.ts';
import { claimPendingEvents, inboxFileName } from './inbox.ts';
import { describeOutdatedLeader, outdatedLeader } from './leader.ts';
import { projectDirOf, projectKeyOf } from './paths.ts';
import { currentBranch, describeProject, registerProject } from './project.ts';
import { ensureServer, isServerWanted, type RunningServer } from './server.ts';
import {
  applyOp,
  bindSession,
  emptyTracker,
  isValidName,
  listTrackers,
  mutateTracker,
  type OpParams,
  readTracker,
  recordBranch,
  renderLines,
  saveTracker,
  type Tracker,
  unbindSession,
} from './store.ts';
import {
  type BindingRef,
  bindingOf,
  completeUse,
  localRef,
  refFromBinding,
  resolveUse,
  type TrackerRef,
  trackerExists,
} from './trackers.ts';

const BINDING_ENTRY = 'tracker-binding';
const TOOL_NAME = 'todo_tracker';
const WIDGET_ID = 'todo-tracker';
// Alias registered with the same handler; if another extension takes "tt", pi suffixes it (tt:1).
const COMMAND_NAMES = ['todo-tracker', 'tt'] as const;

const Params = Type.Object({
  op: StringEnum([
    'list',
    'add',
    'split',
    'check',
    'drop',
    'reopen',
    'note',
    ...DECISION_OPS,
  ] as const),
  text: Type.Optional(Type.String({ description: 'item text (add) or note text (note)' })),
  parent: Type.Optional(
    Type.Number({ description: 'add: id of a top-level item to nest under (one level max)' })
  ),
  texts: Type.Optional(Type.Array(Type.String(), { description: 'split: child item texts' })),
  id: Type.Optional(Type.Number({ description: 'item id (check/drop/reopen/note)' })),
  evidence: Type.Optional(
    Type.String({ description: 'required for check: what was run/seen, in a few words' })
  ),
  reason: Type.Optional(
    Type.String({ description: 'required for drop, decide.withdraw, and check with force' })
  ),
  force: Type.Optional(
    Type.Boolean({ description: 'check: proceed past a pending decision; needs reason' })
  ),
  question: Type.Optional(
    Type.String({ description: 'decide.ask / decide.supersede: the question' })
  ),
  options: Type.Optional(
    Type.Array(
      Type.Object({
        key: Type.String({ description: 'short key, e.g. A' }),
        label: Type.String(),
        pros: Type.Optional(Type.String()),
        cons: Type.Optional(Type.String()),
      }),
      { description: 'decide.ask / decide.supersede: at least 2 options' }
    )
  ),
  recommendation: Type.Optional(Type.String({ description: 'option key you recommend' })),
  default: Type.Optional(Type.String({ description: 'option key applied if the user defers' })),
  blocks: Type.Optional(
    Type.Array(Type.Number(), { description: 'item ids that cannot be checked until decided' })
  ),
  decisionId: Type.Optional(Type.Number({ description: 'decision id, the number in d-<n>' })),
  chosen: Type.Optional(
    Type.String({ description: 'decide.resolve: option key, or free text for a custom answer' })
  ),
  decidedBy: Type.Optional(
    StringEnum(['user', 'agent-assumed', 'default-applied'] as const, {
      description: 'decide.resolve: who made the choice',
    })
  ),
  rationale: Type.Optional(Type.String({ description: 'decide.resolve: why' })),
});

/** Items, then decisions when there are any. */
const renderAll = (tracker: Tracker): string => {
  const items = renderLines(tracker).join('\n') || 'empty';
  const decisions = renderDecisionLines(tracker);
  return decisions.length ? `${items}\ndecisions:\n${decisions.join('\n')}` : items;
};

interface BindingEntry {
  type?: string;
  customType?: string;
  data?: BindingRef;
}

export default function (pi: ExtensionAPI) {
  let bound: string | undefined;
  /** Where the bound tracker lives; differs from the session's own folder after /tt use <worktree>/<name>. */
  let boundRef: TrackerRef | undefined;
  let latestCtx: ExtensionContext | undefined;
  let fileWatcher: FSWatcher | undefined;
  let widgetTimer: NodeJS.Timeout | undefined;
  let server: RunningServer | undefined;
  let takeoverTimer: NodeJS.Timeout | undefined;

  /** Project data directory for this session's working directory. */
  const ownDirOf = (ctx: ExtensionContext): string => projectDirOf(ctx.cwd);

  /** Folder of the bound tracker, else the session's own folder. */
  const dirOf = (ctx: ExtensionContext): string => boundRef?.dir ?? ownDirOf(ctx);

  /** Resolving a repo root runs git, so it is done once per directory. */
  const repoRoots = new Map<string, string>();
  const repoRootOf = (cwd: string): string => {
    const known = repoRoots.get(cwd);
    if (known) return known;
    const root = describeProject(cwd).repoRoot;
    repoRoots.set(cwd, root);
    return root;
  };

  /** A session bound across worktrees says where it runs, so the board can show the link. */
  const sessionLabel = (ctx: ExtensionContext): string => {
    const label = pi.getSessionName() ?? ctx.sessionManager.getSessionId().slice(0, 8);
    return boundRef && boundRef.key !== projectKeyOf(ctx.cwd)
      ? `${label} (from ${basename(ctx.cwd)})`
      : label;
  };

  const trackerUrl = (base: string): string =>
    boundRef ? `${base}/p/${encodeURIComponent(boundRef.key)}/t/${boundRef.name}` : base;

  const updateWidget = (ctx: ExtensionContext): void => {
    if (!bound) {
      ctx.ui.setWidget(WIDGET_ID, [
        'tracker: not bound - /todo-tracker use <name> or /todo-tracker new <name>',
      ]);
      return;
    }
    const tracker = readTracker(dirOf(ctx), bound) ?? emptyTracker();
    const done = tracker.items.filter((item) => item.status !== 'open').length;
    const url = server ? ` - ${trackerUrl(server.url)}` : '';
    const openLines = renderLines(tracker).filter((line) => line.trimStart().startsWith('[ ]'));
    const pending = tracker.decisions.filter((decision) => decision.status === 'pending').length;
    const pendingNote =
      pending > 0 ? `, ${pending} decision${pending === 1 ? '' : 's'} pending` : '';
    const leader = outdatedLeader();
    ctx.ui.setWidget(WIDGET_ID, [
      `tracker ${bound} ${done}/${tracker.items.length} done${pendingNote}${url}`,
      ...openLines.slice(0, 6),
      ...(leader ? [`warning: ${describeOutdatedLeader(leader)}`] : []),
    ]);
  };

  /** Sends web UI events for the bound tracker to the agent; each event is delivered by one session only. */
  const deliverInbox = (ctx: ExtensionContext, source: 'live' | 'backlog'): void => {
    if (!bound) return;
    for (const event of claimPendingEvents(dirOf(ctx), bound)) {
      // Only a live comment or decision wakes an idle agent. Clicks (tick, add, drop) just queue, and
      // backlog from before this session bound never starts a turn on its own at startup.
      const wake = source === 'live' && (event.kind === 'comment' || event.kind === 'decide');
      pi.sendMessage(
        {
          customType: 'tracker-event',
          content: `tracker ${bound}: ${event.summary}`,
          display: true,
          details: event,
        },
        { deliverAs: event.deliver, triggerTurn: wake }
      );
    }
  };

  /** Refreshes the widget when another process or the web UI changes the bound file. */
  const watchBoundFile = (ctx: ExtensionContext): void => {
    fileWatcher?.close();
    fileWatcher = undefined;
    if (!bound) return;
    mkdirSync(dirOf(ctx), { recursive: true });
    const fileName = `${bound}.json`;
    const inboxName = inboxFileName(bound);
    fileWatcher = watch(dirOf(ctx), { persistent: false }, (_event, changed) => {
      if (changed !== fileName && changed !== inboxName) return;
      clearTimeout(widgetTimer);
      widgetTimer = setTimeout(() => {
        try {
          updateWidget(ctx);
          deliverInbox(ctx, 'live');
        } catch {
          // ctx can be stale after a session switch; the next session_start rebinds.
        }
      }, 100);
    });
  };

  const bindTo = (
    ctx: ExtensionContext,
    input: string,
    mode: 'use' | 'new'
  ): string | undefined => {
    let ref: TrackerRef;
    if (mode === 'new') {
      if (!isValidName(input))
        return `invalid name "${input}": use a-z, 0-9, - and _ (max 48 chars)`;
      ref = localRef(ctx.cwd, input);
      if (trackerExists(ref))
        return `tracker "${input}" exists; /todo-tracker use ${input} binds to it`;
      saveTracker(ref.dir, ref.name, { ...emptyTracker(), branch: currentBranch(ctx.cwd) });
    } else {
      const resolved = resolveUse({ cwd: ctx.cwd, repoRoot: repoRootOf(ctx.cwd), input });
      if ('error' in resolved) return resolved.error;
      ref = resolved.ref;
    }
    bound = ref.name;
    boundRef = ref;
    recordBranch(ref.dir, ref.name, currentBranch(ctx.cwd));
    registerProject(ctx.cwd);
    startTakeoverTimer(ctx);
    pi.appendEntry(BINDING_ENTRY, bindingOf(ctx.cwd, ref));
    bindSession(ref.dir, {
      cwd: ctx.cwd,
      sessionId: ctx.sessionManager.getSessionId(),
      tracker: ref.name,
      label: sessionLabel(ctx),
      pid: process.pid,
      at: Date.now(),
    });
    watchBoundFile(ctx);
    updateWidget(ctx);
    deliverInbox(ctx, 'backlog');
    return undefined;
  };

  const restoreBinding = (ctx: ExtensionContext): void => {
    bound = undefined;
    boundRef = undefined;
    let saved: BindingRef | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      const candidate = entry as BindingEntry;
      if (
        candidate.type === 'custom' &&
        candidate.customType === BINDING_ENTRY &&
        candidate.data?.name
      ) {
        saved = candidate.data;
      }
    }
    if (saved) {
      const ref = refFromBinding(ctx.cwd, saved);
      if (ref && trackerExists(ref)) {
        bound = ref.name;
        boundRef = ref;
      } else if (saved.key !== undefined && saved.key !== projectKeyOf(ctx.cwd)) {
        ctx.ui.notify(
          `tracker: "${saved.name}" in another worktree is gone; session is unbound`,
          'warning'
        );
      }
    }
    if (boundRef) {
      recordBranch(boundRef.dir, boundRef.name, currentBranch(ctx.cwd));
      registerProject(ctx.cwd);
      bindSession(boundRef.dir, {
        cwd: ctx.cwd,
        sessionId: ctx.sessionManager.getSessionId(),
        tracker: boundRef.name,
        label: sessionLabel(ctx),
        pid: process.pid,
        at: Date.now(),
      });
    }
    watchBoundFile(ctx);
    updateWidget(ctx);
    // Deferred: sending messages from inside session_start can run before the agent is ready.
    setTimeout(() => {
      try {
        deliverInbox(ctx, 'backlog');
      } catch {
        // ctx can be stale if the session was replaced within the delay.
      }
    }, 500).unref();
  };

  /**
   * Every bound session watches the global server: if it died (leader session ended) and one
   * was in use before, this process starts it again on the same port.
   */
  const startTakeoverTimer = (ctx: ExtensionContext): void => {
    if (takeoverTimer) return;
    takeoverTimer = setInterval(async () => {
      if (server?.role === 'leader') return;
      if (!server && !isServerWanted()) return;
      try {
        const next = await ensureServer();
        if (next.url === server?.url) return;
        server = next;
        updateWidget(ctx);
      } catch {
        // Port busy or ctx stale; the next tick retries.
      }
    }, 5000);
    takeoverTimer.unref();
  };

  /** Starts or reuses the global server and returns this session's tracker URL. */
  const openServer = async (ctx: ExtensionContext): Promise<string> => {
    registerProject(ctx.cwd);
    server = await ensureServer();
    startTakeoverTimer(ctx);
    updateWidget(ctx);
    return trackerUrl(server.url);
  };

  pi.on('session_start', async (_event, ctx) => {
    latestCtx = ctx;
    restoreBinding(ctx);
    if (bound) startTakeoverTimer(ctx);
  });

  // Rules are static (cache-safe). The state digest is injected only when the context
  // does not already hold the same one, which also covers resume, branching and compaction.
  pi.on('before_agent_start', async (event, ctx) => {
    const systemPrompt = `${event.systemPrompt}\n\n${RULES}`;
    const tracker = bound ? readTracker(dirOf(ctx), bound) : undefined;
    const digest = digestToInject(bound, tracker, ctx.sessionManager.buildContextEntries());
    if (!digest) return { systemPrompt };
    return { systemPrompt, message: { customType: DIGEST_ENTRY, content: digest, display: false } };
  });

  pi.on('session_shutdown', async () => {
    fileWatcher?.close();
    clearTimeout(widgetTimer);
    clearInterval(takeoverTimer);
    takeoverTimer = undefined;
    if (server?.role === 'leader') server.stop();
    server = undefined;
    if (latestCtx) unbindSession(dirOf(latestCtx), latestCtx.sessionManager.getSessionId());
  });

  pi.registerTool({
    name: TOOL_NAME,
    label: 'Todo tracker',
    description:
      "Manage this session's persistent tracker checklist. Ops: list, add(text, parent?), split(id, texts), " +
      'check(id, evidence), drop(id, reason), reopen(id), note(id, text). One nesting level. ' +
      'Decisions: decide.ask(question, options, recommendation?, default?, blocks?), ' +
      'decide.resolve(decisionId, chosen, decidedBy), decide.supersede(decisionId, question, options), ' +
      'decide.withdraw(decisionId, reason), decide.list. A pending decision blocks check on its items. ' +
      'Items cannot be deleted or reordered. check only for work executed and verified this session. ' +
      'The tracker is chosen by the user with /todo-tracker use|new; the tool has no name parameter.',
    promptSnippet: `Keep the task checklist in the ${TOOL_NAME} tool instead of re-printing it in replies`,
    promptGuidelines: [
      `Use ${TOOL_NAME} add to record the planned steps before starting any multi-step task while a tracker is bound; the user bound it to have the work tracked, so do not wait to be asked.`,
      `Use ${TOOL_NAME} decide.ask for every question that asks the user to choose, confirm a default, or resolve ambiguity while a tracker is bound; do not ask in chat text or use decision-required blocks.`,
    ],
    parameters: Params,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      latestCtx = ctx;
      if (!bound) {
        const existing = listTrackers(ownDirOf(ctx)).map((tracker) => tracker.name);
        if (existing.length > 0) {
          const text = `error: no tracker bound to this session. Ask the user to run /todo-tracker use <name> (existing: ${existing.join(', ')}) or /todo-tracker new <name>.`;
          return { content: [{ type: 'text', text }], details: { error: 'unbound' } };
        }
        bindTo(ctx, `s-${ctx.sessionManager.getSessionId().replace(/-/g, '').slice(-8)}`, 'new');
      }
      const name = bound as string;
      const op = params as OpParams | DecisionOpParams;
      if (op.op === 'list' || op.op === 'decide.list') {
        const tracker = readTracker(dirOf(ctx), name) ?? emptyTracker();
        return {
          content: [
            {
              type: 'text',
              text: `tracker: ${name}\n${renderAll(tracker)}`,
            },
          ],
          details: { name, tracker },
        };
      }
      const { error, tracker } = mutateTracker(dirOf(ctx), name, (current) =>
        isDecisionOp(op) ? applyDecisionOp(current, op) : applyOp(current, op)
      );
      if (error)
        return { content: [{ type: 'text', text: `error: ${error}` }], details: { error } };
      updateWidget(ctx);
      return {
        content: [{ type: 'text', text: `tracker: ${name}\n${renderAll(tracker)}` }],
        details: { name, tracker },
      };
    },
  });

  const todoTrackerCommand: Parameters<ExtensionAPI['registerCommand']>[1] = {
    description:
      'Todo tracker web UI and binding: [open] | use [worktree/]<name> | new <name> | list | where',
    getArgumentCompletions: (prefix: string) => {
      const [first, second] = prefix.split(/\s+/);
      if (second === undefined) {
        return ['open', 'use', 'new', 'list', 'where']
          .filter((sub) => sub.startsWith(first))
          .map((sub) => ({ value: sub, label: sub }));
      }
      if (first !== 'use') return null;
      const cwd = process.cwd();
      return completeUse({
        cwd,
        repoRoot: repoRootOf(cwd),
        prefix: second,
        branch: currentBranch(cwd),
      }).map((name) => ({
        value: `use ${name}`,
        label: name,
      }));
    },
    handler: async (args, ctx) => {
      latestCtx = ctx;
      const [sub = 'open', name = ''] = args.trim().split(/\s+/);
      if (sub === 'use' || sub === 'new') {
        const error = bindTo(ctx, name, sub);
        if (error) {
          ctx.ui.notify(`tracker: ${error}`, 'error');
          return;
        }
        // Explicit binding starts or reuses the board so the widget shows its URL; restoring a
        // binding on resume or reload deliberately does not.
        try {
          const url = await openServer(ctx);
          ctx.ui.notify(`tracker: bound to ${bound}\n${url}`, 'info');
        } catch {
          ctx.ui.notify(
            `tracker: bound to ${bound}; board server did not start, try /tt`,
            'warning'
          );
        }
        return;
      }
      if (sub === 'where') {
        ctx.ui.notify(`tracker data: ${dirOf(ctx)}`, 'info');
        return;
      }
      if (sub === 'list') {
        const lines = listTrackers(ownDirOf(ctx)).map((tracker) => {
          const marker = tracker.name === bound ? '*' : ' ';
          const live = tracker.sessions.length ? ` [${tracker.sessions.join(', ')}]` : '';
          return `${marker} ${tracker.name} ${tracker.done}/${tracker.total}${live}`;
        });
        ctx.ui.notify(lines.join('\n') || 'tracker: no trackers', 'info');
        return;
      }
      const url = await openServer(ctx);
      const leader = outdatedLeader();
      ctx.ui.notify(
        leader ? `tracker: ${url}\nwarning: ${describeOutdatedLeader(leader)}` : `tracker: ${url}`,
        leader ? 'warning' : 'info'
      );
    },
  };
  for (const commandName of COMMAND_NAMES) pi.registerCommand(commandName, todoTrackerCommand);
}
