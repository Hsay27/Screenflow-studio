/**
 * An animated episode edited in ScreenFlow Studio through its MCP server
 * (apps/web/mcp/screenflow-mcp.mjs, the same tools sf-cli and Claude Code use),
 * so the result is an ordinary project you can keep editing by hand.
 *
 *   const r = await editEpisode('clips/edit-plan.json', { name, brand, exportName })
 *
 * Steps (every editing step is a validated edit operation, staged, then
 * applied as one undoable change):
 *   1. transitions: FFmpeg makes a short clip for each join (media.mjs)
 *   2. import the first scene as the project, then the others and the
 *      transitions as added clips; mark their sound as speech (music ducks)
 *   3. animation settings: no automatic zoom, no cursor effects, no
 *      edit sound effects, full-frame (no padding, corners or shadow)
 *   4. title card and end card (channel branding, optional logo),
 *      a channel watermark on the scenes
 *   5. the cut list in story order, trimmed around the transitions
 *   6. captions with the measured word timings, karaoke style
 *   7. music with fades, ducking under speech; fade in and out
 *   8. check the draft, preview frames, apply (full control) or propose
 *   9. export, save to the videos folder, validate the file
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrand, makeTransition, probe } from './media.mjs';
import { captionsFor, expectedLines, layout, planTransitions } from './timeline.mjs';
import { validateExport } from './validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, '..', '..', '..');
const MCP_SERVER = join(REPO, 'apps', 'web', 'mcp', 'screenflow-mcp.mjs');
// The MCP SDK is a dependency of the web app (the same one sf-cli uses).
const req = createRequire(join(REPO, 'apps', 'web', 'package.json'));

/** An MCP client on the ScreenFlow server. bridgeInfo: another editor's bridge file (tests). */
export async function connect({ bridgeInfo } = {}) {
  const { Client } = req('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = req('@modelcontextprotocol/sdk/client/stdio.js');
  const env = { ...process.env, ...(bridgeInfo ? { SCREENFLOW_BRIDGE_INFO: bridgeInfo } : {}) };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_SERVER],
    env,
  });
  const client = new Client({ name: 'story-edit', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

/** A tool call that fails loudly; returns { text, images, json }. */
export async function call(client, name, args = {}, log) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 30 * 60_000 });
  const text = r.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
  const images = r.content.filter((c) => c.type === 'image');
  if (r.isError) throw new Error(`${name}: ${text}`);
  let json = null;
  try {
    json = JSON.parse(text.split('\n')[0]);
  } catch {
    json = null;
  }
  log?.(`   ${name}: ${text.replace(/\s+/g, ' ').slice(0, 110)}`);
  return { text, images, json };
}

/** The settings that make an animation an animation, not a screen recording. */
export const ANIMATION_SETTINGS = (brand, fps, aspect = '16:9') => [
  ['set_aspect_ratio', { aspect }],
  ['set_auto_zoom', { enabled: false }],
  [
    'set_cursor_effect',
    {
      cursor: {
        ripple: { enabled: false },
        highlight: { enabled: false },
        spotlight: { enabled: false },
        trail: { enabled: false },
        render: { enabled: false },
        scrollIndicator: false,
      },
    },
  ],
  ['set_sound_effects', { sfx: { enabled: false } }],
  [
    'set_frame',
    { frame: { padding: 0, radius: 0, shadow: 0, deviceFrame: 'none', fit: 'contain' } },
  ],
  ['set_background', { background: { kind: 'solid', color: brand.colors.background } }],
  [
    'set_audio_enhancement',
    { enhance: { voiceLeveling: false, noiseReduction: false, ducking: true, duckingDb: 12 } },
  ],
  ['set_output', { fps }],
  [
    'remember_preference',
    {
      key: 'project type',
      value: 'gaming animation: full-frame, no automatic zoom, no cursor effects',
    },
  ],
];

/** Draft settings that must hold for an animation project (from get_timeline). */
export function animationProblems(draft) {
  const out = [];
  if (draft.zoom?.autoEnabled) out.push('automatic zoom is on');
  const c = draft.cursor ?? {};
  for (const k of ['ripple', 'highlight', 'spotlight', 'trail', 'render'])
    if (c[k]?.enabled) out.push(`cursor ${k} is on`);
  if (draft.frame?.padding > 0) out.push(`frame padding ${draft.frame.padding}`);
  if (draft.frame?.radius > 0) out.push(`rounded corners ${draft.frame.radius}`);
  if (draft.audio?.sfx?.enabled) out.push('edit sound effects are on');
  if ((draft.zoom?.segments ?? []).length) out.push(`${draft.zoom.segments.length} zooms`);
  return out;
}

/** Size of the exported file for a format ('long' | 'short') and an editor resolution. */
export function exportSize(kind, resolution) {
  const short = resolution === '1080p' ? 1080 : 720;
  const long = Math.round((short * 16) / 9);
  return kind === 'short' ? { width: short, height: long } : { width: long, height: short };
}

/**
 * Edit one episode or one Short. opts: { name, brand (object or file), exportName,
 * bridgeInfo, resolution ('720p' | '1080p'), fps (export frame rate; default the
 * plan's), kind ('long' | 'short'; default from the plan), hook (a Short's
 * opening headline), work (folder for transitions and previews), export
 * (default true), log }.
 *
 * A Short (9:16) opens straight on its first moment: no title card, a hook
 * headline for its first seconds, big word-by-word captions, quieter music,
 * no fade in, a line pointing to the full episode at the end.
 */
export async function editEpisode(planFile, opts = {}) {
  const log = opts.log ?? (() => {});
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  const brand = loadBrand(opts.brand ?? undefined);
  const work = opts.work ?? join(dirname(planFile), 'edit');
  mkdirSync(work, { recursive: true });
  const resolution = opts.resolution ?? '720p';
  const fps =
    opts.fps ?? ([24, 25, 30, 60].includes(Math.round(plan.fps)) ? Math.round(plan.fps) : 24);
  const kind = opts.kind ?? (plan.kind === 'short' || plan.aspect === '9:16' ? 'short' : 'long');
  const short = kind === 'short';
  const report = { plan: planFile, kind, steps: [] };
  const step = (s) => {
    report.steps.push(s);
    log(`-- ${s}`);
  };

  // 1. transitions (FFmpeg): the editor has only intro/outro fades.
  const scenes = plan.scenes.map((s) => ({ ...s, seconds: probe(s.file).seconds }));
  const transitions = planTransitions(scenes);
  for (const t of transitions) {
    if (t.seconds <= 0) continue;
    const made = makeTransition(
      scenes[t.into - 1].file,
      scenes[t.into].file,
      t.kind,
      t.seconds,
      join(work, `transition-${t.into}.mp4`),
    );
    t.file = made.file;
  }
  step(
    `transitions: ${transitions.map((t) => `${t.kind}${t.seconds ? ` ${t.seconds}s` : ''}${t.reason ? ` (${t.reason})` : ''}`).join(', ') || 'one scene'}`,
  );

  const client = await connect({ bridgeInfo: opts.bridgeInfo });
  try {
    const status = await call(client, 'screenflow_status', {}, log);
    if (!/Connected to ScreenFlow Studio/.test(status.text))
      throw new Error(`the editor is not connected: ${status.text}`);
    const fullControl = /Full control is ON/.test(status.text);
    report.fullControl = fullControl;

    // 2. the first scene becomes the project; the rest are added clips.
    const name = opts.name ?? `${plan.title}${plan.episode ? ` · episode ${plan.episode}` : ''}`;
    const project = await call(client, 'import_video_file', { path: scenes[0].file, name }, log);
    report.projectId = project.json?.id ?? null;
    const sources = [{ start: 0, ms: project.json?.durationMs ?? scenes[0].seconds * 1000 }];
    const tSources = [];
    for (let k = 1; k < scenes.length; k++) {
      const t = transitions.find((x) => x.into === k);
      if (t?.file) {
        const r = await call(client, 'add_clip_from_file', { path: t.file, at: 'end' }, log);
        tSources[k] = {
          id: r.json.id,
          start: r.json.sourceStart,
          ms: r.json.sourceEnd - r.json.sourceStart,
        };
        await call(client, 'update_source', {
          id: r.json.id,
          patch: { ducksMusic: true, name: `transition into ${scenes[k].title}` },
        });
      }
      const r = await call(client, 'add_clip_from_file', { path: scenes[k].file, at: 'end' }, log);
      sources[k] = {
        id: r.json.id,
        start: r.json.sourceStart,
        ms: r.json.sourceEnd - r.json.sourceStart,
      };
      await call(client, 'update_source', {
        id: r.json.id,
        patch: { ducksMusic: true, name: scenes[k].title },
      });
    }
    // The editor's measured lengths are the truth for trimming.
    scenes.forEach((s, k) => (s.seconds = Math.min(s.seconds, sources[k].ms / 1000)));
    step(
      `imported ${scenes.length} scenes and ${tSources.filter(Boolean).length} transitions (project ${report.projectId})`,
    );

    // 3. an animation, not a screen recording
    for (const [tool, args] of ANIMATION_SETTINGS(brand, fps, short ? '9:16' : '16:9'))
      await call(client, tool, args);
    step('animation settings: no automatic zoom, no cursor effects, no edit sounds, full frame');

    // 4. titles and branding (a Short has none: it opens on its moment)
    let titleSrc = null;
    let endSrc = null;
    if (!short) {
      const episodeLine = [
        brand.channel,
        plan.series,
        plan.episode ? `Episode ${plan.episode}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const title = await call(
        client,
        'add_scene',
        {
          at: 'start',
          duration_ms: Math.round(brand.titleSeconds * 1000),
          color: brand.colors.background,
          title: plan.title,
          subtitle: episodeLine,
        },
        log,
      );
      const end = await call(
        client,
        'add_scene',
        {
          at: 'end',
          duration_ms: Math.round(brand.endSeconds * 1000),
          color: brand.colors.background,
          title: brand.endCard.title,
          subtitle: `${brand.endCard.subtitle} · ${brand.channel}`,
        },
        log,
      );
      titleSrc = {
        start: title.json.sourceStart,
        ms: title.json.sourceEnd - title.json.sourceStart,
      };
      endSrc = { start: end.json.sourceStart, ms: end.json.sourceEnd - end.json.sourceStart };
      if (brand.logo) {
        for (const card of [titleSrc, endSrc])
          await call(client, 'import_media_file', {
            path: brand.logo,
            as: 'card',
            at_ms: card.start + 250,
            duration_ms: Math.max(500, card.ms - 400),
            frame: 'none',
          });
        // Above the title text, small, popping in.
        const images = JSON.parse((await call(client, 'get_timeline', {})).text).draft.images ?? [];
        for (const img of images.slice(-2))
          await call(client, 'update_image_card', {
            id: img.id,
            patch: { x: 0.5, y: 0.24, size: 0.22, anim: 'pop', rotate: 0 },
          });
      }
      step(`title card "${plan.title}" (${episodeLine}), end card${brand.logo ? ', logo' : ''}`);
    }

    // 5. the cut: story order, scenes trimmed around their transitions
    const src = {
      scenes: sources.map((s) => s.start),
      transitions: tSources.map((s) => s?.start ?? null),
      title: titleSrc,
      end: endSrc,
    };
    const lay = layout(scenes, transitions, src);
    await call(client, 'set_clips', { clips: lay.clips }, log);
    // The finished timeline, for chapters and caption files (output seconds).
    report.timeline = lay.parts.map((x) => ({
      kind: x.kind,
      scene: x.scene != null ? scenes[x.scene].id : null,
      title: x.kind === 'scene' ? scenes[x.scene].title : null,
      start: +(x.outStart / 1000).toFixed(3),
      seconds: +(x.ms / 1000).toFixed(3),
    }));
    report.captionsOut = scenes.flatMap((s, k) =>
      s.captions.map((c) => ({
        speaker: c.name ?? null,
        start: +(lay.toOutput(k, c.start) / 1000).toFixed(3),
        end: +(lay.toOutput(k, c.end) / 1000).toFixed(3),
        text: c.words.map((w) => w.text).join(' '),
      })),
    );
    report.outputSeconds = +(lay.outputMs / 1000).toFixed(3);
    step(
      `cut list: ${lay.parts.map((p) => p.kind + (p.scene != null ? p.scene + 1 : '')).join(' → ')} (${(lay.outputMs / 1000).toFixed(2)} s)`,
    );

    // 6. captions with measured words
    const captions = captionsFor(scenes, src, { names: !short });
    if (captions.length) {
      await call(client, 'add_captions', { captions, replace: true }, log);
      await call(client, 'set_caption_style', {
        style: short
          ? {
              enabled: true,
              preset: 'bold-pop',
              maxWords: 3,
              uppercase: true,
              fontSize: brand.shorts.captionSize,
              position: 'bottom',
              highlightColor: brand.colors.accent,
              color: brand.colors.text,
            }
          : {
              enabled: true,
              preset: brand.captions.preset,
              fontSize: brand.captions.fontSize,
              position: brand.captions.position,
              highlightColor: brand.colors.accent,
              color: brand.colors.text,
            },
      });
    }
    // The channel name in a corner of every scene (only where scenes play).
    if (brand.watermark)
      for (const p of lay.parts.filter((x) => x.kind === 'scene')) {
        const s = lay.clips[lay.parts.indexOf(p)];
        await call(client, 'add_text', {
          text: {
            start: s.start,
            end: s.end,
            text: brand.channel,
            x: short ? 0.5 : 0.9,
            y: short ? 0.05 : 0.07,
            fontSize: short ? 30 : 24,
            color: '#ffffff',
            weight: 600,
            animIn: 'none',
            animOut: 'none',
          },
        });
      }
    if (short) {
      // The hook over the opening seconds, and where to find the full story at the end.
      const first = lay.clips[lay.parts.findIndex((x) => x.kind === 'scene')];
      const lastPart = lay.parts.filter((x) => x.kind === 'scene').at(-1);
      const last = lay.clips[lay.parts.indexOf(lastPart)];
      const hook = (opts.hook ?? plan.hook ?? '').trim();
      if (hook)
        await call(client, 'add_text', {
          text: {
            start: first.start,
            end: Math.min(first.end, first.start + Math.round(brand.shorts.hookSeconds * 1000)),
            text: hook.toUpperCase(),
            x: 0.5,
            y: 0.17,
            fontSize: 58,
            color: '#111111',
            background: brand.colors.accent,
            weight: 800,
            animIn: 'pop',
            animOut: 'fade',
          },
        });
      if (brand.shorts.endText && last.end - last.start > 4000)
        await call(client, 'add_text', {
          text: {
            start: last.end - 2200,
            end: last.end,
            text: brand.shorts.endText,
            x: 0.5,
            y: 0.17,
            fontSize: 40,
            color: '#ffffff',
            background: '#000000',
            weight: 700,
            animIn: 'slide-up',
            animOut: 'none',
          },
        });
      report.hook = hook || null;
    }
    step(
      `captions: ${captions.length} with word timings; watermark ${brand.watermark ? 'on' : 'off'}${short && report.hook ? `; hook "${report.hook}"` : ''}`,
    );

    // 7. music and fades
    if (plan.music?.file) {
      await call(client, 'import_media_file', { path: plan.music.file, as: 'music' }, log);
      await call(client, 'set_audio_volume', {
        track: 'music',
        settings: {
          volume: short ? brand.shorts.musicVolume : brand.music.volume,
          fadeInMs: brand.music.fadeInMs,
          fadeOutMs: brand.music.fadeOutMs,
        },
      });
    }
    await call(client, 'apply_transition', {
      // A Short opens on its first frame; long-form fades in.
      transitions: short
        ? { intro: 'none', outro: 'fade', durationMs: 400 }
        : { intro: 'fade', outro: 'fade', durationMs: 700 },
    });
    step(
      `music ${plan.music ? `${plan.music.id} at ${brand.music.volume}, ducking under speech` : 'none'}; fade in and out`,
    );

    // 8. check the draft, preview, apply or propose
    const tl = await call(client, 'get_timeline', {});
    const draft = JSON.parse(tl.text).draft;
    const problems = animationProblems(draft);
    if (Math.abs(draft.outputDurationMs - lay.outputMs) > 50)
      problems.push(`the timeline lasts ${draft.outputDurationMs} ms, expected ${lay.outputMs} ms`);
    if (draft.captions?.length !== captions.length)
      problems.push(
        `${draft.captions?.length ?? 0} captions on the timeline, expected ${captions.length}`,
      );
    if (problems.length) throw new Error(`the draft is not right: ${problems.join('; ')}`);
    report.draft = {
      outputMs: draft.outputDurationMs,
      clips: draft.clips.length,
      captions: draft.captions.length,
    };
    // One composited frame from the middle of every piece: title, scenes, transitions, end card.
    const previewAt = lay.parts.map((p) => Math.round(p.outStart + p.ms / 2));
    const previews = [];
    for (let i = 0; i < previewAt.length; i += 4) {
      const r = await call(client, 'preview_edits', { timestamps_ms: previewAt.slice(i, i + 4) });
      r.images.forEach((img, j) => {
        const f = join(
          work,
          `preview-${String(i + j + 1).padStart(2, '0')}-${previewAt[i + j]}ms.jpg`,
        );
        writeFileSync(f, Buffer.from(img.data, 'base64'));
        previews.push(f);
      });
    }
    report.previews = previews;
    step(`draft checked; ${previews.length} preview frames in ${work}`);
    const summary = short
      ? `Short "${opts.name ?? plan.title}": ${scenes.length} part${scenes.length === 1 ? '' : 's'}, hook, captions, music`
      : `Animated episode "${plan.title}": ${scenes.length} scenes, transitions, titles, captions, music`;
    if (!fullControl) {
      await call(client, 'propose_staged_edits', { summary });
      step(
        'full control is off: the edit is proposed in the editor for you to apply; nothing exported',
      );
      report.proposed = true;
      return report;
    }
    await call(client, 'apply_staged_edits', { summary }, log);
    step('applied as one undoable change (edit it by hand any time)');
    if (opts.export === false) return report;

    // 9. export, save, validate
    const rendered = await call(
      client,
      'render_video',
      { format: 'mp4', resolution, fps, quality: 'high' },
      log,
    );
    report.render = rendered.text.slice(0, 600);
    const fileName = opts.exportName ?? `${plan.id}.mp4`;
    const saved = await call(client, 'save_export_to_disk', { file_name: fileName }, log);
    const path = /([A-Za-z]:\\[^\n"]+\.mp4|\/[^\n"]+\.mp4)/.exec(saved.text)?.[1];
    if (!path) throw new Error(`save_export_to_disk did not say where: ${saved.text}`);
    report.saved = path;
    step(`saved ${path}`);
    const size = exportSize(kind, resolution);
    // A moment of speech in each scene, to check that its caption is drawn.
    const speechAt = scenes.flatMap((s, k) =>
      s.captions.slice(0, 1).map((c) => {
        const w = c.words[Math.floor(c.words.length / 2)];
        return { scene: k, seconds: w.start, out: lay.toOutput(k, w.start) / 1000 + 0.02 };
      }),
    );
    report.validation = validateExport(path, {
      ...size,
      fps,
      seconds: lay.outputMs / 1000,
      parts: lay.parts,
      scenes,
      lines: expectedLines(scenes, lay.toOutput),
      speechAt,
      // Portrait captions sit above the platform's buttons (compositor: 24 % up).
      captionBand: short ? [0.55, 0.8] : undefined,
    });
    step(
      `validation: ${report.validation.ok ? 'OK' : `FAILED (${report.validation.errors.map((e) => e.message).join('; ')})`}`,
    );
    return report;
  } finally {
    await Promise.race([client.close(), new Promise((r) => setTimeout(r, 2000))]);
  }
}
