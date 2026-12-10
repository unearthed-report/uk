/**
 * What a pull request changes: evidence data (reports, listings, products, sellers, corrections)
 * or everything else (the site, the API Worker, tooling, and the hazard, marketplace and
 * regulation lists that the code depends on). A pull request may do one or the other, not both,
 * so data can be reviewed and merged on its own. Website submission branches, and every pull request
 * the submission App opens (submissions, listing checks, photo moves), may only change data: that
 * App merges its own listing checks and photo moves, so this check is what keeps it to data.
 *
 * Plain TypeScript with no imports, so CI runs it with Node's built-in type stripping.
 */

const DATA_RECORD = /^data\/(?:reports|listings|products|sellers|responses)\/|^data\/corrections\.yaml$/;

export const isDataRecord = (path: string) => DATA_RECORD.test(path);

export interface Scope {
  kind: 'data' | 'code' | 'mixed' | 'empty';
  data: string[];
  code: string[];
  problems: string[];
}

/** `author`: who opened the pull request; `botLogin`: the submission App's user ("<slug>[bot]"). */
export function prScope(files: string[], headRef: string, author = '', botLogin = ''): Scope {
  const data = files.filter(isDataRecord);
  const code = files.filter((f) => !isDataRecord(f));
  const kind = !files.length ? 'empty' : data.length && code.length ? 'mixed' : data.length ? 'data' : 'code';
  const list = (fs: string[]) => fs.slice(0, 8).map((f) => `\`${f}\``).join(', ') + (fs.length > 8 ? ` and ${fs.length - 8} more` : '');
  const problems: string[] = [];
  // A space, a hidden or non-ASCII character (GitHub's website can leave a U+200E in a typed name),
  // or a name git had to quote. Every file in the repository goes without.
  const odd = files.filter((f) => /[^\x21-\x7e]/.test(f) || f.startsWith('"'));
  if (odd.length) {
    problems.push(
      `${odd.map((f) => `\`${JSON.stringify(f).slice(1, -1).replace(/[^\x21-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)}\``).join(', ')} ` +
        `${odd.length === 1 ? 'has' : 'have'} a space or a hidden character in the name. Rename ${odd.length === 1 ? 'it' : 'them'}: delete and add again, typing the name rather than pasting it.`,
    );
    return { kind, data, code, problems };
  }
  if (headRef.startsWith('submission/') && code.length) {
    problems.push(`Website submission branches may only change evidence data, but this one also changes ${list(code)}.`);
  } else if (botLogin && author === botLogin && code.length) {
    problems.push(`Pull requests from the submission App may only change evidence data, but this one also changes ${list(code)}.`);
  } else if (kind === 'mixed') {
    problems.push(
      `This pull request changes both evidence data (${list(data)}) and the site, API or tooling (${list(code)}). ` +
        'Please split it into two pull requests, so the data can be reviewed and merged on its own.',
    );
  }
  return { kind, data, code, problems };
}
