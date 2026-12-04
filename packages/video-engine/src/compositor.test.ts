import { describe, expect, it } from 'vitest';
import { createDefaultEdit, type ProjectEventsV1 } from '@screenflow/project-format';
import { applyOperations } from '@screenflow/edit-engine';
import {
  computeLayout,
  createRenderModel,
  fitRect,
  gradientPoints,
  mapScreenPoint,
  renderFrame,
  counterText,
  listReveal,
  timedWords,
  screenViewport,
  viewportAt,
  visibleRect,
  webcamRect,
  type Ctx2D,
} from './index';

/** Minimal recording 2D context — enough to exercise every drawing path. */
function mockCtx() {
  const calls: string[] = [];
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (s: string) => ({ width: s.length * 10 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient')
        return () => ({ addColorStop: () => {} });
      return (...args: unknown[]) => {
        calls.push(`${prop}(${args.length})`);
      };
    },
    set(target, prop: string, value) {
      target[prop] = value;
      return true;
    },
  };
  return { ctx: new Proxy({} as Record<string, unknown>, handler) as unknown as Ctx2D, calls };
}

const ctx = { durationMs: 10_000, sourceWidth: 1600, sourceHeight: 1000 };

describe('layout', () => {
  it('fits preserving aspect ratio (no stretching) and aligns', () => {
    expect(fitRect(1600, 1000, { x: 0, y: 0, w: 1000, h: 1000 })).toEqual({
      x: 0,
      y: 187.5,
      w: 1000,
      h: 625,
    });
    expect(fitRect(1600, 1000, { x: 0, y: 0, w: 1000, h: 1000 }, 0, -1).y).toBe(0);
  });

  it('applies padding relative to the shorter side', () => {
    const e = createDefaultEdit();
    e.frame.padding = 0.1;
    const l = computeLayout(1920, 1080, 1600, 1000, e);
    expect(l.content.y).toBeGreaterThanOrEqual(108 - 0.01);
    expect(l.content.w / l.content.h).toBeCloseTo(1.6);
  });

  it('computes CSS-like gradient endpoints', () => {
    expect(gradientPoints(100, 100, 90)).toMatchObject({ x0: 0, x1: 100 });
    const p = gradientPoints(100, 100, 180);
    expect(p.y0).toBeCloseTo(0);
    expect(p.y1).toBeCloseTo(100);
  });

  it('maps screen points through the zoom viewport', () => {
    const content = { x: 100, y: 100, w: 800, h: 500 };
    expect(
      mapScreenPoint({ x: 0.5, y: 0.5 }, { scale: 1, center: { x: 0.5, y: 0.5 } }, content),
    ).toEqual({ x: 500, y: 350 });
    const zoomed = mapScreenPoint(
      { x: 0.5, y: 0.5 },
      { scale: 2, center: { x: 0.5, y: 0.5 } },
      content,
    );
    expect(zoomed).toEqual({ x: 500, y: 350 });
    const off = mapScreenPoint(
      { x: 0.75, y: 0.5 },
      { scale: 2, center: { x: 0.5, y: 0.5 } },
      content,
    );
    expect(off.x).toBe(900);
  });

  it('keeps the webcam inside the frame', () => {
    const e = createDefaultEdit();
    e.webcam.x = 1;
    e.webcam.y = 1;
    const r = webcamRect(1920, 1080, e, 1280, 720);
    expect(r.x + r.w).toBeLessThanOrEqual(1920 + 1e-6);
    expect(r.y + r.h).toBeLessThanOrEqual(1080 + 1e-6);
  });
});

describe('renderFrame', () => {
  const events: ProjectEventsV1 = {
    schemaVersion: 1,
    pointer: [
      [0, 0.2, 0.2],
      [3000, 0.6, 0.5],
    ],
    clicks: [{ t: 2000, x: 0.6, y: 0.5, button: 'left', phase: 'down', clickCount: 1 }],
    scroll: [{ t: 2100, x: 0.6, y: 0.5, deltaX: 0, deltaY: 3 }],
    geometry: [],
  };

  it('renders every feature without throwing and zooms at clicks', () => {
    const e = applyOperations(
      createDefaultEdit(new Date(), 10_000),
      [
        { op: 'set_auto_zoom', enabled: true },
        {
          op: 'set_cursor_effect',
          cursor: {
            highlight: { enabled: true },
            spotlight: { enabled: true },
            trail: { enabled: true },
          },
        },
        {
          op: 'add_text',
          text: { start: 1000, end: 4000, text: 'Hello world', kind: 'step', step: 1 },
        },
        { op: 'add_captions', captions: [{ start: 0, end: 5000, text: 'Caption' }] },
        { op: 'add_blur', blur: { start: 0, end: 5000, x: 0.1, y: 0.1, w: 0.2, h: 0.2 } },
        {
          op: 'add_zoom',
          zoom: {
            start: 5000,
            end: 7000,
            type: 'spotlight',
            region: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
          },
        },
        { op: 'set_frame', frame: { deviceFrame: 'browser' } },
        { op: 'apply_transition', transitions: { intro: 'fade', outro: 'fade' } },
      ],
      { ...ctx, clicks: events.clicks, pointer: events.pointer },
    );
    const model = createRenderModel(e, events, 10_000);
    expect(viewportAt(model, 2200).scale).toBeGreaterThan(1.3);
    expect(viewportAt(model, 9000).scale).toBe(1);
    const { ctx: c, calls } = mockCtx();
    // Node has no canvas: provide a fake OffscreenCanvas for the blur scratch buffer.
    (globalThis as Record<string, unknown>).OffscreenCanvas = class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return mockCtx().ctx;
      }
    };
    const fakeImg = {} as CanvasImageSource;
    for (const t of [0, 2100, 2200, 6000, 9900]) {
      renderFrame(
        c,
        1920,
        1080,
        t,
        t,
        {
          screen: fakeImg,
          screenWidth: 1600,
          screenHeight: 1000,
          webcam: fakeImg,
          webcamWidth: 640,
          webcamHeight: 480,
        },
        model,
      );
    }
    expect(calls.filter((x) => x.startsWith('drawImage')).length).toBeGreaterThan(5);
    expect(calls.some((x) => x.startsWith('fillText'))).toBe(true);
  });

  it('cover fit pans across the whole recording with zoom segments (9:16 Shorts)', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [
        { op: 'set_aspect_ratio', aspect: '9:16' },
        { op: 'set_frame', frame: { fit: 'cover', focusX: 0.5 } },
        { op: 'set_auto_zoom', enabled: false },
        // pure pan to the left pane, then a 1.5× zoom on the right pane (chained)
        {
          op: 'add_zoom',
          zoom: { start: 1000, end: 4000, scale: 1, x: 0.1, y: 0.5, inMs: 500, outMs: 500 },
        },
        {
          op: 'add_zoom',
          zoom: { start: 4000, end: 7000, scale: 1.5, x: 0.9, y: 0.4, inMs: 500, outMs: 500 },
        },
      ],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const model = createRenderModel(e, null, 10_000);
    const L = computeLayout(1080, 1920, 1920, 1080, e);
    const win = (t: number) => visibleRect(screenViewport(model, t, L));
    // at rest: the centred slice
    expect(win(0).x + win(0).width / 2).toBeCloseTo(0.5, 5);
    // panned fully to the left pane (window clamped at the left edge), same size
    expect(win(3000).x).toBeCloseTo(0, 5);
    expect(win(3000).width).toBeCloseTo(L.crop!.w, 5);
    // zoomed on the right pane: narrower window, right edge kept inside the frame
    const r = win(6000);
    expect(r.width).toBeCloseTo(L.crop!.w / 1.5, 5);
    expect(r.x + r.width).toBeLessThanOrEqual(1 + 1e-9);
    expect(r.x + r.width / 2).toBeGreaterThan(0.8);
    // mid-pan is in between (smooth, no jump)
    const mid = win(4250).x;
    expect(mid).toBeGreaterThan(win(3000).x);
    expect(mid).toBeLessThan(r.x);
    // back at rest after the last segment
    expect(win(9000).x + win(9000).width / 2).toBeCloseTo(0.5, 5);
  });

  it('cover fit fills a 9:16 frame from a 16:9 video, cropped around the focus point', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [
        { op: 'set_aspect_ratio', aspect: '9:16' },
        { op: 'set_frame', frame: { fit: 'cover', focusX: 0.3 } },
      ],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const L = computeLayout(1080, 1920, 1920, 1080, e);
    expect(L.content).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    expect(L.crop!.h).toBe(1);
    expect(L.crop!.w).toBeCloseTo(1080 / 1920 / (1920 / 1080), 5);
    expect(L.crop!.x + L.crop!.w / 2).toBeCloseTo(0.3, 5); // centered on the focus
    // A 2× zoom at the centre shows the middle half of the crop.
    const r = visibleRect({ scale: 2, center: { x: 0.5, y: 0.5 }, crop: L.crop });
    expect(r.width).toBeCloseTo(L.crop!.w / 2, 5);
    expect(r.height).toBeCloseTo(0.5, 5);
    // Focus near the edge is clamped inside the recording.
    const e2 = { ...e, frame: { ...e.frame, focusX: 0 } };
    expect(computeLayout(1080, 1920, 1920, 1080, e2).crop!.x).toBe(0);
  });

  it('spreads caption words over the caption by length, in order', () => {
    const w = timedWords('Stop scrolling right now', 1000, 3000);
    expect(w.map((x) => x.text)).toEqual(['Stop', 'scrolling', 'right', 'now']);
    expect(w[0]!.start).toBe(1000);
    expect(w.at(-1)!.end).toBeCloseTo(3000, 5);
    expect(w[1]!.end - w[1]!.start).toBeGreaterThan(w[0]!.end - w[0]!.start);
    // No marks: the most important-looking word is emphasized.
    expect(w.filter((x) => x.emphasis).map((x) => x.text)).toEqual(['scrolling']);
    // *marks* choose the emphasis (and are not shown).
    const m = timedWords('Your *hook* decides everything', 0, 2000);
    expect(m.map((x) => x.text)).toEqual(['Your', 'hook', 'decides', 'everything']);
    expect(m.filter((x) => x.emphasis).map((x) => x.text)).toEqual(['hook']);
    const two = timedWords('This is *the real secret* here', 0, 2000);
    expect(two.filter((x) => x.emphasis).map((x) => x.text)).toEqual(['the', 'real', 'secret']);
  });

  it('follows measured word timings when a caption has them', () => {
    const w = timedWords('Race you there!', 1000, 3000, [
      { start: 1000, end: 1300 },
      { start: 1300, end: 1450 },
      { start: 2100, end: 2900 },
    ]);
    expect(w.map((x) => [x.text, x.start])).toEqual([
      ['Race', 1000],
      ['you', 1300],
      ['there!', 2100],
    ]);
    // A word stays lit through a pause until the next word starts.
    expect(w[1]!.end).toBe(2100);
    expect(w[2]!.end).toBe(2900);
    // Timings that do not match the words are ignored (spread by length instead).
    const spread = timedWords('Race you there!', 1000, 3000, [{ start: 1000, end: 2000 }]);
    expect(spread[2]!.end).toBeCloseTo(3000, 5);
  });

  it('renders every caption preset without throwing', () => {
    const base = createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000);
    const fakeImg = {} as CanvasImageSource;
    for (const preset of ['classic', 'keyword', 'bold-pop', 'karaoke', 'minimal'] as const) {
      for (const position of ['top', 'middle', 'bottom'] as const) {
        const edit = applyOperations(
          base,
          [
            { op: 'set_aspect_ratio', aspect: '9:16' },
            {
              op: 'set_caption_style',
              style: { preset, position, uppercase: preset === 'bold-pop' },
            },
            {
              op: 'add_captions',
              captions: [{ start: 0, end: 4000, text: 'This one trick makes every reel better' }],
            },
          ],
          { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
        );
        const model = createRenderModel(edit, null, 10_000);
        const { ctx, calls } = mockCtx();
        renderFrame(
          ctx,
          1080,
          1920,
          1500,
          1500,
          { screen: fakeImg, screenWidth: 1920, screenHeight: 1080 },
          model,
        );
        expect(
          calls.some((x) => x.startsWith('fillText')),
          `${preset}/${position}`,
        ).toBe(true);
      }
    }
  });

  it('stacked webcam: recording on top, camera fills the bottom strip', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [
        { op: 'set_aspect_ratio', aspect: '9:16' },
        { op: 'set_webcam', webcam: { enabled: true, layout: 'stacked', size: 0.4 } },
      ],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const cam = webcamRect(1080, 1920, e, 1280, 720);
    expect(cam).toEqual({ x: 0, y: 1920 - 768, w: 1080, h: 768 });
    const L = computeLayout(1080, 1920, 1920, 1080, e);
    expect(L.outer.y + L.outer.h).toBeLessThanOrEqual(1920 - 768);
    // Overlay layout centres the recording in the full frame; stacked moves it up.
    const o = { ...e, webcam: { ...e.webcam, layout: 'overlay' as const } };
    expect(L.outer.y).toBeLessThan(computeLayout(1080, 1920, 1920, 1080, o).outer.y);
  });

  it('list overlay reveals items one by one with do and do-not marks', () => {
    const items = listReveal(
      '✓ Hook in 2 seconds\n✕ Hi guys, welcome back\nOne CTA\nOne CTA',
      1000,
      6000,
    );
    expect(items.map((i) => i.mark)).toEqual(['good', 'bad', 'num', 'num']);
    expect(items.map((i) => i.text)).toEqual([
      'Hook in 2 seconds',
      'Hi guys, welcome back',
      'One CTA',
      'One CTA',
    ]);
    expect(items.map((i) => i.num)).toEqual([0, 0, 1, 2]);
    expect(items[0]!.at).toBe(1000);
    expect(items[3]!.at).toBeGreaterThan(items[2]!.at);
    expect(items[3]!.at).toBeLessThan(6000);
  });

  it('counter counts up from → to, keeping the number style', () => {
    expect(counterText('2.4K → 3.7M views', 0)).toBe('2.4K views');
    expect(counterText('2.4K → 3.7M views', 1)).toBe('3.7M views');
    expect(counterText('1,121 -> 19,400,000', 1)).toBe('19,400,000');
    expect(counterText('100 to 1000 followers', 0.5)).toMatch(/^\d{3},?\d* followers$/);
    expect(counterText('not a counter', 0.5)).toBe('not a counter');
  });

  it('renders list and counter overlays without throwing', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [
        {
          op: 'add_text',
          text: {
            start: 0,
            end: 5000,
            kind: 'list',
            text: '✓ Do this\n✕ Not this\nThird',
            background: '#000000aa',
          },
        },
        {
          op: 'add_text',
          text: {
            start: 0,
            end: 5000,
            kind: 'counter',
            text: '1K → 1M views',
            background: '#16a34aee',
          },
        },
      ],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const model = createRenderModel(e, null, 10_000);
    const { ctx, calls } = mockCtx();
    renderFrame(
      ctx,
      1080,
      1920,
      3500,
      3500,
      { screen: {} as CanvasImageSource, screenWidth: 1920, screenHeight: 1080 },
      model,
    );
    expect(calls.filter((c) => c.startsWith('fillText')).length).toBeGreaterThan(4);
  });

  it('person segmentation: background, text behind the person, then the person cut-out', () => {
    (globalThis as Record<string, unknown>).OffscreenCanvas = class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return mockCtx().ctx;
      }
    };
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [
        { op: 'set_aspect_ratio', aspect: '9:16' },
        { op: 'set_frame', frame: { fit: 'cover' } },
        { op: 'set_person', person: { enabled: true, background: 'color', color: '#112233' } },
        { op: 'add_text', text: { start: 0, end: 5000, text: 'BEHIND', behindSubject: true } },
        { op: 'add_text', text: { start: 0, end: 5000, text: 'FRONT' } },
      ],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const model = createRenderModel(e, null, 10_000);
    const order: string[] = [];
    const { ctx } = mockCtx();
    const traced = new Proxy(ctx as unknown as Record<string, unknown>, {
      get(t, p: string) {
        const v = t[p];
        if (typeof v !== 'function') return v;
        return (...a: unknown[]) => {
          if (p === 'fillText') order.push(`text:${a[0]}`);
          if (p === 'drawImage' && a.length === 5) order.push('cutout');
          return (v as (...x: unknown[]) => unknown)(...a);
        };
      },
    }) as unknown as Ctx2D;
    const src = {
      screen: {} as CanvasImageSource,
      screenWidth: 1920,
      screenHeight: 1080,
      personMask: { width: 256, height: 144 } as unknown as CanvasImageSource,
    };
    renderFrame(traced, 1080, 1920, 1000, 1000, src, model);
    const iBehind = order.findIndex((x) => x === 'text:BEHIND');
    const iCut = order.indexOf('cutout', iBehind);
    const iFront = order.findIndex((x) => x === 'text:FRONT');
    expect(iBehind).toBeGreaterThanOrEqual(0);
    expect(iCut).toBeGreaterThan(iBehind);
    expect(iFront).toBeGreaterThan(iCut);
    // Without a matte (segmenter still loading) everything is drawn normally, once.
    const order2: string[] = [];
    const t2 = new Proxy(mockCtx().ctx as unknown as Record<string, unknown>, {
      get(t, p: string) {
        const v = t[p];
        if (typeof v !== 'function') return v;
        return (...a: unknown[]) => {
          if (p === 'fillText') order2.push(String(a[0]));
          return (v as (...x: unknown[]) => unknown)(...a);
        };
      },
    }) as unknown as Ctx2D;
    renderFrame(t2, 1080, 1920, 1000, 1000, { ...src, personMask: null }, model);
    expect(order2.filter((x) => x === 'BEHIND')).toHaveLength(1);
  });

  it('renders image cards in phone, browser and card frames', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      (['phone', 'browser', 'card', 'none'] as const).map((frame, i) => ({
        op: 'add_image' as const,
        image: { start: 0, end: 5000, assetId: 'a1', frame, x: 0.2 + i * 0.2 },
      })),
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    expect(e.images.map((x) => x.id)).toEqual(['img-1', 'img-2', 'img-3', 'img-4']);
    const model = createRenderModel(e, null, 10_000);
    const { ctx, calls } = mockCtx();
    const img = { img: {} as CanvasImageSource, w: 1170, h: 2532 };
    renderFrame(
      ctx,
      1920,
      1080,
      2000,
      2000,
      { screen: null, screenWidth: 0, screenHeight: 0, images: { a1: img } },
      model,
    );
    expect(calls.filter((c) => c === 'drawImage(5)').length).toBe(4);
    // Missing asset → skipped, not a crash.
    expect(() =>
      renderFrame(
        ctx,
        1920,
        1080,
        2000,
        2000,
        { screen: null, screenWidth: 0, screenHeight: 0 },
        model,
      ),
    ).not.toThrow();
  });

  it('paused preview (settle) shows a just-added text at full opacity; playback animates it in', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [{ op: 'add_text', text: { start: 2000, end: 5000, text: 'NEW', animIn: 'fade' } }],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const model = createRenderModel(e, null, 10_000);
    const alphaAtText = (settle: boolean) => {
      const { ctx } = mockCtx();
      let alpha = -1;
      const t = new Proxy(ctx as unknown as Record<string, unknown>, {
        get(target, p: string) {
          const v = target[p];
          if (p === 'fillText')
            return (...a: unknown[]) => {
              if (a[0] === 'NEW') alpha = target.globalAlpha as number;
            };
          return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
        },
      }) as unknown as Ctx2D;
      renderFrame(
        t,
        1920,
        1080,
        2000,
        2000,
        { screen: null, screenWidth: 0, screenHeight: 0 },
        model,
        { settle },
      );
      return alpha;
    };
    expect(alphaAtText(false)).toBe(0);
    expect(alphaAtText(true)).toBe(1);
  });

  it('source crop hides the browser bar: content keeps the cropped aspect and maps through the crop', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000),
      [{ op: 'set_frame', frame: { crop: { x: 0, y: 0.12, w: 1, h: 0.88 } } }],
      { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 },
    );
    const L = computeLayout(1920, 1080, 1920, 1080, e);
    expect(L.crop).toEqual({ x: 0, y: 0.12, w: 1, h: 0.88 });
    expect(L.content.w / L.content.h).toBeCloseTo(1920 / (1080 * 0.88), 3);
    // Full viewport shows exactly the cropped region.
    const r = visibleRect({ scale: 1, center: { x: 0.5, y: 0.5 }, crop: L.crop });
    expect(r.y).toBeCloseTo(0.12, 5);
    expect(r.height).toBeCloseTo(0.88, 5);
    // A later partial frame change keeps the crop.
    const e2 = applyOperations(e, [{ op: 'set_frame', frame: { padding: 0.05 } }], {
      durationMs: 10_000,
      sourceWidth: 1920,
      sourceHeight: 1080,
    });
    expect(e2.frame.crop.y).toBe(0.12);
  });

  it('draws a smooth synthetic cursor from pointer data when enabled', () => {
    const events = {
      schemaVersion: 1 as const,
      pointer: [
        [0, 0.5, 0.5],
        [500, 0.6, 0.55],
        [1000, 0.7, 0.6],
      ] as [number, number, number][],
      clicks: [
        { t: 1000, x: 0.7, y: 0.6, button: 'left' as const, phase: 'down' as const, clickCount: 1 },
      ],
      scroll: [],
      geometry: [],
    };
    const base = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 5000),
      [{ op: 'set_auto_zoom', enabled: false }],
      {
        durationMs: 5000,
        sourceWidth: 1920,
        sourceHeight: 1080,
      },
    );
    const run = (on: boolean) => {
      const e = {
        ...base,
        cursor: { ...base.cursor, render: { enabled: on, size: 1, style: 'arrow' as const } },
      };
      const { ctx, calls } = mockCtx();
      renderFrame(
        ctx,
        1920,
        1080,
        600,
        600,
        { screen: {} as CanvasImageSource, screenWidth: 1920, screenHeight: 1080 },
        createRenderModel(e, events, 5000),
      );
      return calls.filter((c) => c.startsWith('closePath')).length;
    };
    expect(run(true)).toBeGreaterThan(run(false));
  });
});

describe('extra sources', () => {
  const withScene = () =>
    applyOperations(
      createDefaultEdit(new Date('2026-11-13T10:00:00Z'), 10_000),
      [
        {
          op: 'add_source',
          source: {
            kind: 'scene',
            name: 'Title',
            durationMs: 3000,
            width: 1920,
            height: 1080,
            color: '#101030',
          },
          at: 'start',
        },
      ],
      ctx,
    );

  it('keeps clips on extra sources (the output is longer than the recording)', () => {
    const edit = withScene();
    const model = createRenderModel(edit, null, 10_000);
    expect(model.outputDurationMs).toBe(13_000);
    expect(model.edit.clips[0]!.start).toBe(edit.extras[0]!.start);
  });

  it('a blank scene fills the frame, draws its texts and no recording window', () => {
    let edit = withScene();
    const s = edit.extras[0]!.start;
    edit = applyOperations(
      edit,
      [{ op: 'add_text', text: { start: s, end: s + 3000, text: 'My Product', x: 0.5, y: 0.5 } }],
      ctx,
    );
    const model = createRenderModel(edit, null, 10_000);
    const scene = mockCtx();
    renderFrame(
      scene.ctx,
      1920,
      1080,
      s + 1500,
      1500,
      { screen: null, screenWidth: 1920, screenHeight: 1080, scene: { color: '#101030' } },
      model,
      { settle: true },
    );
    expect(scene.calls).toContain('fillRect(4)');
    expect(scene.calls).toContain('fillText(3)');
    expect(scene.calls).not.toContain('clip(0)'); // no recording window
    // The same frame of the main recording does draw the window.
    const main = mockCtx();
    renderFrame(
      main.ctx,
      1920,
      1080,
      1500,
      4500,
      { screen: null, screenWidth: 1920, screenHeight: 1080 },
      model,
    );
    expect(main.calls).toContain('clip(0)');
  });

  it('draws no cursor, halo or click ripple over an added video clip', () => {
    // Pointer data ends at the last click, 100 ms before the recording ends.
    const events: ProjectEventsV1 = {
      schemaVersion: 1,
      pointer: [
        [0, 0.2, 0.2],
        [9900, 0.8, 0.8],
      ],
      clicks: [{ t: 9900, x: 0.8, y: 0.8, button: 'left', phase: 'down', clickCount: 1 }],
      scroll: [],
      geometry: [],
    };
    const base = applyOperations(
      createDefaultEdit(new Date('2026-11-13T10:00:00Z'), 10_000),
      [
        {
          op: 'add_source',
          source: {
            kind: 'video',
            assetId: 'asset-outro',
            name: 'outro.mov',
            durationMs: 3000,
            width: 1080,
            height: 1920,
          },
          at: 'end',
        },
      ],
      ctx,
    );
    const s = base.extras[0]!.start;
    expect(s).toBeGreaterThanOrEqual(10_000);
    const frame = (on: boolean, outT: number, sourceT: number) => {
      const edit = {
        ...base,
        cursor: {
          ...base.cursor,
          render: { enabled: on, size: 1, style: 'arrow' as const },
          highlight: { ...base.cursor.highlight, enabled: on },
          ripple: { ...base.cursor.ripple, enabled: on },
        },
      };
      const m = mockCtx();
      renderFrame(
        m.ctx,
        1080,
        1920,
        outT,
        sourceT,
        { screen: {} as CanvasImageSource, screenWidth: 1080, screenHeight: 1920 },
        createRenderModel(edit, events, 10_000),
      );
      return m.calls.join(' ');
    };
    // On the recording the cursor effects are drawn…
    expect(frame(true, 9950, 9950)).not.toBe(frame(false, 9950, 9950));
    // …on the added clip they are not, though the track would clamp to its
    // last point and the last click is still inside its ripple window.
    expect(frame(true, 10_050, s + 50)).toBe(frame(false, 10_050, s + 50));
  });
});

describe('spotlight segments', () => {
  it('dim everything except the region (the region is a cut-out, not a new path)', () => {
    const edit = applyOperations(
      createDefaultEdit(new Date('2026-11-13T10:00:00Z'), 10_000),
      [
        { op: 'set_auto_zoom', enabled: false },
        {
          op: 'add_zoom',
          zoom: {
            start: 1000,
            end: 5000,
            type: 'spotlight',
            inMs: 0,
            outMs: 0,
            region: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
          },
        },
      ],
      ctx,
    );
    // Record path calls in order, with fill rules.
    const log: string[] = [];
    const c = new Proxy({} as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === 'measureText') return (s: string) => ({ width: s.length * 10 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient')
          return () => ({ addColorStop: () => {} });
        return (...args: unknown[]) => {
          log.push(prop === 'fill' && args[0] === 'evenodd' ? 'fill(evenodd)' : prop);
        };
      },
      set(target, prop: string, value) {
        target[prop] = value;
        return true;
      },
    }) as unknown as Ctx2D;
    renderFrame(
      c,
      1920,
      1080,
      3000,
      3000,
      { screen: {} as CanvasImageSource, screenWidth: 1600, screenHeight: 1000 },
      createRenderModel(edit, null, 10_000),
    );
    const fill = log.indexOf('fill(evenodd)');
    expect(fill).toBeGreaterThan(-1);
    const pathStart = log.lastIndexOf('beginPath', fill);
    const path = log.slice(pathStart, fill);
    // The outer rectangle and the rounded region are in the SAME path.
    expect(path).toContain('rect');
    expect(path).toContain('arcTo');
  });
});
