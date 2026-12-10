/**
 * node scripts/release-info.ts [--rebuild] — for the release workflow: what this commit's release
 * would be. Prints key=value lines for $GITHUB_OUTPUT:
 *   exists    "true" if HEAD already has a release tag (a re-run): nothing to build
 *   tag       the new release's tag (scripts/lib/release.ts), or HEAD's existing one
 *   previous  the previous release's tag, or empty for the first release
 *   kind      "data", "code", "rebuild" or "empty": what changed since the previous release
 *
 * --rebuild (the daily run, and runs by hand or from photos.yml): always a new release, even if
 * HEAD has one already or nothing changed ("rebuild"): the published counters change with the date,
 * and photos.yml has made new photo sizes the build reads.
 *
 * Needs the full history and tags (actions/checkout with fetch-depth: 0).
 */
import { execFileSync } from 'node:child_process';
import { nextVersion, releaseKind, TAG } from './lib/release.ts';

const rebuild = process.argv.includes('--rebuild');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const lines = (s: string) => s.split('\n').filter(Boolean);
const releaseTags = (s: string) => lines(s).filter((t) => TAG.test(t));

const out: Record<string, string> = { exists: 'false', tag: '', previous: '', kind: '' };
const here = releaseTags(git('tag', '--points-at', 'HEAD', '--sort=-v:refname'));
if (here.length && !rebuild) {
  out.exists = 'true';
  out.tag = here[0]!;
} else {
  // The newest release tag on HEAD's history (HEAD's own included). Tags are dates, so the highest version is the newest.
  const ancestors = new Set(releaseTags(git('tag', '--merged', 'HEAD')));
  const previous = releaseTags(git('tag', '--list', 'v*', '--sort=-v:refname')).find((t) => ancestors.has(t)) ?? '';
  const files = previous ? lines(git('diff', '--name-only', previous, 'HEAD')) : null;
  const kind = releaseKind(files);
  out.previous = previous;
  out.kind = kind === 'empty' && rebuild ? 'rebuild' : kind;
  out.tag = nextVersion(new Date().toISOString().slice(0, 10), releaseTags(git('tag', '--list', 'v*')));
}
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
