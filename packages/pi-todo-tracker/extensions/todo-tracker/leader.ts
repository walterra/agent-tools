/**
 * Is the running board server older than this build? Every pi process loads the extension once,
 * so a long-lived session that became leader keeps serving the page it started with. Followers
 * cannot replace it; they can only say which session to reload.
 */
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { SERVER_PROTOCOL } from './build.ts';
import { projectsRoot } from './paths.ts';
import { readProjectInfo } from './project.ts';
import { readLock } from './server.ts';
import { isAlive, readBindings } from './store.ts';

export interface OutdatedLeader {
  pid: number;
  protocol: number;
  version?: string;
  /** "<session label> in <directory>" when the leader's session is bound to a tracker. */
  session?: string;
}

const sessionOfPid = (pid: number): string | undefined => {
  let keys: string[] = [];
  try {
    keys = readdirSync(projectsRoot());
  } catch {
    return undefined;
  }
  for (const key of keys) {
    const dir = join(projectsRoot(), key);
    const binding = readBindings(dir).find((candidate) => candidate.pid === pid);
    if (!binding) continue;
    const cwd = readProjectInfo(dir)?.cwd;
    return cwd ? `${binding.label} in ${basename(cwd)}` : binding.label;
  }
  return undefined;
};

/** The live leader when another process serves older code than this build; otherwise undefined. */
export const outdatedLeader = (): OutdatedLeader | undefined => {
  const lock = readLock();
  if (!lock || lock.pid <= 0 || lock.pid === process.pid || !isAlive(lock.pid)) return undefined;
  const protocol = lock.protocol ?? 1;
  if (protocol >= SERVER_PROTOCOL) return undefined;
  return { pid: lock.pid, protocol, version: lock.version, session: sessionOfPid(lock.pid) };
};

export const describeOutdatedLeader = (leader: OutdatedLeader): string => {
  const who = leader.session ? `session ${leader.session}` : `pid ${leader.pid}`;
  return `board server runs older code (protocol ${leader.protocol}, this build ${SERVER_PROTOCOL}); /reload ${who} to update the page`;
};
