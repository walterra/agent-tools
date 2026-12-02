/** Project metadata for the index page: which repo, worktree and branch a tracker directory belongs to. */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { projectDirOf, projectsRoot } from './paths.ts';
import { listTrackers, readBindings, type TrackerSummary, writeJsonAtomic } from './store.ts';

export interface ProjectInfo {
  cwd: string;
  /** Directory that groups worktrees of one repository; equals cwd outside git. */
  repoRoot: string;
  repo: string;
  branch?: string;
  lastSeen: number;
}

export interface ProjectListing extends ProjectInfo {
  key: string;
  /** Directory name of the checkout; the stable title, since branches move between worktrees. */
  worktree: string;
  /** True for the checkout that holds the .git directory. */
  mainCheckout: boolean;
  live: boolean;
  cwdExists: boolean;
  trackers: TrackerSummary[];
}

const git = (cwd: string, args: string[]): string | undefined => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
};

/** Repository name from the origin URL, so a checkout directory name does not pose as the repo. */
const repoNames = new Map<string, string>();
export const repoNameOf = (repoRoot: string): string => {
  const known = repoNames.get(repoRoot);
  if (known) return known;
  const origin = git(repoRoot, ['remote', 'get-url', 'origin']);
  const fromOrigin = origin
    ?.split(/[/:]/)
    .pop()
    ?.replace(/\.git$/, '');
  const name = fromOrigin || basename(repoRoot);
  repoNames.set(repoRoot, name);
  return name;
};

export const currentBranch = (cwd: string): string | undefined =>
  git(cwd, ['branch', '--show-current']) || undefined;

export const describeProject = (cwd: string): ProjectInfo => {
  const commonDir = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const repoRoot =
    commonDir && basename(commonDir) === '.git' ? dirname(commonDir) : (commonDir ?? cwd);
  return {
    cwd,
    repoRoot,
    repo: repoNameOf(repoRoot),
    branch: currentBranch(cwd),
    lastSeen: Date.now(),
  };
};

/** Writes project.json so the global index can group and label this directory. */
export const registerProject = (cwd: string): void => {
  writeJsonAtomic(join(projectDirOf(cwd), '.project.json'), describeProject(cwd));
};

export const readProjectInfo = (dir: string): ProjectInfo | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, '.project.json'), 'utf8')) as ProjectInfo;
  } catch {
    return undefined;
  }
};

/** Fills in what changes after .project.json was written: the repo label and a live session's branch. */
export const refreshProjectInfo = (info: ProjectInfo, live: boolean): ProjectInfo => {
  const cwdExists = existsSync(info.cwd);
  return {
    ...info,
    repo: existsSync(info.repoRoot) ? repoNameOf(info.repoRoot) : info.repo,
    branch: live && cwdExists ? (currentBranch(info.cwd) ?? info.branch) : info.branch,
  };
};

export const listProjects = (): ProjectListing[] => {
  let keys: string[] = [];
  try {
    keys = readdirSync(projectsRoot());
  } catch {
    return [];
  }
  const liveCwds = new Set(
    keys.flatMap((key) => readBindings(join(projectsRoot(), key)).flatMap((b) => b.cwd ?? []))
  );
  return keys.flatMap((key) => {
    const dir = join(projectsRoot(), key);
    const stored = readProjectInfo(dir);
    if (!stored) return [];
    // A session bound to another worktree's tracker is recorded in that tracker's folder, so
    // its own directory counts as live through the cwd stored in the binding.
    const live = readBindings(dir).length > 0 || liveCwds.has(stored.cwd);
    const info = refreshProjectInfo(stored, live);
    return [
      {
        ...info,
        key,
        worktree: basename(info.cwd),
        mainCheckout: info.cwd === info.repoRoot,
        live,
        cwdExists: existsSync(info.cwd),
        trackers: listTrackers(dir),
      },
    ];
  });
};
