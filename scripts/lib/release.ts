/**
 * Releases (docs/releases-and-environments.md): every merge to main makes one, named by the date
 * (v2026.12.10.1, v2026.12.10.2, …), and says whether it changes code or only evidence data.
 *
 * Plain TypeScript, importing only pr-scope.ts, so the release workflow runs it with Node's
 * built-in type stripping.
 */
import { isDataRecord } from './pr-scope.ts';

export const TAG = /^v(\d{4})\.(\d{2})\.(\d{2})\.(\d+)$/;

/** The next release's tag on `day` (YYYY-MM-DD, UTC), after the tags that already exist. */
export function nextVersion(day: string, tags: string[]): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`not a date: ${day}`);
  const prefix = `v${m[1]}.${m[2]}.${m[3]}.`;
  const used = tags.flatMap((t) => (t.startsWith(prefix) && TAG.test(t) ? [Number(t.slice(prefix.length))] : []));
  return `${prefix}${Math.max(0, ...used) + 1}`;
}

/**
 * What changed since the previous release: "data" if only evidence data (the Pull request scope
 * check's rule), "code" if anything else, "empty" if nothing. `files` is null when there's no
 * previous release to compare with, which counts as code.
 */
export function releaseKind(files: string[] | null): 'data' | 'code' | 'empty' {
  if (files === null) return 'code';
  if (!files.length) return 'empty';
  return files.every(isDataRecord) ? 'data' : 'code';
}
