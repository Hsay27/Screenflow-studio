import type { z } from 'zod';

/**
 * Generic, ordered schema migration runner. Each migration upgrades a raw
 * object from version N to N+1. Documents newer than the latest known version
 * are rejected rather than guessed at.
 */
export type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;

export interface MigrationPlan<T> {
  latestVersion: number;
  /** migrations[n] upgrades version n → n+1 */
  migrations: Readonly<Record<number, Migration>>;
  schema: z.ZodType<T>;
}

export type ParseResult<T> =
  | { ok: true; value: T; migratedFrom: number | null }
  | {
      ok: false;
      error: 'invalid-json' | 'not-an-object' | 'unsupported-version' | 'invalid';
      message: string;
    };

export function parseVersioned<T>(input: unknown, plan: MigrationPlan<T>): ParseResult<T> {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch (e) {
      return { ok: false, error: 'invalid-json', message: `Invalid JSON: ${(e as Error).message}` };
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'not-an-object', message: 'Expected a JSON object' };
  }
  let doc = raw as Record<string, unknown>;
  const version = doc.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    return { ok: false, error: 'invalid', message: 'Missing or invalid "schemaVersion"' };
  }
  if (version > plan.latestVersion) {
    return {
      ok: false,
      error: 'unsupported-version',
      message: `Schema version ${version} is newer than this app supports (${plan.latestVersion}). Please update ScreenFlow Studio.`,
    };
  }
  for (let v = version; v < plan.latestVersion; v++) {
    const migrate = plan.migrations[v];
    if (!migrate) {
      return {
        ok: false,
        error: 'unsupported-version',
        message: `No migration from schema version ${v}`,
      };
    }
    doc = { ...migrate(doc), schemaVersion: v + 1 };
  }
  const parsed = plan.schema.safeParse(doc);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: 'invalid', message: issues };
  }
  return {
    ok: true,
    value: parsed.data,
    migratedFrom: version === plan.latestVersion ? null : version,
  };
}
