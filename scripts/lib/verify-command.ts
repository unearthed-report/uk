/**
 * The `/verify` pull-request comment: `/verify [reviewed|corroborated|official|pending] [note…]`.
 * Pure helpers; scripts/verify-pr.ts applies them through the GitHub API.
 */
import { parse as parseYaml } from 'yaml';
import { VERIFICATION_LEVELS, type Verification } from '../../src/lib/schema.ts';
import { TODO_ACCOUNT, TODO_DESCRIPTION } from './scaffold.ts';

export interface VerifyCommand {
  level: Verification;
  note?: string;
}

/** Parse the first line of a comment. Returns null if it isn't a /verify command, or an error message. */
export function parseVerifyCommand(body: string): VerifyCommand | { error: string } | null {
  const line = body.trim().split(/\r?\n/)[0]!.trim();
  const m = line.match(/^\/verify(?:\s+(\S+))?(?:\s+(.+))?$/i);
  if (!m) return null;
  const word = (m[1] ?? 'reviewed').toLowerCase();
  if (!(VERIFICATION_LEVELS as readonly string[]).includes(word)) {
    return { error: `"${m[1]}" isn't a verification level. Use one of: ${VERIFICATION_LEVELS.join(', ')}.` };
  }
  const note = m[2]?.trim();
  return { level: word as Verification, ...(note && { note: note.slice(0, 500) }) };
}

/** Set one key in a report.md's front matter (after `after`, if it has to be added), keeping everything else. */
export function setFrontMatter(text: string, key: string, value: string, after?: string): string {
  const m = text.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)([\s\S]*)$/);
  if (!m) throw new Error("report.md doesn't start with front matter");
  const lines = m[2]!.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  const row = `${key}: ${value}`;
  if (i >= 0) lines[i] = row;
  else {
    const j = after ? lines.findIndex((l) => l.startsWith(`${after}:`)) : -1;
    if (j >= 0) lines.splice(j + 1, 0, row);
    else lines.push(row);
  }
  return `${m[1]}${lines.join('\n')}${m[3]}${m[4]}`;
}

/** Set `verification:` (and optionally `verification_note:`) in a report.md's front matter, keeping everything else. */
export function setVerification(text: string, cmd: VerifyCommand): string {
  const out = setFrontMatter(text, 'verification', cmd.level, 'submitted_by');
  return cmd.note ? setFrontMatter(out, 'verification_note', JSON.stringify(cmd.note), 'verification') : out;
}

const PLACEHOLDERS = [TODO_DESCRIPTION, TODO_ACCOUNT.split('\n')[0]!].map((t) => t.replace(/^TODO:\s*/, '').replace(/\.$/, ''));

/**
 * Reasons a report.md can't be published yet: the checks that most often fail once `verification`
 * leaves "pending". CI runs the full validator afterwards; this just stops `/verify` from committing
 * something that is bound to fail.
 */
export function publishBlockers(text: string): string[] {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return ["it doesn't start with front matter"];
  let front: { findings?: { hazard?: string; photos?: unknown[] }[]; draft?: boolean };
  try {
    front = (parseYaml(m[1]!) ?? {}) as typeof front;
  } catch (e) {
    return [`the front matter isn't valid YAML (${(e as Error).message.split('\n')[0]})`];
  }
  const out: string[] = [];
  if (front.draft) out.push('it is marked `draft: true`');
  for (const f of front.findings ?? []) {
    if (!f.photos?.length) out.push(`the "${f.hazard}" finding has no photos`);
  }
  if (/\bTODO\b/.test(text) || PLACEHOLDERS.some((p) => text.includes(p))) out.push('it still has TODO or example text to replace');
  if (!m[2]!.trim()) out.push('the account (the text under the front matter) is empty');
  return out;
}
