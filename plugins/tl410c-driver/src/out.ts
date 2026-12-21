// TopWisdom `.out` store/upload file. Container: whole-file XOR 0x63, magic 0xe2,
// 24-byte name, XOR checksum seed 0x2a. Path packing follows the public notes.
// This encoder writes the store/upload .out only. The Start-tail (E1 04 D1 00)
// is not part of the file; encodeJob appends it after the file only when Testing is on.

import { decode5x7, encode2x7, encode5x7 } from './wire';

export const CURVE_TOLERANCE_MM = 0.05;
export const ENGRAVE_HATCH_PITCH_MM = 0.05;
const XOR_KEY = 0x63;
const MAGIC = 0xe2;
const CHECKSUM_SEED = 0x2a;
const HEADER_SIZE = 32;
const FILENAME_SIZE = 24;
const LENGTH_BIAS = 0x14;
const CHECKSUM_START = 0x14;
const CHECKSUM_TRAILER = 0x18;
const TRAILER = [0xe3, 0x02];
const FILENAME_PAD = [0xc5, 0x00, 0x00];
const FILENAME_PAD_AT = 0x1d;
const BODY_SECTION_END = [0xe2, 0x02, 0xe0, 0x00, 0xd0];
const REL14_LIMIT = 0x1fff;
const CUT_FEED_SUB4 = 100_000;
const LCD_POWER_CH2 = 3276;

export type PathOp =
  | { kind: 'abs'; x: number; y: number }
  | { kind: 'relxy'; dx: number; dy: number; flag20: boolean }
  | { kind: 'relx'; dx: number; flag20: boolean }
  | { kind: 'rely'; dy: number; flag20: boolean }
  | { kind: 'a0'; a: number; b: number };

export interface CutParams {
  power14: number;
  power14ch2: number;
  feedSub2: number;
  feedSub4: number;
}

export interface LayerHeader {
  cdSub: number;
  e011: number[];
  cut: CutParams;
}

export interface JobLayer {
  header: LayerHeader;
  ops: PathOp[];
}

function xorAll(data: ArrayLike<number>): number[] {
  const out = new Array<number>(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ XOR_KEY;
  return out;
}

export function mmToUnits(mm: number): number {
  const clamped = Math.max(-100_000, Math.min(100_000, mm));
  if (clamped < 0) return (clamped * 1000 - 0.5) | 0;
  return (clamped * 1000 + 0.5) | 0;
}

function mmToExtentUnits(mm: number): number {
  const v = mm * 1000;
  return v < 0 ? (v - 0.5) | 0 : (v + 0.5) | 0;
}

export function perMilleTo14bit(permille: number): number {
  const p = Math.max(0, Math.min(1000, permille | 0));
  return Math.min(0x3fff, ((p * 0x3fff + 500) / 1000) | 0);
}

export function sanitizeOutFilename(name: string): string {
  let stem = name.trim().replace(/\.out$/i, '');
  let out = '';
  for (const c of stem) {
    if (out.length >= FILENAME_SIZE) break;
    if (/[A-Za-z0-9_-]/.test(c)) out += c;
  }
  return out || 'KIZAMU';
}

function encodeU28(value: number): number[] {
  if (value >= 1 << 28) throw new Error('out-too-large');
  return [(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f];
}

function checksum(plain: number[]): number {
  const total = plain.length;
  const count = total - CHECKSUM_TRAILER;
  let acc = CHECKSUM_SEED;
  for (let i = 0; i < count; i++) acc ^= plain[CHECKSUM_START + i];
  return acc & 0xff;
}

function axisExtent(axis: number, units: number): number[] {
  return [0xe3, 0x01, axis, 0x02, ...encode5x7(units)];
}

function feedRec(sub: number, value: number): number[] {
  return [0xc5, sub, ...encode5x7(value)];
}

function e0(id: number, payload: number[]): number[] {
  return [0xe0, id, ...payload];
}

/** Documented rectangle-body skeleton with extents rewritten. Unknown e0/e3 ids keep captured structural bytes; meanings are not invented. */
function skeletonPrefix(widthMm: number, heightMm: number, header: LayerHeader): number[] {
  const x = Math.abs(mmToExtentUnits(widthMm));
  const y = Math.abs(mmToExtentUnits(heightMm));
  const x5 = encode5x7(x);
  const y5 = encode5x7(y);
  const z5 = encode5x7(0);
  const body: number[] = [];
  body.push(...axisExtent(0x00, x), ...axisExtent(0x01, y), ...axisExtent(0x00, -x), ...axisExtent(0x01, -y));
  body.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
  // e3 03 blob (67 bytes). Inner e0 12 00 3b 0e and sparse 0e are recorded; inner meaning stays open.
  body.push(
    0xe3, 0x03, 0x00, 0x00, 0xe0, 0x12, 0x00, 0x3b, 0x0e,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0e,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  );
  body.push(0xdd, 0x00, 0x00, 0xd1, 0x11, 0xd1, 0x00);
  body.push(...e0(0x05, z5), ...e0(0x0c, z5), 0xe0, 0x0e, 0x00);
  body.push(0xe0, 0x04, 0x00, 0x01, 0x00, 0x01, 0x00, ...x5, 0x00, 0x00, ...y5);
  body.push(...e0(0x06, z5), ...e0(0x07, x5), ...e0(0x08, z5), ...e0(0x09, y5));
  body.push(0xe0, 0x16, 0x00, ...z5, ...x5, ...z5, ...y5);
  body.push(0xe0, 0x16, 0x01, ...new Array(20).fill(0));
  body.push(0xe0, 0x0a, 0x00, 0xe0, 0x0b, 0x02);
  body.push(0xe3, 0x05, 0x00, ...z5, 0xe3, 0x05, 0x01, ...z5);
  body.push(...layerTable(header));
  return body;
}

function layerTable(h: LayerHeader): number[] {
  const a = encode2x7(h.cut.power14);
  const b = encode2x7(h.cut.power14ch2);
  const z = encode2x7(0);
  const id4 = encode2x7(128);
  const o: number[] = [0xcd, 0x01, h.cdSub, 0xe0, 0x11, ...h.e011, 0xc3, 0x01, 0x00];
  o.push(...feedRec(0x02, h.cut.feedSub2), ...feedRec(0x04, h.cut.feedSub4));
  const ids: [number, number[]][] = [
    [0x01, a], [0x02, b], [0x08, z], [0x03, z],
    [0x15, a], [0x16, b], [0x17, a], [0x18, b],
    [0x04, id4], [0x05, z], [0x06, z], [0x09, z],
  ];
  for (const [id, val] of ids) o.push(0xc0, id, val[0], val[1]);
  return o;
}

function followOnHeader(h: LayerHeader): number[] {
  return [0xe2, 0x02, ...layerTable(h)];
}

export function encodePathOp(op: PathOp): number[] {
  if (op.kind === 'abs') return [0x80, ...encode5x7(op.x), ...encode5x7(op.y)];
  if (op.kind === 'a0') return [0xa0, ...encode5x7(op.a), ...encode5x7(op.b)];
  if (op.kind === 'relxy') return [0x81 | (op.flag20 ? 0x20 : 0), ...encode2x7(op.dx), ...encode2x7(op.dy)];
  if (op.kind === 'relx') return [0x82 | (op.flag20 ? 0x20 : 0), ...encode2x7(op.dx)];
  return [0x83 | (op.flag20 ? 0x20 : 0), ...encode2x7(op.dy)];
}

export function encodePathOps(ops: PathOp[]): number[] {
  const out: number[] = [];
  for (const op of ops) out.push(...encodePathOp(op));
  return out;
}

function pushOneCompact(ops: PathOp[], cur: { x: number; y: number }, p: [number, number], curve: boolean) {
  const dx = p[0] - cur.x;
  const dy = p[1] - cur.y;
  if (dx === 0 && dy === 0) return;
  if (dy === 0) ops.push({ kind: 'relx', dx, flag20: true });
  else if (dx === 0) ops.push({ kind: 'rely', dy, flag20: true });
  else ops.push({ kind: 'relxy', dx, dy, flag20: curve });
  cur.x = p[0];
  cur.y = p[1];
}

function pushCompact(ops: PathOp[], cur: { x: number; y: number }, p: [number, number], curve: boolean) {
  const dx = p[0] - cur.x;
  const dy = p[1] - cur.y;
  if (dx === 0 && dy === 0) return;
  const stepsX = Math.abs(dx) <= REL14_LIMIT ? 1 : Math.ceil(Math.abs(dx) / REL14_LIMIT);
  const stepsY = Math.abs(dy) <= REL14_LIMIT ? 1 : Math.ceil(Math.abs(dy) / REL14_LIMIT);
  const steps = Math.max(stepsX, stepsY, 1);
  if (steps === 1) {
    pushOneCompact(ops, cur, p, curve);
    return;
  }
  const ox = cur.x;
  const oy = cur.y;
  for (let i = 1; i <= steps; i++) {
    pushOneCompact(ops, cur, [ox + ((dx * i) / steps) | 0, oy + ((dy * i) / steps) | 0], curve);
  }
  if (cur.x !== p[0] || cur.y !== p[1]) pushOneCompact(ops, cur, p, curve);
}

export function polylinePathOps(start: [number, number], pts: [number, number][], curve: boolean): PathOp[] {
  const ops: PathOp[] = [
    { kind: 'abs', x: start[0], y: start[1] },
    { kind: 'relx', dx: 0, flag20: false },
  ];
  const cur = { x: start[0], y: start[1] };
  for (const p of pts) pushCompact(ops, cur, p, curve);
  return ops;
}

export function polylineAbsA0(start: [number, number], pts: [number, number][]): PathOp[] {
  const ops: PathOp[] = [
    { kind: 'abs', x: start[0], y: start[1] },
    { kind: 'relx', dx: 0, flag20: false },
  ];
  for (const p of pts) ops.push({ kind: 'a0', a: p[0], b: p[1] });
  return ops;
}

export function polylineAxisAligned(start: [number, number], pts: [number, number][]): boolean {
  if (!pts.length) return false;
  let cx = start[0];
  let cy = start[1];
  for (const p of pts) {
    if (p[0] !== cx && p[1] !== cy) return false;
    cx = p[0];
    cy = p[1];
  }
  return true;
}

export function hatchPathOps(segs: [number, number, number, number][]): PathOp[] {
  const out: PathOp[] = [];
  for (let i = 0; i < segs.length; i++) {
    let [x0, y0, x1, y1] = segs[i];
    if (y0 === y1 && x0 > x1) [x0, x1] = [x1, x0];
    out.push({ kind: 'abs', x: x0, y: y0 });
    if (i === 0) out.push({ kind: 'relx', dx: 0, flag20: false });
    out.push({ kind: 'a0', a: x1, b: y1 });
  }
  return out;
}

export function circleStepsMm(rMm: number, tolMm = CURVE_TOLERANCE_MM): number {
  const MIN = 3;
  if (!(rMm > 0) || !(tolMm > 0)) return MIN;
  if (tolMm >= rMm) return MIN;
  const half = Math.acos(Math.max(-1, Math.min(1, 1 - tolMm / rMm)));
  if (!(half > 0)) return MIN;
  return Math.max(MIN, Math.ceil(Math.PI / half));
}

export function sampleCircleUm(cx: number, cy: number, r: number, steps: number): { start: [number, number]; pts: [number, number][] } {
  const n = Math.max(3, steps);
  const start: [number, number] = [cx + r, cy];
  const pts: [number, number][] = [];
  for (let i = 1; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    pts.push([Math.round(cx + r * Math.cos(t)), Math.round(cy + r * Math.sin(t))]);
  }
  return { start, pts };
}

export function fitCircleMm(pts: [number, number][]): { cx: number; cy: number; r: number } | null {
  const n = pts.length;
  if (n < 48) return null;
  const [x0, y0] = pts[0];
  const [x1, y1] = pts[n - 1];
  if (Math.hypot(x0 - x1, y0 - y1) > 0.05) return null;
  const body = pts.slice(0, -1);
  if (body.length < 47) return null;
  let sx = 0;
  let sy = 0;
  for (const p of body) {
    sx += p[0];
    sy += p[1];
  }
  const cx = sx / body.length;
  const cy = sy / body.length;
  let rs = 0;
  const radii = body.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  for (const r of radii) rs += r;
  const r = rs / radii.length;
  if (r < 0.5) return null;
  if (radii.some((ri) => Math.abs(ri - r) / r > 0.02)) return null;
  return { cx, cy, r };
}

export function cutParamsFromLayer(sMin: number, sMax: number, fMmMin: number, engrave: boolean): CutParams {
  const lo = Math.max(0, Math.min(100, sMin));
  const hi = Math.max(lo, Math.min(100, sMax));
  let power14 = 0;
  let power14ch2 = 0;
  if (hi > 0) {
    power14 = perMilleTo14bit((lo * 10) | 0);
    power14ch2 = perMilleTo14bit((hi * 10) | 0);
  }
  let feedSub2 = 0;
  let feedSub4 = 0;
  if (fMmMin > 0) {
    feedSub2 = Math.max(0, ((fMmMin / 60) * 1000 + 0.5) | 0);
    feedSub4 = engrave ? feedSub2 : CUT_FEED_SUB4;
  }
  if (power14 === 0 && power14ch2 === 0) power14ch2 = LCD_POWER_CH2;
  if (feedSub2 === 0) {
    feedSub2 = 7000;
    feedSub4 = CUT_FEED_SUB4;
  }
  return { power14, power14ch2, feedSub2, feedSub4 };
}

export function e011ForLayer(layerId0: number, rank: number): number[] {
  const p = [0, 0, 0, 0, 0, 0, 0, 0];
  p[1] = layerId0 & 0x7f;
  const slot = 3 + 2 * Math.min(2, rank);
  p[slot] = 0x7f;
  return p;
}

function toPlainFile(filename: string, body: number[]): number[] {
  const header = new Array<number>(HEADER_SIZE).fill(0);
  header[0] = MAGIC;
  header[1] = 0x00;
  header[6] = MAGIC;
  header[7] = 0x01;
  const name = sanitizeOutFilename(filename);
  for (let i = 0; i < name.length && i < FILENAME_SIZE; i++) header[8 + i] = name.charCodeAt(i);
  for (let i = 0; i < FILENAME_PAD.length; i++) {
    const at = FILENAME_PAD_AT + i;
    if (header[at] === 0) header[at] = FILENAME_PAD[i];
  }
  const total = HEADER_SIZE + body.length + 4;
  const buf = header.concat(body, TRAILER, [0, 0]);
  const len = encodeU28(total - LENGTH_BIAS);
  buf[2] = len[0];
  buf[3] = len[1];
  buf[4] = len[2];
  buf[5] = len[3];
  const chk = checksum(buf);
  buf[buf.length - 2] = (chk >> 7) & 0x7f;
  buf[buf.length - 1] = chk & 0x7f;
  return buf;
}

export function buildLayeredOut(filename: string, widthMm: number, heightMm: number, layers: JobLayer[]): number[] {
  if (!layers.length) throw new Error('no-path');
  const w = Math.max(1, Math.abs(widthMm));
  const h = Math.max(1, Math.abs(heightMm));
  const first = { ...layers[0], header: { ...layers[0].header, e011: [0, 0, 0, 0, 0, 0, 0, 0] } };
  const prefix = skeletonPrefix(w, h, first.header);
  const body = prefix.concat(encodePathOps(first.ops));
  for (let i = 1; i < layers.length; i++) {
    body.push(...followOnHeader(layers[i].header), ...encodePathOps(layers[i].ops));
  }
  body.push(...BODY_SECTION_END);
  return xorAll(toPlainFile(filename, body));
}

export function decodeOut(data: ArrayLike<number>): { name: string; body: number[]; plain: number[] } {
  if (data.length < HEADER_SIZE + 4) throw new Error('too-short');
  const plain = xorAll(data);
  if (plain[0] !== MAGIC || plain[6] !== MAGIC) throw new Error('bad-magic');
  let end = 8;
  while (end < HEADER_SIZE && plain[end] !== 0 && end < FILENAME_PAD_AT) end++;
  let name = '';
  for (let i = 8; i < end; i++) name += String.fromCharCode(plain[i]);
  const body = plain.slice(HEADER_SIZE, plain.length - 4);
  return { name: name || 'OUT', body, plain };
}

export function inspectExtentsMm(body: number[]): { w: number; h: number } {
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i + 9 <= body.length; i++) {
    if (body[i] !== 0xe3 || body[i + 1] !== 0x01) continue;
    const units = decode5x7(body, i + 4);
    if (units === null) continue;
    const abs = Math.abs(units);
    if (body[i + 2] === 0x00) maxX = Math.max(maxX, abs);
    else if (body[i + 2] === 0x01) maxY = Math.max(maxY, abs);
    i += 8;
  }
  return { w: maxX / 1000, h: maxY / 1000 };
}

/** True if the Start-tail bytes appear in logical form. */
export function containsStartTail(logical: ArrayLike<number>): boolean {
  for (let i = 0; i + 4 <= logical.length; i++) {
    if (logical[i] === 0xe1 && logical[i + 1] === 0x04 && logical[i + 2] === 0xd1 && logical[i + 3] === 0x00) return true;
  }
  return false;
}

export function polygonHatchSegsMm(pts: [number, number][], pitchMm: number): [[number, number], [number, number]][] {
  if (pts.length < 3) return [];
  let ymin = Infinity;
  let ymax = -Infinity;
  for (const p of pts) {
    ymin = Math.min(ymin, p[1]);
    ymax = Math.max(ymax, p[1]);
  }
  const edges: [number, number, number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a[1] === b[1]) continue;
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    const x0 = a[1] < b[1] ? a[0] : b[0];
    const dxdy = (b[0] - a[0]) / (b[1] - a[1]);
    edges.push([y0, y1, x0, dxdy]);
  }
  const out: [[number, number], [number, number]][] = [];
  const pitch = Math.max(0.01, pitchMm);
  for (let y = ymin + pitch * 0.5; y < ymax; y += pitch) {
    const xs: number[] = [];
    for (const [y0, y1, x0, dxdy] of edges) {
      if (y0 <= y && y1 > y) xs.push(x0 + (y - y0) * dxdy);
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 1e-4) out.push([[Math.min(xs[i], xs[i + 1]), y], [Math.max(xs[i], xs[i + 1]), y]]);
    }
  }
  return out;
}
