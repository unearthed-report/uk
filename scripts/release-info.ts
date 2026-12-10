/**
 * node scripts/release-info.ts — for the release workflow: what this commit's release would be.
 * Prints key=value lines for $GITHUB_OUTPUT:
 *   exists    "true" if HEAD already has a release tag (a re-run): nothing to do
 *   tag       the new release's tag (scripts/lib/release.ts)
 *   previous  the previous release's tag, or empty for the first release
 *   kind      "data", "code" or "empty": what changed since the previous release
 *
 * Needs the full history and tags (actions/checkout with fetch-depth: 0).
 */
import { execFileSync } from 'node:child_process';
import { nextVersion, releaseKind, TAG } from './lib/release.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const lines = (s: string) => s.split('\n').filter(Boolean);
const releaseTags = (s: string) => lines(s).filter((t) => TAG.test(t));

const out: Record<string, string> = { exists: 'false', tag: '', previous: '', kind: '' };
const here = releaseTags(git('tag', '--points-at', 'HEAD'));
if (here.length) {
  out.exists = 'true';
  out.tag = here[0]!;
} else {
  // The newest release tag on HEAD's history, by date.
  const ancestors = new Set(releaseTags(git('tag', '--merged', 'HEAD')));
  const previous = releaseTags(git('tag', '--list', 'v*', '--sort=-creatordate')).find((t) => ancestors.has(t)) ?? '';
  const files = previous ? lines(git('diff', '--name-only', previous, 'HEAD')) : null;
  out.previous = previous;
  out.kind = releaseKind(files);
  out.tag = nextVersion(new Date().toISOString().slice(0, 10), releaseTags(git('tag', '--list', 'v*')));
}
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
