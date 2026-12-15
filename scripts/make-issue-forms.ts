/** npm run forms: regenerate .github/ISSUE_TEMPLATE/*.yml from data/. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../src/lib/fs-data.ts';
import { validateData } from './lib/validate-data.ts';
import { issueForms } from './lib/issue-forms.ts';

const { parsed } = await validateData(resolveDataDir(), { checkPhotos: false });
const dir = path.resolve('.github/ISSUE_TEMPLATE');
fs.mkdirSync(dir, { recursive: true });
for (const [name, content] of Object.entries(issueForms(parsed.marketplaces, parsed.hazards, parsed.categories))) {
  fs.writeFileSync(path.join(dir, name), content);
  console.log(`wrote .github/ISSUE_TEMPLATE/${name}`);
}
