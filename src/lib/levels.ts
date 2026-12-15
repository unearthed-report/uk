/**
 * Severity, verification and category labels, from data/severities.yaml, data/verification-levels.yaml
 * and data/categories.yaml.
 * Read once, synchronously, when the site is built, so src/lib/format.ts can keep plain lookup
 * tables for components. Node-only. (The dev server reads them at start: restart it after editing.)
 */
import { loadRawCollection, resolveDataDir } from './fs-data.ts';
import {
  CATEGORIES,
  SEVERITIES,
  VERIFICATION_LEVELS,
  categorySchema,
  severitySchema,
  verificationLevelSchema,
  type Category,
  type Severity,
  type Verification,
} from './schema.ts';

function load<T extends { id: string }>(name: 'severities' | 'verification-levels' | 'categories', parse: (v: unknown) => T, ids: readonly string[]): Map<string, T> {
  const { entries, issues } = loadRawCollection(resolveDataDir(), name);
  if (issues.length) throw new Error(`data/${name}.yaml: ${issues.map((i) => i.message).join('; ')} (run npm run validate)`);
  const byId = new Map(entries.map((e) => [e.id, parse(e.data)]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`data/${name}.yaml needs an entry for ${missing.join(', ')} (run npm run validate)`);
  return byId;
}

const severities = load('severities', (v) => severitySchema.parse(v), SEVERITIES);
const verification = load('verification-levels', (v) => verificationLevelSchema.parse(v), VERIFICATION_LEVELS);
const categories = load('categories', (v) => categorySchema.parse(v), CATEGORIES);

const table = <K extends string>(ids: readonly K[], get: (id: K) => string) => Object.fromEntries(ids.map((id) => [id, get(id)])) as Record<K, string>;

export const SEVERITY_LABEL = table<Severity>(SEVERITIES, (id) => severities.get(id)!.label);
export const SEVERITY_EXPLAINED = table<Severity>(SEVERITIES, (id) => severities.get(id)!.explained);
export const VERIFICATION_LABEL = table<Verification>(VERIFICATION_LEVELS, (id) => verification.get(id)!.label);
export const CATEGORY_LABEL = table<Category>(CATEGORIES, (id) => categories.get(id)!.label);
export const VERIFICATION_EXPLAINED = table<Verification>(VERIFICATION_LEVELS, (id) => verification.get(id)!.explained);

/** The levels a published report can have: "pending" reports are never on the live site. */
export const PUBLISHED_LEVELS = VERIFICATION_LEVELS.filter((v) => v !== 'pending');
