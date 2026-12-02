/**
 * Identity of this build, for spotting a board server that runs older code than a session.
 * The package version alone cannot tell a local checkout from the release it was cut from, so
 * the server protocol is a number bumped by hand whenever the server API or the page changes.
 */
import { readFileSync } from 'node:fs';

/**
 * 1 = releases before decisions (the lock file has no protocol field). 2 = decisions.
 * 3 = trackers bound across worktrees: schema v3, repo and worktree labels, live branch.
 */
export const SERVER_PROTOCOL = 3;

export const packageVersion = (): string => {
  try {
    const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    return (JSON.parse(raw) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
};
