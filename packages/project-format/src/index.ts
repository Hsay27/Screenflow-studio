import { EDIT_SCHEMA_VERSION, ProjectEditV2Schema, migrateEditV1, type ProjectEdit } from './edit';
import { EVENTS_SCHEMA_VERSION, ProjectEventsV1Schema, type ProjectEventsV1 } from './events';
import { MANIFEST_SCHEMA_VERSION, ProjectManifestSchema, type ProjectManifest } from './manifest';
import { parseVersioned, type MigrationPlan, type ParseResult } from './migrate';

export * from './manifest';
export * from './events';
export * from './edit';
export * from './migrate';

export const manifestPlan: MigrationPlan<ProjectManifest> = {
  latestVersion: MANIFEST_SCHEMA_VERSION,
  migrations: {},
  schema: ProjectManifestSchema,
};

export const eventsPlan: MigrationPlan<ProjectEventsV1> = {
  latestVersion: EVENTS_SCHEMA_VERSION,
  migrations: {},
  schema: ProjectEventsV1Schema,
};

export const editPlan: MigrationPlan<ProjectEdit> = {
  latestVersion: EDIT_SCHEMA_VERSION,
  migrations: { 1: migrateEditV1 },
  schema: ProjectEditV2Schema,
};

export const parseManifest = (input: unknown): ParseResult<ProjectManifest> =>
  parseVersioned(input, manifestPlan);
export const parseEvents = (input: unknown): ParseResult<ProjectEventsV1> =>
  parseVersioned(input, eventsPlan);
export const parseEdit = (input: unknown): ParseResult<ProjectEdit> =>
  parseVersioned(input, editPlan);

/** Media files referenced by a manifest (for import validation / missing-media checks). */
export function referencedFiles(manifest: ProjectManifest): string[] {
  const files = manifest.tracks.map((t) => t.file);
  for (const f of [manifest.files.thumbnail, manifest.files.events, manifest.files.edit]) {
    if (f) files.push(f);
  }
  return files;
}
