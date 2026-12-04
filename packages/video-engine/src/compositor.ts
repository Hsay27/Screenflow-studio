/**
 * Shared, deterministic frame compositor. The SAME function renders the
 * interactive preview, timeline scrubbing and every exported frame, so what
 * you see is what you export. Works with CanvasRenderingContext2D and
 * OffscreenCanvasRenderingContext2D (main thread or worker).
 */
import { clamp } from '@screenflow/shared';
import type {
  ClickEvent,
  ProjectEdit,
  ProjectEventsV1,
  ScrollEvent,
} from '@screenflow/project-format';
import { normalizeClips, outputDuration } from '@screenflow/edit-engine';
import {
  PointerTrack,
  cameraAt,
  smoothingToTau,
  viewportRect,
  type Viewport,
} from '@screenflow/zoom-engine';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderSources {
  screen: CanvasImageSource | null;
  screenWidth: number;
  screenHeight: number;
  webcam?: CanvasImageSource | null;
  webcamWidth?: number;
  webcamHeight?: number;
  backgroundImage?: CanvasImageSource | null;
  backgroundImageWidth?: number;
  backgroundImageHeight?: number;
  /**
   * Person matte for the CURRENT screen frame (alpha = person), any size; it is
   * stretched over the whole frame. Produced by on-device segmentation.
   */
  personMask?: CanvasImageSource | null;
  /** Replacement background image for person segmentation. */
  personBackground?: { img: CanvasImageSource; w: number; h: number } | null;
  /** Decoded image-card assets by asset id. */
  images?: Record<string, { img: CanvasImageSource; w: number; h: number }>;
  /**
   * This frame belongs to a blank scene (title card, end card): there is no
   * recording to show. The frame is filled with `color`; texts, captions and
   * transitions are drawn on top as usual.
   */
  scene?: { color: string } | null;
}

/** Precomputed, per-edit data reused for every frame. */
export interface RenderModel {
  edit: ProjectEdit;
  durationMs: number;
  outputDurationMs: number;
  clicks: ClickEvent[];
  scroll: ScrollEvent[];
  cursorTrack: PointerTrack | null;
  cameraTrack: PointerTrack | null;
}

export function createRenderModel(
  edit: ProjectEdit,
  events: ProjectEventsV1 | null,
  durationMs: number,
): RenderModel {
  const clips = normalizeClips(edit.clips, durationMs, edit.extras ?? []);
  const pointer = events?.pointer ?? [];
  return {
    edit: { ...edit, clips },
    durationMs,
    outputDurationMs: outputDuration(clips),
    clicks: (events?.clicks ?? []).filter((c) => c.phase === 'down').sort((a, b) => a.t - b.t),
    scroll: [...(events?.scroll ?? [])].sort((a, b) => a.t - b.t),
    cursorTrack: pointer.length
      ? new PointerTrack(pointer, smoothingToTau(edit.cursor.smoothing))
      : null,
    // The camera follows a much smoother path than the visible cursor effects.
    cameraTrack: pointer.length ? new PointerTrack(pointer, 350) : null,
  };
}

export function viewportAt(model: RenderModel, sourceT: number): Viewport {
  return cameraAt(sourceT, model.edit.zoom.segments, model.edit.zoom.settings, model.cameraTrack);
}

/**
 * The part of the recording on screen at `sourceT`: zoom camera + framing.
 * In full-bleed `cover` framing the visible window (output aspect) moves
 * across the WHOLE recording: zoom segments pan/zoom to their target point
 * (scale 1 = pure pan, e.g. a 9:16 Short following the action across a wide
 * desktop app); with no segment active it rests at frame.focusX/focusY.
 */
export function screenViewport(
  model: RenderModel,
  sourceT: number,
  layout: FrameLayout,
): CropViewport {
  const f = model.edit.frame;
  const c = layout.crop;
  if (f.fit !== 'cover' || !c) return { ...viewportAt(model, sourceT), crop: c };
  const uc = f.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const ux1 = Math.min(1, uc.x + uc.w);
  const uy1 = Math.min(1, uc.y + uc.h);
  const home = { x: c.x + c.w / 2, y: c.y + c.h / 2 };
  const cam = cameraAt(
    sourceT,
    model.edit.zoom.segments,
    model.edit.zoom.settings,
    model.cameraTrack,
    home,
    false,
  );
  const w = c.w / cam.scale;
  const h = c.h / cam.scale;
  const x = clamp(cam.center.x - w / 2, uc.x, Math.max(uc.x, ux1 - w));
  const y = clamp(cam.center.y - h / 2, uc.y, Math.max(uc.y, uy1 - h));
  return { scale: 1, center: { x: 0.5, y: 0.5 }, crop: { x, y, w, h } };
}

// ------------------------------------------------------------------ layout

export function fitRect(
  contentW: number,
  contentH: number,
  box: Rect,
  alignX = 0,
  alignY = 0,
): Rect {
  if (contentW <= 0 || contentH <= 0) return { ...box };
  const s = Math.min(box.w / contentW, box.h / contentH);
  const w = contentW * s;
  const h = contentH * s;
  return {
    x: box.x + ((box.w - w) / 2) * (1 + clamp(alignX, -1, 1)),
    y: box.y + ((box.h - h) / 2) * (1 + clamp(alignY, -1, 1)),
    w,
    h,
  };
}

export interface FrameLayout {
  /** Outer rect of the recording "window" (incl. device frame bar). */
  outer: Rect;
  /** Where screen pixels are drawn. */
  content: Rect;
  radius: number;
  barHeight: number;
  k: number;
  /** `cover` fit: the part of the recording (normalized) that fills the frame. */
  crop?: { x: number; y: number; w: number; h: number };
}

const BAR_RATIO = 0.045;

export function computeLayout(
  width: number,
  height: number,
  screenW: number,
  screenH: number,
  edit: ProjectEdit,
): FrameLayout {
  const k = Math.min(width, height) / 1080;
  const f = edit.frame;
  // Stacked webcam takes the bottom of the frame; the recording uses the rest.
  const stackH = stackedCamHeight(edit, height);
  const areaH = height - stackH;
  // User crop of the source (e.g. hide the browser's tab bar).
  const uc = f.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const ucw = Math.min(uc.w, 1 - uc.x);
  const uch = Math.min(uc.h, 1 - uc.y);
  const userCrop = ucw < 0.999 || uch < 0.999 ? { x: uc.x, y: uc.y, w: ucw, h: uch } : null;
  if (f.fit === 'cover') {
    // Full-bleed: crop the recording to the output aspect around the focus point.
    const sA = (screenW * ucw) / (screenH * uch);
    const oA = width / areaH;
    const cw = sA > oA ? oA / sA : 1;
    const ch = sA > oA ? 1 : sA / oA;
    const clamp01 = (v: number, size: number) => Math.min(1 - size, Math.max(0, v - size / 2));
    const full: Rect = { x: 0, y: 0, w: width, h: areaH };
    return {
      outer: full,
      content: full,
      radius: 0,
      barHeight: 0,
      k,
      crop: {
        x: uc.x + clamp01(f.focusX ?? 0.5, cw) * ucw,
        y: uc.y + clamp01(f.focusY ?? 0.5, ch) * uch,
        w: cw * ucw,
        h: ch * uch,
      },
    };
  }
  if (userCrop) {
    screenW *= userCrop.w;
    screenH *= userCrop.h;
  }
  const pad = f.padding * Math.min(width, height);
  const box: Rect = {
    x: pad,
    y: pad,
    w: Math.max(1, width - pad * 2),
    h: Math.max(1, areaH - pad * (stackH > 0 ? 1.5 : 2)),
  };
  const hasBar = f.deviceFrame !== 'none';
  // Fit the content + bar together.
  const barFrac = hasBar ? BAR_RATIO : 0;
  const totalH = screenH * (1 + barFrac);
  const outer = fitRect(screenW, totalH, box, f.alignX, f.alignY);
  const barHeight = hasBar ? outer.h * (barFrac / (1 + barFrac)) : 0;
  const content: Rect = { x: outer.x, y: outer.y + barHeight, w: outer.w, h: outer.h - barHeight };
  const radius = Math.min(f.radius * k, outer.w / 2, outer.h / 2);
  return { outer, content, radius, barHeight, k, ...(userCrop ? { crop: userCrop } : {}) };
}

/** CSS-style linear gradient endpoints for an angle (0° = to top, 90° = to right). */
export function gradientPoints(width: number, height: number, angleDeg: number) {
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const len = Math.abs(width * dx) + Math.abs(height * dy);
  const cx = width / 2;
  const cy = height / 2;
  return {
    x0: cx - (dx * len) / 2,
    y0: cy - (dy * len) / 2,
    x1: cx + (dx * len) / 2,
    y1: cy + (dy * len) / 2,
  };
}

/** A zoom viewport, optionally inside a `cover` crop of the recording. */
export type CropViewport = Viewport & { crop?: { x: number; y: number; w: number; h: number } };

/** Visible part of the recording (normalized): the zoom viewport inside the crop. */
export function visibleRect(vp: CropViewport): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const r = viewportRect(vp);
  const c = vp.crop;
  if (!c) return r;
  return { x: c.x + r.x * c.w, y: c.y + r.y * c.h, width: r.width * c.w, height: r.height * c.h };
}

/** Normalized screen point → output canvas point through the zoom viewport. */
export function mapScreenPoint(
  p: { x: number; y: number },
  vp: CropViewport,
  content: Rect,
): { x: number; y: number } {
  const r = visibleRect(vp);
  return {
    x: content.x + ((p.x - r.x) / r.width) * content.w,
    y: content.y + ((p.y - r.y) / r.height) * content.h,
  };
}

// ------------------------------------------------------------------ drawing helpers

function roundRectPath(ctx: Ctx2D, r: Rect, radius: number, topOnly = false): void {
  ctx.beginPath();
  roundRectSubpath(ctx, r, radius, topOnly);
}

/** Adds a rounded rectangle to the CURRENT path (for cut-outs filled with 'evenodd'). */
function roundRectSubpath(ctx: Ctx2D, r: Rect, radius: number, topOnly = false): void {
  const rr = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  ctx.moveTo(r.x + rr, r.y);
  ctx.lineTo(r.x + r.w - rr, r.y);
  ctx.arcTo(r.x + r.w, r.y, r.x + r.w, r.y + rr, rr);
  if (topOnly) {
    ctx.lineTo(r.x + r.w, r.y + r.h);
    ctx.lineTo(r.x, r.y + r.h);
  } else {
    ctx.lineTo(r.x + r.w, r.y + r.h - rr);
    ctx.arcTo(r.x + r.w, r.y + r.h, r.x + r.w - rr, r.y + r.h, rr);
    ctx.lineTo(r.x + rr, r.y + r.h);
    ctx.arcTo(r.x, r.y + r.h, r.x, r.y + r.h - rr, rr);
  }
  ctx.lineTo(r.x, r.y + rr);
  ctx.arcTo(r.x, r.y, r.x + rr, r.y, rr);
  ctx.closePath();
}

function hexToRgba(hex: string, alpha = 1): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? (parseInt(h.slice(6, 8), 16) / 255) * alpha : alpha;
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

type Scratch = OffscreenCanvas | HTMLCanvasElement;
let scratch: Scratch | null = null;
let cutout: Scratch | null = null;
function getCutout(w: number, h: number): Scratch {
  const W = Math.max(1, Math.ceil(w));
  const H = Math.max(1, Math.ceil(h));
  if (!cutout)
    cutout =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(W, H)
        : document.createElement('canvas');
  if (cutout.width !== W) cutout.width = W;
  if (cutout.height !== H) cutout.height = H;
  return cutout;
}

/** Background behind the person: blurred frame, a colour, or an image. */
function drawPersonBackground(
  ctx: Ctx2D,
  src: RenderSources,
  vp: CropViewport,
  content: Rect,
  edit: ProjectEdit,
  k: number,
): void {
  const p = edit.person;
  if (p.background === 'blur') {
    ctx.save();
    ctx.filter = `blur(${Math.round(p.blur * k)}px)`;
    drawScreen(ctx, src, vp, content);
    ctx.restore();
  } else if (p.background === 'color') {
    ctx.fillStyle = p.color;
    ctx.fillRect(content.x, content.y, content.w, content.h);
  } else if (p.background === 'image' && src.personBackground) {
    const { img, w, h } = src.personBackground;
    const s = Math.max(content.w / w, content.h / h);
    ctx.drawImage(
      img,
      content.x + (content.w - w * s) / 2,
      content.y + (content.h - h * s) / 2,
      w * s,
      h * s,
    );
  }
}

/** The person, cut out of the current frame with the matte, drawn on top. */
function drawPersonCutout(ctx: Ctx2D, src: RenderSources, vp: CropViewport, content: Rect): void {
  const mask = src.personMask;
  if (!src.screen || !mask || src.screenWidth <= 0) return;
  const sc = getCutout(content.w, content.h);
  const s = sc.getContext('2d') as Ctx2D | null;
  if (!s) return;
  const r = visibleRect(vp);
  s.globalCompositeOperation = 'source-over';
  s.clearRect(0, 0, sc.width, sc.height);
  s.drawImage(
    src.screen,
    r.x * src.screenWidth,
    r.y * src.screenHeight,
    r.width * src.screenWidth,
    r.height * src.screenHeight,
    0,
    0,
    sc.width,
    sc.height,
  );
  const mw = (mask as { width?: number }).width ?? 1;
  const mh = (mask as { height?: number }).height ?? 1;
  s.globalCompositeOperation = 'destination-in';
  s.drawImage(mask, r.x * mw, r.y * mh, r.width * mw, r.height * mh, 0, 0, sc.width, sc.height);
  s.globalCompositeOperation = 'source-over';
  ctx.drawImage(sc as CanvasImageSource, content.x, content.y, content.w, content.h);
}

/** Image cards (screenshots / proof / photos) in a phone, browser or card frame. */
function drawImageCards(
  ctx: Ctx2D,
  width: number,
  height: number,
  model: RenderModel,
  sourceT: number,
  src: RenderSources,
  settle = false,
): void {
  for (const im of model.edit.images ?? []) {
    if (sourceT < im.start || sourceT >= im.end) continue;
    const asset = src.images?.[im.assetId];
    if (!asset) continue;
    const tIn = settle ? 1 : Math.min(1, (sourceT - im.start) / 320);
    const tOut = settle ? 1 : Math.min(1, (im.end - sourceT) / 250);
    const easeIn = 1 - Math.pow(1 - tIn, 3);
    let alpha = Math.min(im.anim === 'none' ? 1 : easeIn, tOut);
    let scale = 1;
    let dy = 0;
    if (im.anim === 'pop')
      scale = 0.82 + 0.18 * easeIn + (tIn < 1 ? 0.04 * Math.sin(tIn * Math.PI) : 0);
    if (im.anim === 'slide-up') dy = (1 - easeIn) * height * 0.08;
    if (im.anim === 'fade') scale = 1;
    alpha = Math.max(0, Math.min(1, alpha));
    const h = im.size * height;
    const aspect = im.frame === 'phone' ? 9 / 19.5 : asset.w / Math.max(1, asset.h);
    const w = im.frame === 'browser' ? h * Math.max(0.6, aspect) : h * aspect;
    const barH = im.frame === 'browser' ? h * 0.07 : 0;
    const totalH = h + barH;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(im.x * width, im.y * height + dy);
    ctx.rotate((im.rotate * Math.PI) / 180);
    ctx.scale(scale, scale);
    const x0 = -w / 2;
    const y0 = -totalH / 2;
    // Shadow under every framed card.
    if (im.frame !== 'none') {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = h * 0.06;
      ctx.shadowOffsetY = h * 0.02;
      roundRectPath(
        ctx,
        { x: x0, y: y0, w, h: totalH },
        im.frame === 'phone' ? w * 0.16 : h * 0.03,
      );
      ctx.fillStyle = im.frame === 'phone' ? '#0b0b0f' : '#ffffff';
      ctx.fill();
      ctx.restore();
    }
    let screen: Rect = { x: x0, y: y0 + barH, w, h };
    let radius = im.frame === 'none' ? 0 : h * 0.03;
    if (im.frame === 'phone') {
      const bezel = w * 0.045;
      screen = { x: x0 + bezel, y: y0 + bezel, w: w - bezel * 2, h: totalH - bezel * 2 };
      radius = w * 0.12;
    }
    if (im.frame === 'browser') {
      ctx.fillStyle = '#e5e7eb';
      roundRectPath(ctx, { x: x0, y: y0, w, h: barH + h * 0.03 }, h * 0.03);
      ctx.fill();
      ['#ef4444', '#f59e0b', '#22c55e'].forEach((c, i) => {
        ctx.beginPath();
        ctx.arc(x0 + barH * (0.6 + i * 0.55), y0 + barH / 2, barH * 0.17, 0, Math.PI * 2);
        ctx.fillStyle = c;
        ctx.fill();
      });
    }
    // Image: cover inside a phone screen, contain-by-aspect otherwise.
    ctx.save();
    roundRectPath(ctx, screen, radius);
    ctx.clip();
    const s = Math.max(screen.w / asset.w, screen.h / asset.h);
    ctx.drawImage(
      asset.img,
      screen.x + (screen.w - asset.w * s) / 2,
      screen.y + (screen.h - asset.h * s) / 2,
      asset.w * s,
      asset.h * s,
    );
    ctx.restore();
    if (im.frame === 'phone') {
      // Dynamic-island pill.
      roundRectPath(
        ctx,
        { x: -w * 0.14, y: screen.y + w * 0.035, w: w * 0.28, h: w * 0.075 },
        w * 0.04,
      );
      ctx.fillStyle = '#0b0b0f';
      ctx.fill();
    }
    ctx.restore();
  }
}

function getScratch(w: number, h: number): Scratch {
  const W = Math.max(1, Math.ceil(w));
  const H = Math.max(1, Math.ceil(h));
  if (!scratch) {
    scratch =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(W, H)
        : document.createElement('canvas');
  }
  if (scratch.width !== W) scratch.width = W;
  if (scratch.height !== H) scratch.height = H;
  return scratch;
}

function drawBackground(
  ctx: Ctx2D,
  w: number,
  h: number,
  edit: ProjectEdit,
  src: RenderSources,
): void {
  const bg = edit.frame.background;
  if (bg.kind === 'transparent') {
    ctx.clearRect(0, 0, w, h);
    return;
  }
  if (
    bg.kind === 'image' &&
    src.backgroundImage &&
    src.backgroundImageWidth &&
    src.backgroundImageHeight
  ) {
    const s = Math.max(w / src.backgroundImageWidth, h / src.backgroundImageHeight);
    const iw = src.backgroundImageWidth * s;
    const ih = src.backgroundImageHeight * s;
    ctx.drawImage(src.backgroundImage, (w - iw) / 2, (h - ih) / 2, iw, ih);
    return;
  }
  if (bg.kind === 'gradient') {
    const p = gradientPoints(w, h, bg.angle);
    const g = ctx.createLinearGradient(p.x0, p.y0, p.x1, p.y1);
    g.addColorStop(0, bg.from);
    g.addColorStop(1, bg.to);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = bg.color;
  }
  ctx.fillRect(0, 0, w, h);
}

function drawDeviceBar(
  ctx: Ctx2D,
  layout: FrameLayout,
  kind: ProjectEdit['frame']['deviceFrame'],
): void {
  if (kind === 'none' || layout.barHeight <= 0) return;
  const bar: Rect = {
    x: layout.outer.x,
    y: layout.outer.y,
    w: layout.outer.w,
    h: layout.barHeight,
  };
  ctx.save();
  roundRectPath(ctx, bar, layout.radius, true);
  ctx.fillStyle = kind === 'browser' ? '#1f1f26' : '#2a2a33';
  ctx.fill();
  const r = bar.h * 0.18;
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => {
    ctx.beginPath();
    ctx.arc(bar.x + bar.h * 0.6 + i * r * 3, bar.y + bar.h / 2, r, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  });
  if (kind === 'browser') {
    const url: Rect = {
      x: bar.x + bar.w * 0.3,
      y: bar.y + bar.h * 0.22,
      w: bar.w * 0.4,
      h: bar.h * 0.56,
    };
    roundRectPath(ctx, url, url.h / 2);
    ctx.fillStyle = '#2f2f39';
    ctx.fill();
  }
  ctx.restore();
}

function drawScreen(ctx: Ctx2D, src: RenderSources, vp: CropViewport, content: Rect): void {
  if (!src.screen || src.screenWidth <= 0) {
    ctx.fillStyle = '#111';
    ctx.fillRect(content.x, content.y, content.w, content.h);
    return;
  }
  const r = visibleRect(vp);
  ctx.drawImage(
    src.screen,
    r.x * src.screenWidth,
    r.y * src.screenHeight,
    r.width * src.screenWidth,
    r.height * src.screenHeight,
    content.x,
    content.y,
    content.w,
    content.h,
  );
}

/** Privacy blur: downscale → upscale (works on every canvas implementation). */
function drawBlurs(
  ctx: Ctx2D,
  model: RenderModel,
  src: RenderSources,
  vp: CropViewport,
  content: Rect,
  sourceT: number,
  k: number,
): void {
  if (!src.screen) return;
  for (const b of model.edit.blurs) {
    if (sourceT < b.start || sourceT >= b.end) continue;
    const p0 = mapScreenPoint({ x: b.x, y: b.y }, vp, content);
    const p1 = mapScreenPoint({ x: b.x + b.w, y: b.y + b.h }, vp, content);
    const x = Math.max(content.x, p0.x);
    const y = Math.max(content.y, p0.y);
    const w = Math.min(content.x + content.w, p1.x) - x;
    const h = Math.min(content.y + content.h, p1.y) - y;
    if (w <= 1 || h <= 1) continue;
    const factor = Math.max(2, b.strength * k);
    const sw = Math.max(1, w / factor);
    const sh = Math.max(1, h / factor);
    const sc = getScratch(sw, sh);
    const sctx = sc.getContext('2d') as Ctx2D | null;
    if (!sctx) continue;
    // Source pixels under the output region.
    const r = visibleRect(vp);
    const sx = (r.x + ((x - content.x) / content.w) * r.width) * src.screenWidth;
    const sy = (r.y + ((y - content.y) / content.h) * r.height) * src.screenHeight;
    const sW = (w / content.w) * r.width * src.screenWidth;
    const sH = (h / content.h) * r.height * src.screenHeight;
    sctx.imageSmoothingEnabled = true;
    sctx.drawImage(src.screen, sx, sy, sW, sH, 0, 0, sw, sh);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(sc, 0, 0, sw, sh, x, y, w, h);
    ctx.restore();
  }
}

/** macOS-style arrow (tip at x,y) or a soft dot, with a subtle shadow. */
function drawPointer(ctx: Ctx2D, x: number, y: number, s: number, style: 'arrow' | 'dot'): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = s * 0.35;
  ctx.shadowOffsetY = s * 0.08;
  if (style === 'dot') {
    ctx.beginPath();
    ctx.arc(x, y, s * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fill();
    ctx.lineWidth = s * 0.08;
    ctx.strokeStyle = 'rgba(17,17,17,0.85)';
    ctx.stroke();
    ctx.restore();
    return;
  }
  // Unit arrow (height 1), tip at (0,0).
  const pts: [number, number][] = [
    [0, 0],
    [0, 0.86],
    [0.21, 0.66],
    [0.36, 0.98],
    [0.5, 0.92],
    [0.35, 0.61],
    [0.62, 0.61],
  ];
  ctx.beginPath();
  pts.forEach(([px, py], i) =>
    i ? ctx.lineTo(x + px * s, y + py * s) : ctx.moveTo(x + px * s, y + py * s),
  );
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = s * 0.11;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = '#111111';
  ctx.fill();
  ctx.restore();
}

function drawCursorEffects(
  ctx: Ctx2D,
  model: RenderModel,
  vp: CropViewport,
  layout: FrameLayout,
  sourceT: number,
): void {
  // Cursor data belongs to the main recording. Added clips, stills and scenes
  // own source time after it, where the track would clamp to its last point.
  if (sourceT < 0 || sourceT >= model.durationMs) return;
  const c = model.edit.cursor;
  const { content, k } = layout;
  const zoomK = vp.scale;
  const p = model.cursorTrack?.at(sourceT) ?? null;

  ctx.save();
  roundRectPath(ctx, content, layout.barHeight > 0 ? 0 : layout.radius);
  ctx.clip();

  // Spotlight: dim everything except a circle around the cursor.
  if (c.spotlight.enabled && p) {
    const q = mapScreenPoint(p, vp, content);
    const radius = c.spotlight.radius * content.h;
    ctx.beginPath();
    ctx.rect(content.x, content.y, content.w, content.h);
    ctx.arc(q.x, q.y, radius, 0, Math.PI * 2, true);
    ctx.fillStyle = `rgba(0,0,0,${c.spotlight.dim})`;
    ctx.fill('evenodd');
  }

  // Trail
  if (c.trail.enabled && model.cursorTrack) {
    const pts: { x: number; y: number }[] = [];
    for (let i = c.trail.length - 1; i >= 0; i--) {
      const tp = model.cursorTrack.at(sourceT - i * 16);
      if (tp) pts.push(mapScreenPoint(tp, vp, content));
    }
    for (let i = 1; i < pts.length; i++) {
      ctx.beginPath();
      ctx.moveTo(pts[i - 1]!.x, pts[i - 1]!.y);
      ctx.lineTo(pts[i]!.x, pts[i]!.y);
      ctx.strokeStyle = hexToRgba(c.trail.color, (i / pts.length) * 0.6);
      ctx.lineWidth = (2 + (i / pts.length) * 4) * k;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }

  // Highlight halo
  if (c.highlight.enabled && p) {
    const q = mapScreenPoint(p, vp, content);
    const r = c.highlight.size * content.h * Math.sqrt(zoomK);
    const g = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r);
    g.addColorStop(0, hexToRgba(c.highlight.color, c.highlight.opacity));
    g.addColorStop(1, hexToRgba(c.highlight.color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Click ripples
  if (c.ripple.enabled) {
    const DUR = 600;
    for (const click of model.clicks) {
      if (click.t > sourceT) break;
      const age = sourceT - click.t;
      if (age > DUR) continue;
      const prog = age / DUR;
      const q = mapScreenPoint(click, vp, content);
      const r = c.ripple.size * content.h * (0.3 + prog * 0.9) * Math.sqrt(zoomK);
      ctx.beginPath();
      ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(c.ripple.color, (1 - prog) * 0.9);
      ctx.lineWidth = Math.max(1.5, 4 * k * (1 - prog));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(q.x, q.y, r * 0.35, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(c.ripple.color, (1 - prog) * 0.35);
      ctx.fill();
    }
  }

  // Synthetic pointer (drawn last so it sits on top), pressing in on clicks.
  if (c.render?.enabled && p) {
    const q = mapScreenPoint(p, vp, content);
    let press = 1;
    for (const click of model.clicks) {
      if (click.t > sourceT + 120) break;
      const d = sourceT - click.t;
      if (d >= -120 && d <= 160)
        press = Math.min(press, 0.82 + 0.18 * Math.min(1, Math.abs(d) / 140));
    }
    const s = 22 * k * c.render.size * Math.pow(zoomK, 0.65) * press;
    drawPointer(ctx, q.x, q.y, s, c.render.style);
  }

  // Scroll indicators
  if (c.scrollIndicator) {
    for (const s of model.scroll) {
      if (s.t > sourceT) break;
      const age = sourceT - s.t;
      if (age > 400) continue;
      const q = mapScreenPoint(s, vp, content);
      const dir = s.deltaY > 0 ? 1 : -1;
      const a = (1 - age / 400) * 0.8;
      const size = 14 * k;
      ctx.beginPath();
      ctx.moveTo(q.x + size * 1.6, q.y - dir * size * 0.6);
      ctx.lineTo(q.x + size * 2.2, q.y + dir * size * 0.4);
      ctx.lineTo(q.x + size * 2.8, q.y - dir * size * 0.6);
      ctx.strokeStyle = `rgba(255,255,255,${a})`;
      ctx.lineWidth = 3 * k;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawSpotlightSegments(
  ctx: Ctx2D,
  model: RenderModel,
  vp: CropViewport,
  content: Rect,
  sourceT: number,
): void {
  for (const s of model.edit.zoom.segments) {
    if (!s.enabled || s.type !== 'spotlight' || sourceT < s.start || sourceT > s.end) continue;
    const fadeIn = s.inMs > 0 ? clamp((sourceT - s.start) / s.inMs, 0, 1) : 1;
    const fadeOut = s.outMs > 0 ? clamp((s.end - sourceT) / s.outMs, 0, 1) : 1;
    const a = 0.6 * Math.min(fadeIn, fadeOut);
    const region = s.region ?? { x: s.x - 0.12, y: s.y - 0.1, w: 0.24, h: 0.2 };
    const p0 = mapScreenPoint({ x: region.x, y: region.y }, vp, content);
    const p1 = mapScreenPoint({ x: region.x + region.w, y: region.y + region.h }, vp, content);
    ctx.save();
    ctx.beginPath();
    ctx.rect(content.x, content.y, content.w, content.h);
    // A sub-path, not a new path: dim everything EXCEPT the region.
    roundRectSubpath(ctx, { x: p0.x, y: p0.y, w: p1.x - p0.x, h: p1.y - p0.y }, 12);
    ctx.fillStyle = `rgba(0,0,0,${a})`;
    ctx.fill('evenodd');
    ctx.restore();
  }
}

function webcamVisible(model: RenderModel, sourceT: number): boolean {
  const w = model.edit.webcam;
  if (!w.enabled) return false;
  return !w.hidden.some((r) => sourceT >= r.start && sourceT < r.end);
}

/** Height of the stacked camera strip at the bottom (0 unless stacked + enabled). */
export function stackedCamHeight(edit: ProjectEdit, height: number): number {
  const w = edit.webcam;
  return w.enabled && w.layout === 'stacked'
    ? Math.round(height * Math.min(0.6, Math.max(0.2, w.size)))
    : 0;
}

export function webcamRect(
  width: number,
  height: number,
  edit: ProjectEdit,
  camW: number,
  camH: number,
): Rect {
  const w = edit.webcam;
  if (w.layout === 'stacked') {
    const h = stackedCamHeight(edit, height);
    return { x: 0, y: height - h, w: width, h };
  }
  const h = w.size * height;
  const aspect = w.shape === 'circle' ? 1 : camW > 0 && camH > 0 ? camW / camH : 4 / 3;
  const ww = h * aspect;
  const cx = clamp(w.x * width, ww / 2, width - ww / 2);
  const cy = clamp(w.y * height, h / 2, height - h / 2);
  return { x: cx - ww / 2, y: cy - h / 2, w: ww, h };
}

function drawWebcam(
  ctx: Ctx2D,
  width: number,
  height: number,
  model: RenderModel,
  src: RenderSources,
  k: number,
): void {
  if (!src.webcam || !src.webcamWidth || !src.webcamHeight) return;
  const w = model.edit.webcam;
  const r = webcamRect(width, height, model.edit, src.webcamWidth, src.webcamHeight);
  const stacked = w.layout === 'stacked';
  const radius = stacked
    ? 0
    : w.shape === 'circle'
      ? r.w / 2
      : w.shape === 'rounded'
        ? Math.min(r.w, r.h) * 0.16
        : 0;
  ctx.save();
  ctx.globalAlpha = w.opacity;
  if (w.shadow > 0 && !stacked) {
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${0.55 * w.shadow})`;
    ctx.shadowBlur = 40 * w.shadow * k;
    ctx.shadowOffsetY = 12 * w.shadow * k;
    roundRectPath(ctx, r, radius);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  roundRectPath(ctx, r, radius);
  ctx.clip();
  // Cover-fit + center crop.
  const target = r.w / r.h;
  let sw = src.webcamWidth;
  let sh = src.webcamHeight;
  if (sw / sh > target) sw = sh * target;
  else sh = sw / target;
  sw /= w.crop;
  sh /= w.crop;
  ctx.drawImage(
    src.webcam,
    (src.webcamWidth - sw) / 2,
    (src.webcamHeight - sh) / 2,
    sw,
    sh,
    r.x,
    r.y,
    r.w,
    r.h,
  );
  ctx.restore();
  if (w.borderWidth > 0 && !stacked) {
    roundRectPath(ctx, r, radius);
    ctx.lineWidth = w.borderWidth * k;
    ctx.strokeStyle = w.borderColor;
    ctx.stroke();
  }
  ctx.restore();
}

function animState(anim: string, p: number): { alpha: number; dy: number; scale: number } {
  const e = 1 - Math.pow(1 - clamp(p, 0, 1), 3);
  switch (anim) {
    case 'fade':
      return { alpha: e, dy: 0, scale: 1 };
    case 'slide-up':
      return { alpha: e, dy: (1 - e) * 30, scale: 1 };
    case 'pop':
      return { alpha: e, dy: 0, scale: 0.7 + 0.3 * e + Math.sin(e * Math.PI) * 0.06 };
    default:
      return { alpha: 1, dy: 0, scale: 1 };
  }
}

function wrapLines(ctx: Ctx2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

const FONT = 'Inter, "SF Pro Display", "Segoe UI", system-ui, sans-serif';
const SERIF = '"Playfair Display", "New York", Georgia, "Times New Roman", ui-serif, serif';

/** List items revealed one by one across the overlay's time ("✓"/"✕" lines get coloured marks). */
export function listReveal(text: string, start: number, end: number) {
  const items = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12);
  const span = Math.max(400, (end - start) * 0.8);
  let n = 0;
  return items.map((raw, idx) => {
    const good = /^(✓|✔|\+|do:)/i.test(raw);
    const bad = /^(✕|✗|x\s|×|-\s|don'?t:)/i.test(raw);
    if (!good && !bad) n++;
    return {
      text: raw.replace(/^(✓|✔|\+|✕|✗|×|x\s|-\s)\s*/i, ''),
      mark: good ? ('good' as const) : bad ? ('bad' as const) : ('num' as const),
      num: n,
      at: start + (span * idx) / Math.max(1, items.length),
    };
  });
}

function drawListOverlay(
  ctx: Ctx2D,
  t: ProjectEdit['texts'][number],
  width: number,
  height: number,
  size: number,
  sourceT: number,
  fadeOut: number,
  settle = false,
): void {
  const items = listReveal(t.text, t.start, t.end);
  if (!items.length) return;
  ctx.save();
  ctx.font = `${t.weight} ${size}px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const rowH = size * 1.55;
  const badge = size * 1.15;
  const maxW = Math.min(
    width * 0.86,
    Math.max(...items.map((i) => ctx.measureText(i.text).width)) + badge + size * 1.4,
  );
  const x0 = Math.min(width - maxW - size * 0.4, Math.max(size * 0.4, t.x * width - maxW / 2));
  const y0 = t.y * height - (rowH * items.length) / 2;
  items.forEach((it, i) => {
    const age = sourceT - it.at;
    if (age < 0) return;
    const p = settle ? 1 : Math.min(1, age / 260);
    const ease = 1 - Math.pow(1 - p, 3);
    const y = y0 + rowH * (i + 0.5);
    const x = x0 + (1 - ease) * size * 1.2;
    ctx.save();
    ctx.globalAlpha = ease * fadeOut;
    if (t.background) {
      roundRectPath(ctx, { x, y: y - rowH * 0.42, w: maxW, h: rowH * 0.84 }, rowH * 0.3);
      ctx.fillStyle = hexToRgba(
        t.background.slice(0, 7),
        t.background.length === 9 ? parseInt(t.background.slice(7), 16) / 255 : 1,
      );
      ctx.fill();
    }
    const cx = x + size * 0.35 + badge / 2;
    ctx.beginPath();
    ctx.arc(cx, y, badge / 2, 0, Math.PI * 2);
    ctx.fillStyle = it.mark === 'good' ? '#16a34a' : it.mark === 'bad' ? '#dc2626' : '#facc15';
    ctx.fill();
    ctx.fillStyle = it.mark === 'num' ? '#111111' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = `800 ${size * 0.72}px ${FONT}`;
    ctx.fillText(
      it.mark === 'good' ? '✓' : it.mark === 'bad' ? '✕' : String(it.num),
      cx,
      y + size * 0.03,
    );
    ctx.textAlign = 'left';
    ctx.font = `${t.weight} ${size}px ${FONT}`;
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = t.background ? 0 : size * 0.3;
    ctx.fillStyle = t.color;
    ctx.fillText(it.text, x + size * 0.35 + badge + size * 0.5, y);
    ctx.restore();
  });
  ctx.restore();
}

/** Parse "2.4K → 3.7M views" and return the displayed text at progress p (0..1). */
export function counterText(text: string, p: number): string {
  const m = /^\s*([\d.,]+)([KkMmBb]?)\s*(?:→|->|to)\s*([\d.,]+)([KkMmBb]?)(.*)$/.exec(text);
  if (!m) return text;
  const mult = (u: string) => ({ k: 1e3, m: 1e6, b: 1e9 })[u.toLowerCase() as 'k'] ?? 1;
  const num = (v: string, u: string) => parseFloat(v.replace(/,/g, '')) * mult(u);
  const a = num(m[1]!, m[2]!);
  const b = num(m[3]!, m[4]!);
  const e = 1 - Math.pow(1 - Math.max(0, Math.min(1, p)), 3);
  const v = a + (b - a) * e;
  const compact = !!(m[2] || m[4]);
  const fmt = compact
    ? v >= 1e9
      ? `${(v / 1e9).toFixed(1)}B`
      : v >= 1e6
        ? `${(v / 1e6).toFixed(1)}M`
        : v >= 1e3
          ? `${(v / 1e3).toFixed(1)}K`
          : String(Math.round(v))
    : Math.round(v).toLocaleString('en-US');
  return `${fmt.replace(/\.0(?=[KMB])/, '')}${m[5] ?? ''}`;
}

function drawCounter(
  ctx: Ctx2D,
  t: ProjectEdit['texts'][number],
  width: number,
  height: number,
  size: number,
  sourceT: number,
  alpha: number,
): void {
  const p = (sourceT - t.start) / Math.max(300, (t.end - t.start) * 0.7);
  const label = counterText(t.text, p);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(label).width;
  const cx = t.x * width;
  const cy = t.y * height;
  if (t.background) {
    roundRectPath(
      ctx,
      { x: cx - w / 2 - size * 0.5, y: cy - size * 0.75, w: w + size, h: size * 1.5 },
      size * 0.4,
    );
    ctx.fillStyle = hexToRgba(
      t.background.slice(0, 7),
      t.background.length === 9 ? parseInt(t.background.slice(7), 16) / 255 : 1,
    );
    ctx.fill();
  }
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = t.background ? 0 : size * 0.3;
  ctx.fillStyle = t.color;
  ctx.fillText(label, cx, cy);
  ctx.restore();
}

/**
 * Hand-drawn annotation (creators circle and point at things in tutorials).
 * It draws itself on over ~0.45 s; `text` is an optional label ("·" = none).
 */
function drawAnnotation(
  ctx: Ctx2D,
  t: ProjectEdit['texts'][number],
  width: number,
  height: number,
  size: number,
  progress: number,
  alpha: number,
): void {
  const p = 1 - Math.pow(1 - Math.max(0, progress), 3);
  const cx = t.x * width;
  const cy = t.y * height;
  const label = t.text.trim().replace(/^[·.•]$/, '');
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = t.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, size * 0.13);
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = size * 0.2;
  let labelAt = { x: cx, y: cy };
  if (t.kind === 'circle') {
    const rx = size * 2.4;
    const ry = size * 1.4;
    // Slightly more than a full turn, tilted: reads as hand-drawn.
    const start = -2.4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, -0.12, start, start + Math.PI * 2.15 * p);
    ctx.stroke();
    labelAt = { x: cx, y: cy + ry + size * 0.9 };
  } else {
    const len = size * 4.2;
    // From the label (lower-left) to the target, curving slightly.
    const tx = cx - len * 0.75;
    const ty = cy + len * 0.62;
    const ex = tx + (cx - tx) * p;
    const ey = ty + (cy - ty) * p;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.quadraticCurveTo(tx + (ex - tx) * 0.2, ey + (ty - ey) * 0.15, ex, ey);
    ctx.stroke();
    if (p > 0.85) {
      const ang = Math.atan2(cy - ty, cx - tx);
      const h = size * 0.9;
      ctx.beginPath();
      ctx.moveTo(cx - h * Math.cos(ang - 0.5), cy - h * Math.sin(ang - 0.5));
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx - h * Math.cos(ang + 0.5), cy - h * Math.sin(ang + 0.5));
      ctx.stroke();
    }
    labelAt = { x: tx, y: ty + size * 0.9 };
  }
  if (label && p > 0.6) {
    ctx.shadowBlur = size * 0.3;
    ctx.font = `${t.weight} ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = t.color;
    ctx.fillText(
      label,
      Math.min(width - size * 3, Math.max(size * 3, labelAt.x)),
      Math.min(height - size, labelAt.y),
    );
  }
  ctx.restore();
}

function drawTexts(
  ctx: Ctx2D,
  width: number,
  height: number,
  model: RenderModel,
  sourceT: number,
  k: number,
  layer: 'all' | 'behind' | 'front' = 'all',
  settle = false,
): void {
  const ANIM = 350;
  for (const t of model.edit.texts) {
    if (sourceT < t.start || sourceT >= t.end) continue;
    if (layer === 'behind' && !t.behindSubject) continue;
    if (layer === 'front' && t.behindSubject) continue;
    const a1 = animState(t.animIn, settle ? 1 : (sourceT - t.start) / ANIM);
    const a2 = animState(t.animOut, settle ? 1 : (t.end - sourceT) / ANIM);
    const alpha = Math.min(a1.alpha, a2.alpha);
    const scale = Math.min(a1.scale, a2.scale);
    const dy = (a1.dy + a2.dy) * k;
    const size = t.fontSize * k;
    if (t.kind === 'circle' || t.kind === 'arrow') {
      drawAnnotation(
        ctx,
        t,
        width,
        height,
        size,
        settle ? 1 : Math.min(1, (sourceT - t.start) / 450),
        alpha,
      );
      continue;
    }
    if (t.kind === 'list') {
      drawListOverlay(ctx, t, width, height, size, sourceT, Math.min(a2.alpha, 1), settle);
      continue;
    }
    if (t.kind === 'counter') {
      drawCounter(ctx, t, width, height, size, sourceT, alpha);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(t.x * width, t.y * height + dy);
    ctx.scale(scale, scale);
    ctx.font = `${t.weight} ${size}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const lines = wrapLines(ctx, t.text, width * 0.8);
    const lineH = size * 1.25;
    const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const badge = t.kind === 'step' && t.step != null ? size * 1.3 : 0;
    const totalW = textW + (badge ? badge + size * 0.5 : 0);
    const totalH = lineH * lines.length;
    const padX = size * 0.6;
    const padY = size * 0.35;
    const bg = t.background ?? (t.kind === 'callout' || t.kind === 'step' ? '#111118e6' : null);
    if (bg) {
      roundRectPath(
        ctx,
        {
          x: -totalW / 2 - padX,
          y: -totalH / 2 - padY,
          w: totalW + padX * 2,
          h: totalH + padY * 2,
        },
        Math.min(size, (totalH + padY * 2) / 2),
      );
      ctx.fillStyle = hexToRgba(
        bg.slice(0, 7),
        bg.length === 9 ? parseInt(bg.slice(7), 16) / 255 : 1,
      );
      ctx.fill();
    }
    let x0 = -totalW / 2;
    if (badge) {
      ctx.beginPath();
      ctx.arc(x0 + badge / 2, 0, badge / 2, 0, Math.PI * 2);
      ctx.fillStyle = '#8b7cf6';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${size * 0.75}px ${FONT}`;
      ctx.fillText(String(t.step), x0 + badge / 2, 0);
      ctx.font = `${t.weight} ${size}px ${FONT}`;
      x0 += badge + size * 0.5;
    }
    ctx.fillStyle = t.color;
    ctx.textAlign = 'left';
    lines.forEach((l, i) =>
      ctx.fillText(l, x0 + (textW - ctx.measureText(l).width) / 2, -totalH / 2 + lineH * (i + 0.5)),
    );
    ctx.restore();
  }
}

function drawCaptions(
  ctx: Ctx2D,
  width: number,
  height: number,
  model: RenderModel,
  sourceT: number,
  k: number,
): void {
  const style = model.edit.captionStyle;
  if (!style.enabled) return;
  const cap = model.edit.captions.find((c) => sourceT >= c.start && sourceT < c.end);
  if (!cap) return;
  const preset = style.preset ?? 'classic';
  const FAMILY = style.font === 'serif' ? SERIF : FONT;
  const size = style.fontSize * k;
  const portrait = height > width;
  // Vertical video: keep clear of the platform UI (caption/buttons cover the bottom ~20%).
  const anchorY =
    style.position === 'top'
      ? height * (portrait ? 0.14 : 0.08)
      : style.position === 'middle'
        ? height * (portrait ? 0.62 : 0.5)
        : height - height * (portrait ? 0.24 : 0.08);
  ctx.save();
  ctx.textBaseline = 'middle';
  if (preset === 'classic' || preset === 'minimal') {
    const plain = cap.text.replace(/\*([^*]+)\*/g, '$1');
    ctx.font = `${preset === 'minimal' ? 600 : 600} ${size}px ${FAMILY}`;
    ctx.textAlign = 'center';
    const text = style.uppercase
      ? plain.toUpperCase()
      : style.lowercase
        ? plain.toLowerCase()
        : plain;
    const lines = wrapLines(ctx, text, width * 0.8);
    const lineH = size * 1.3;
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const h = lineH * lines.length;
    const cy =
      style.position === 'top'
        ? anchorY + h / 2
        : style.position === 'middle'
          ? anchorY
          : anchorY - h / 2;
    if (preset === 'classic' && style.background) {
      const bg = style.background;
      roundRectPath(
        ctx,
        {
          x: width / 2 - w / 2 - size * 0.5,
          y: cy - h / 2 - size * 0.25,
          w: w + size,
          h: h + size * 0.5,
        },
        size * 0.35,
      );
      ctx.fillStyle = hexToRgba(
        bg.slice(0, 7),
        bg.length === 9 ? parseInt(bg.slice(7), 16) / 255 : 1,
      );
      ctx.fill();
    }
    if (preset === 'minimal') {
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = size * 0.35;
      ctx.shadowOffsetY = size * 0.06;
    }
    ctx.fillStyle = style.color;
    lines.forEach((l, i) => ctx.fillText(l, width / 2, cy - h / 2 + lineH * (i + 0.5)));
    ctx.restore();
    return;
  }

  // Word-timed presets: measured word times when the caption has them,
  // otherwise spread over the caption by length.
  const words = timedWords(cap.text, cap.start, cap.end, cap.words);
  if (!words.length) {
    ctx.restore();
    return;
  }
  let active = words.findIndex((w) => sourceT >= w.start && sourceT < w.end);
  if (active < 0) active = sourceT < words[0]!.start ? 0 : words.length - 1;
  const weight = preset === 'bold-pop' ? 800 : 700;
  const font = (scale: number) => `${weight} ${size * scale}px ${FAMILY}`;
  ctx.font = font(1);
  ctx.textAlign = 'left';
  const keyword = preset === 'keyword';
  const per =
    preset === 'bold-pop' || keyword
      ? Math.max(1, style.maxWords ?? (keyword ? 4 : 3))
      : words.length;
  const EMPH = 1.45;
  const chunkStart = Math.floor(active / per) * per;
  const shown = words.slice(chunkStart, chunkStart + per);
  const label = (t: string) =>
    style.uppercase ? t.toUpperCase() : style.lowercase ? t.toLowerCase() : t;
  const space = ctx.measureText(' ').width;
  // Lay the shown words into centered lines.
  const maxW = width * (portrait ? 0.84 : 0.7);
  const lines: { idx: number[]; w: number }[] = [];
  const scaleOf = (w: { emphasis?: boolean }) => (keyword && w.emphasis ? EMPH : 1);
  const widthOf = (w: { text: string; emphasis?: boolean }) => {
    ctx.font = font(scaleOf(w));
    const m = ctx.measureText(label(w.text)).width;
    ctx.font = font(1);
    return m;
  };
  for (let i = 0; i < shown.length; i++) {
    const ww = widthOf(shown[i]!);
    const cur = lines[lines.length - 1];
    if (!cur || cur.w + space + ww > maxW) lines.push({ idx: [i], w: ww });
    else {
      cur.idx.push(i);
      cur.w += space + ww;
    }
  }
  const lineH = size * (keyword && shown.some((w) => w.emphasis) ? 1.25 * 1.2 : 1.25);
  const h = lineH * lines.length;
  const top =
    style.position === 'top'
      ? anchorY
      : style.position === 'middle'
        ? anchorY - h / 2
        : anchorY - h;
  ctx.lineJoin = 'round';
  lines.forEach((line, li) => {
    let x = width / 2 - line.w / 2;
    const y = top + lineH * (li + 0.5);
    for (const i of line.idx) {
      const w = shown[i]!;
      const gi = chunkStart + i;
      const txt = label(w.text);
      const tw = widthOf(w);
      ctx.font = font(scaleOf(w));
      const isActive = gi === active;
      const spoken = gi < active;
      ctx.save();
      if (keyword) {
        // White phrase with a soft shadow; the key word is bigger and in the accent colour.
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = size * 0.3;
        ctx.shadowOffsetY = size * 0.05;
        ctx.globalAlpha = gi <= active || w.emphasis ? 1 : 0.85;
        ctx.fillStyle = w.emphasis ? style.highlightColor : style.color;
        ctx.fillText(txt, x, y);
      } else if (preset === 'bold-pop') {
        // Active word pops in (scale) and takes the highlight colour.
        const age = Math.max(0, sourceT - w.start);
        const pop = isActive ? 1 + 0.14 * Math.max(0, 1 - age / 140) : 1;
        ctx.translate(x + tw / 2, y);
        ctx.scale(pop, pop);
        ctx.translate(-(x + tw / 2), -y);
        ctx.shadowColor = 'rgba(0,0,0,0.55)';
        ctx.shadowBlur = size * 0.25;
        ctx.lineWidth = size * 0.16;
        ctx.strokeStyle = '#000000';
        ctx.strokeText(txt, x, y);
        ctx.shadowBlur = 0;
        ctx.fillStyle = isActive ? style.highlightColor : style.color;
        ctx.fillText(txt, x, y);
      } else {
        // karaoke: pill behind the spoken word, upcoming words dimmed.
        if (isActive) {
          roundRectPath(
            ctx,
            { x: x - size * 0.18, y: y - size * 0.62, w: tw + size * 0.36, h: size * 1.24 },
            size * 0.25,
          );
          ctx.fillStyle = style.highlightColor;
          ctx.fill();
        }
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = isActive ? 0 : size * 0.25;
        ctx.globalAlpha = isActive || spoken ? 1 : 0.6;
        ctx.fillStyle = isActive ? '#111111' : style.color;
        ctx.fillText(txt, x, y);
      }
      ctx.restore();
      ctx.font = font(1);
      x += tw + space;
    }
  });
  ctx.restore();
}

const STOP = new Set(
  'the a an and or but to of in on at for with from this that these those is are was were be been it its you your i me my we our they them he she his her so if then than just very really can will do does did not no yes how what why when who which there here have has had get got make made like about into out up down over more most all any some'.split(
    ' ',
  ),
);

/**
 * Split a caption into words with times proportional to their length.
 * `*word*` marks emphasis; with no marks, the most important-looking word
 * (longest non-stopword, ≥ 4 letters) is emphasized.
 */
export function timedWords(
  text: string,
  start: number,
  end: number,
  measured?: readonly { start: number; end: number }[],
): { text: string; start: number; end: number; emphasis: boolean }[] {
  const raw = text.split(/\s+/).filter(Boolean);
  if (!raw.length) return [];
  let marked = false;
  let open = false;
  const tokens = raw.map((tok) => {
    const starts = tok.startsWith('*');
    const ends = /\*[^\w]*$/.test(tok) && tok.length > 1;
    if (starts) open = true;
    const emphasis = open;
    if (ends) open = false;
    if (emphasis) marked = true;
    return { text: tok.replace(/\*/g, ''), emphasis };
  });
  if (!marked) {
    let best = -1;
    let bestLen = 3;
    tokens.forEach((t, i) => {
      const core = t.text.replace(/[^\p{L}\p{N}]/gu, '');
      if (core.length > bestLen && !STOP.has(core.toLowerCase())) {
        best = i;
        bestLen = core.length;
      }
    });
    if (best >= 0) tokens[best]!.emphasis = true;
  }
  if (measured && measured.length === tokens.length)
    return tokens.map((tok, i) => ({
      text: tok.text,
      start: measured[i]!.start,
      // A word stays lit until the next one starts (no flicker in short gaps).
      end: Math.max(measured[i]!.end, measured[i + 1]?.start ?? measured[i]!.end),
      emphasis: tok.emphasis,
    }));
  const weights = tokens.map((t) => t.text.length + 2);
  const total = weights.reduce((a, b) => a + b, 0);
  let t = start;
  return tokens.map((tok, i) => {
    const d = ((end - start) * weights[i]!) / total;
    const w = { text: tok.text, start: t, end: t + d, emphasis: tok.emphasis };
    t += d;
    return w;
  });
}

function drawTransitions(
  ctx: Ctx2D,
  width: number,
  height: number,
  model: RenderModel,
  outputT: number,
): void {
  const tr = model.edit.transitions;
  const d = tr.durationMs;
  if (d <= 0) return;
  let a = 0;
  if (tr.intro === 'fade' && outputT < d) a = Math.max(a, 1 - outputT / d);
  if (tr.outro === 'fade' && outputT > model.outputDurationMs - d)
    a = Math.max(a, 1 - (model.outputDurationMs - outputT) / d);
  if (a > 0) {
    ctx.fillStyle = `rgba(0,0,0,${clamp(a, 0, 1)})`;
    ctx.fillRect(0, 0, width, height);
  }
}

export interface RenderOptions {
  /** Skip text/caption overlays (e.g. while dragging them in the editor). */
  hideOverlays?: boolean;
  /**
   * Show overlays in their settled state (no entrance/exit animation). The
   * paused editor preview uses this so a just-added text/card is visible at
   * the playhead; playback and export always animate.
   */
  settle?: boolean;
}

/**
 * Render one output frame.
 * @param sourceT time in the screen recording (ms) for this frame
 * @param outputT time on the edited output timeline (ms)
 */
export function renderFrame(
  ctx: Ctx2D,
  width: number,
  height: number,
  sourceT: number,
  outputT: number,
  sources: RenderSources,
  model: RenderModel,
  opts: RenderOptions = {},
): void {
  const edit = model.edit;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  drawBackground(ctx, width, height, edit, sources);

  if (sources.scene) {
    // A blank scene: no recording window, cursor, webcam or blurs.
    ctx.fillStyle = sources.scene.color;
    ctx.fillRect(0, 0, width, height);
    const k = Math.min(width, height) / 1080;
    if (!opts.hideOverlays) {
      drawImageCards(ctx, width, height, model, sourceT, sources, !!opts.settle);
      drawTexts(ctx, width, height, model, sourceT, k, 'all', !!opts.settle);
      drawCaptions(ctx, width, height, model, sourceT, k);
    }
    drawTransitions(ctx, width, height, model, outputT);
    ctx.restore();
    return;
  }

  const layout = computeLayout(
    width,
    height,
    sources.screenWidth || 16,
    sources.screenHeight || 9,
    edit,
  );
  const vp = screenViewport(model, sourceT, layout);

  // Shadow under the recording window.
  if (edit.frame.shadow > 0 && !layout.crop) {
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${0.6 * edit.frame.shadow})`;
    ctx.shadowBlur = 80 * edit.frame.shadow * layout.k;
    ctx.shadowOffsetY = 24 * edit.frame.shadow * layout.k;
    roundRectPath(ctx, layout.outer, layout.radius);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
  }

  drawDeviceBar(ctx, layout, edit.frame.deviceFrame);

  ctx.save();
  if (layout.barHeight > 0) {
    // Only bottom corners rounded below a device bar.
    ctx.beginPath();
    const c = layout.content;
    const rr = layout.radius;
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + c.w, c.y);
    ctx.lineTo(c.x + c.w, c.y + c.h - rr);
    ctx.arcTo(c.x + c.w, c.y + c.h, c.x + c.w - rr, c.y + c.h, rr);
    ctx.lineTo(c.x + rr, c.y + c.h);
    ctx.arcTo(c.x, c.y + c.h, c.x, c.y + c.h - rr, rr);
    ctx.closePath();
  } else {
    roundRectPath(ctx, layout.content, layout.radius);
  }
  ctx.clip();
  drawScreen(ctx, sources, vp, layout.content);
  // Person segmentation: new background → texts behind the person → the person.
  const personOn = !!(edit.person?.enabled && sources.personMask);
  if (personOn) {
    if (edit.person.background !== 'keep')
      drawPersonBackground(ctx, sources, vp, layout.content, edit, layout.k);
    if (!opts.hideOverlays)
      drawTexts(ctx, width, height, model, sourceT, layout.k, 'behind', !!opts.settle);
    drawPersonCutout(ctx, sources, vp, layout.content);
  }
  drawBlurs(ctx, model, sources, vp, layout.content, sourceT, layout.k);
  drawSpotlightSegments(ctx, model, vp, layout.content, sourceT);
  ctx.restore();

  drawCursorEffects(ctx, model, vp, layout, sourceT);

  if (webcamVisible(model, sourceT)) drawWebcam(ctx, width, height, model, sources, layout.k);
  if (!opts.hideOverlays) {
    drawImageCards(ctx, width, height, model, sourceT, sources, !!opts.settle);
    drawTexts(
      ctx,
      width,
      height,
      model,
      sourceT,
      layout.k,
      personOn ? 'front' : 'all',
      !!opts.settle,
    );
    drawCaptions(ctx, width, height, model, sourceT, layout.k);
  }
  drawTransitions(ctx, width, height, model, outputT);
  ctx.restore();
}
