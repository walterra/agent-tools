/**
 * Where a tracker lives, independent of the session's cwd. A tracker stays in the folder of the
 * worktree where it was created (see paths.ts); a session in another worktree of the same
 * repository can bind it by reference. Node builtins only.
 */
import { basename } from 'node:path';
import { isValidProjectKey, projectDirForKey, projectDirOf, projectKeyOf } from './paths.ts';
import { listProjects } from './project.ts';
import { isValidName, listTrackers, readTracker } from './store.ts';

/** What a session stores to remember its tracker. A missing key means the session's own cwd. */
export interface BindingRef {
  name: string;
  key?: string;
}

export interface TrackerRef {
  key: string;
  dir: string;
  name: string;
}

export interface SiblingTracker {
  ref: TrackerRef;
  worktree: string;
  /** Branch of the worktree's checkout when it was last seen. */
  branch?: string;
  /** Branch the tracker was last bound on (schema v3). */
  trackerBranch?: string;
}

export const localRef = (cwd: string, name: string): TrackerRef => ({
  key: projectKeyOf(cwd),
  dir: projectDirOf(cwd),
  name,
});

/** Undefined when the name or key is malformed. Existence is checked by the caller. */
export const refFromBinding = (cwd: string, binding: BindingRef): TrackerRef | undefined => {
  if (!isValidName(binding.name)) return undefined;
  if (binding.key === undefined || binding.key === projectKeyOf(cwd))
    return localRef(cwd, binding.name);
  if (!isValidProjectKey(binding.key)) return undefined;
  const dir = projectDirForKey(binding.key);
  return dir ? { key: binding.key, dir, name: binding.name } : undefined;
};

/** The entry to persist: the key is written only for trackers outside the session's own cwd. */
export const bindingOf = (cwd: string, ref: TrackerRef): BindingRef =>
  ref.key === projectKeyOf(cwd) ? { name: ref.name } : { name: ref.name, key: ref.key };

export const trackerExists = (ref: TrackerRef): boolean =>
  readTracker(ref.dir, ref.name) !== undefined;

/** Trackers in other worktrees of the same repository, newest project first. */
export const findSiblingTrackers = (params: {
  cwd: string;
  repoRoot: string;
}): SiblingTracker[] => {
  const ownKey = projectKeyOf(params.cwd);
  return listProjects()
    .filter((project) => project.repoRoot === params.repoRoot && project.key !== ownKey)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .flatMap((project) =>
      project.trackers.map((tracker) => ({
        ref: { key: project.key, dir: projectDirForKey(project.key) ?? '', name: tracker.name },
        worktree: basename(project.cwd),
        branch: project.branch,
        trackerBranch: tracker.branch,
      }))
    )
    .filter((sibling) => sibling.ref.dir !== '');
};

export const qualifiedName = (sibling: SiblingTracker): string =>
  `${sibling.worktree}/${sibling.ref.name}`;

/**
 * Resolves the argument of /tt use. "name" means this directory first, then a unique match in a
 * sibling worktree; "worktree/name" picks a sibling explicitly.
 */
export const resolveUse = (params: {
  cwd: string;
  repoRoot: string;
  input: string;
}): { ref: TrackerRef } | { error: string } => {
  const { cwd, repoRoot, input } = params;
  const slash = input.indexOf('/');
  const siblings = findSiblingTrackers({ cwd, repoRoot });
  if (slash === -1) {
    if (!isValidName(input))
      return { error: `invalid name "${input}": use a-z, 0-9, - and _ (max 48 chars)` };
    const local = localRef(cwd, input);
    if (trackerExists(local)) return { ref: local };
    const matches = siblings.filter((sibling) => sibling.ref.name === input);
    if (matches.length === 1) return { ref: matches[0].ref };
    if (matches.length > 1)
      return {
        error: `"${input}" exists in several worktrees: ${matches.map(qualifiedName).join(', ')}`,
      };
    return { error: `tracker "${input}" not found; /todo-tracker new ${input} creates it` };
  }
  const worktree = input.slice(0, slash);
  const name = input.slice(slash + 1);
  if (!isValidName(name)) return { error: `invalid name "${name}"` };
  if (worktree === basename(cwd)) {
    const local = localRef(cwd, name);
    return trackerExists(local) ? { ref: local } : { error: `tracker "${input}" not found` };
  }
  const matches = siblings.filter(
    (sibling) => sibling.worktree === worktree && sibling.ref.name === name
  );
  if (matches.length === 1) return { ref: matches[0].ref };
  if (matches.length > 1)
    return { error: `"${worktree}" matches several worktrees; rename or use a plain name` };
  return { error: `tracker "${input}" not found in this repository's worktrees` };
};

/**
 * Completions for /tt use: this directory's trackers, then "worktree/name" for siblings. Trackers
 * recorded on the session's current branch come first within each group, which is how a branch
 * that moved to this worktree finds its tracker.
 */
export const completeUse = (params: {
  cwd: string;
  repoRoot: string;
  prefix: string;
  branch?: string;
}): string[] => {
  const { cwd, repoRoot, prefix, branch } = params;
  const onBranch = (trackerBranch: string | undefined): number =>
    branch !== undefined && trackerBranch === branch ? 0 : 1;
  const own = [...listTrackers(projectDirOf(cwd))]
    .sort((a, b) => onBranch(a.branch) - onBranch(b.branch))
    .map((tracker) => tracker.name);
  const siblings = [...findSiblingTrackers({ cwd, repoRoot })]
    .sort((a, b) => onBranch(a.trackerBranch) - onBranch(b.trackerBranch))
    .map(qualifiedName);
  return [...own, ...siblings].filter((value) => value.startsWith(prefix));
};
