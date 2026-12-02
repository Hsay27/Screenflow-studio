'use client';
/**
 * Bridge tools that work WITHOUT an open project: list projects, open one,
 * and create one from local files an agent asked to import. Together with the
 * editing tools they let an agent run the whole flow (import → edit → export)
 * with nobody clicking in the UI.
 */
import { MANIFEST_FILE } from '@screenflow/project-format';
import { toolByName } from '../ai/tool-defs';
import { editor, flushSave } from '../editor/state';
import { videoFileAsProject } from '../import-project';
import { requestPersistence } from '../storage/opfs';
import { getProject, importProject, listProjects, renameProject } from '../storage/projects';

export interface AppToolOutcome {
  content: string;
  isError: boolean;
  summary: string;
}

export interface AppToolEnv {
  /** Client-side navigation (keeps the bridge connection alive). */
  navigate(href: string): void;
  /** Id of the project the editor page is showing, if any. */
  openProjectId(): string | null;
}

const fail = (content: string, summary: string): AppToolOutcome => ({
  content,
  isError: true,
  summary,
});

/** Pull one granted local file through the same-origin relay endpoint. */
async function fetchGranted(name: string, grant: string): Promise<File> {
  const res = await fetch(`/api/agent-bridge/file?grant=${grant}`, { cache: 'no-store' });
  if (!res.ok)
    throw new Error(
      res.status === 404 ? `The import link for ${name} expired` : `Could not read ${name}`,
    );
  const blob = await res.blob();
  return new File([blob], name, { type: res.headers.get('content-type') ?? '' });
}

export async function runAppTool(
  name: string,
  rawInput: unknown,
  env: AppToolEnv,
): Promise<AppToolOutcome> {
  const def = toolByName(name);
  if (!def || def.kind !== 'app') return fail(`Unknown tool "${name}".`, `unknown tool ${name}`);
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return fail(
      `Invalid input for ${name}: ${i ? `${i.path.join('.')}: ${i.message}` : 'unknown'}`,
      `invalid input for ${name}`,
    );
  }
  const input = parsed.data as Record<string, unknown>;

  try {
    switch (name) {
      case 'list_projects': {
        const open = env.openProjectId();
        const projects = (await listProjects()).map((p) => ({
          id: p.id,
          name: p.name,
          durationMs: Math.round(p.durationMs),
          clicks: p.events?.clicks.filter((c) => c.phase === 'down').length ?? 0,
          updatedAt: p.updatedAt,
          open: p.id === open,
        }));
        return {
          content: JSON.stringify({
            page: open ? 'editor' : 'dashboard',
            openProjectId: open,
            projects,
          }),
          isError: false,
          summary: `${projects.length} project(s)`,
        };
      }
      case 'open_project': {
        const id = String(input.id);
        const p = await getProject(id);
        if (!p) return fail(`No project with id ${id}. Call list_projects.`, 'project not found');
        if (env.openProjectId() !== id) {
          await flushSave();
          env.navigate(`/editor/${id}`);
        }
        return {
          content: JSON.stringify({ id, name: p.name, durationMs: Math.round(p.durationMs) }),
          isError: false,
          summary: `opening ${p.name}`,
        };
      }
      case 'import_project': {
        const refs = input.files as { name: string; grant: string }[];
        await requestPersistence();
        let files: Map<string, File>;
        if (input.kind === 'video') {
          const ref = refs[0]!;
          files = await videoFileAsProject(await fetchGranted(ref.name, ref.grant));
        } else {
          files = new Map();
          for (const ref of refs) files.set(ref.name, await fetchGranted(ref.name, ref.grant));
          if (!files.has(MANIFEST_FILE))
            return fail(`The folder has no ${MANIFEST_FILE}.`, 'not a project folder');
        }
        let rec = await importProject(files);
        if (input.name) {
          await renameProject(rec.id, String(input.name));
          rec = (await getProject(rec.id)) ?? rec;
        }
        if (input.open !== false) {
          if (editor.getState().project) await flushSave();
          env.navigate(`/editor/${rec.id}`);
        }
        return {
          content: JSON.stringify({
            id: rec.id,
            name: rec.name,
            durationMs: Math.round(rec.durationMs),
            size: rec.manifest.source.captureSize,
            clicks: rec.events?.clicks.filter((c) => c.phase === 'down').length ?? 0,
            opened: input.open !== false,
          }),
          isError: false,
          summary: `imported ${rec.name}`,
        };
      }
    }
    return fail(`Tool ${name} is not implemented.`, `${name} not implemented`);
  } catch (e) {
    return fail(`${name} failed: ${(e as Error).message}`, `${name} failed`);
  }
}
