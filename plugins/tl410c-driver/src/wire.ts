// TL-410C live serial codec. Logical TX is XOR 0x63; RX in captures is plaintext.
// Units on the wire are micrometres. Names follow documented opcodes only.

export const XOR_KEY = 0x63;
export const STEP_AXIS_X = 0x02;
export const STEP_AXIS_Y = 0x01;
export const STEP_PARAM0_Y = 0x01;
export const STEP_AXIS_UNSAFE = 0x03;
export const MAX_JOG_UM = 50_000;

const HEX2 = Array.from({ length: 256 }, (_, i) => (i < 16 ? '0' : '') + i.toString(16));

export function hexBytes(b: ArrayLike<number>): string {
  const parts = new Array<string>(b.length);
  for (let i = 0; i < b.length; i++) parts[i] = HEX2[b[i] & 0xff];
  return parts.join('');
}

export function xorWire(logical: ArrayLike<number>, key = XOR_KEY): number[] {
  const out = new Array<number>(logical.length);
  for (let i = 0; i < logical.length; i++) out[i] = (logical[i] ^ key) & 0xff;
  return out;
}

/** Vendor `(int)(mm * 1000.0 + 0.5)` toward-zero cast. −1.0 mm → −999 µm. */
export function vendorMmToUm(mm: number): number {
  return (mm * 1000 + 0.5) | 0;
}

export function encode5x7(value: number): number[] {
  const v = value | 0;
  return [(v >> 28) & 0x7f, (v >> 21) & 0x7f, (v >> 14) & 0x7f, (v >> 7) & 0x7f, v & 0x7f];
}

export function decode5x7(b: ArrayLike<number>, off = 0): number | null {
  if (off + 5 > b.length) return null;
  let v = 0;
  for (let i = 0; i < 5; i++) v = (v << 7) | (b[off + i] & 0x7f);
  return (v << 1) >> 1;
}

export function encode2x7(value: number): number[] {
  const v = value | 0;
  return [(v >> 7) & 0x7f, v & 0x7f];
}

export function decode2x7(b: ArrayLike<number>, off = 0): number | null {
  if (off + 2 > b.length) return null;
  const v = ((b[off] & 0x7f) << 7) | (b[off + 1] & 0x7f);
  return (v << 18) >> 18;
}

function packParamId(id: number): [number, number] {
  return [(id >> 7) & 0x7f, id & 0x7f];
}

export function unpackParamId(hi: number, lo: number): number {
  return ((hi & 0x7f) << 7) | (lo & 0x7f);
}

export const encodeKeepalive = () => [0xd1, 0x09];
export const encodeDisconnect = () => [0xd1, 0x0a];
export const encodeReadPosition = () => [0xd1, 0x12];
export const encodeStop = () => [0xd1, 0x01];
export const encodePause = () => [0xd1, 0x02];
export const encodeResume = () => [0xd1, 0x03];
export const encodeStatusCe = () => [0xce];

export function encodeD4Read(id: number): number[] {
  const [hi, lo] = packParamId(id);
  return [0xd4, 0x00, hi, lo];
}

export function encodeConnectParamReads(): number[] {
  return [...encodeD4Read(0x26), ...encodeD4Read(0x36)];
}

export const encodeReadVersion = () => encodeD4Read(0x2ff);

export function encodeAxisStep(param0: number, axis: number, deltaUm: number): number[] {
  if (axis === STEP_AXIS_UNSAFE) throw new Error('axis 0x03 rejected');
  return [0xd2, param0 & 0xff, axis & 0xff, ...encode5x7(deltaUm)];
}

function encodeSpeed14_0x2b(v: number): number[] {
  let i = ((v | 0) << 14) / 100;
  i = i | 0;
  if (i < 0) i = 0;
  if (i > 0x3fff) i = 0x3fff;
  return [(i >> 7) & 0x7f, i & 0x7f];
}

function encodeC5SpeedPrefix(leadUm: number, speedPercent: number): number[] {
  const out = [0xc5, 0x02, ...encode5x7(leadUm)];
  const tags: [number, number][] = [
    [0xc0, 0x01],
    [0xc0, 0x02],
    [0xc0, 0x08],
    [0xc0, 0x03],
  ];
  const sp = encodeSpeed14_0x2b(speedPercent);
  for (const tag of tags) out.push(tag[0], tag[1], sp[0], sp[1]);
  return out;
}

/** Absolute work move: C5/C0 prefix + 0x85 + two 35-bit µm. */
export function encodeAbsMove(xUm: number, yUm: number, speedPercent: number): number[] {
  return [...encodeC5SpeedPrefix(0, speedPercent), 0x85, ...encode5x7(xUm), ...encode5x7(yUm)];
}

export function decodePosition(plain: ArrayLike<number>): { x: number; y: number } | null {
  if (plain.length < 12 || plain[0] !== 0xd1 || plain[1] !== 0x12) return null;
  const x = decode5x7(plain, 2);
  const y = decode5x7(plain, 7);
  if (x === null || y === null) return null;
  return { x, y };
}

export function decodeD4Value(plain: ArrayLike<number>, off = 0): { id: number; value: number } | null {
  if (off + 9 > plain.length || plain[off] !== 0xd4 || plain[off + 1] !== 0x01) return null;
  const id = unpackParamId(plain[off + 2], plain[off + 3]);
  const value = decode5x7(plain, off + 4);
  if (value === null) return null;
  return { id, value };
}

export function decodeVersion(plain: ArrayLike<number>): string[] | null {
  if (plain.length < 9 || plain[0] !== 0xd4 || plain[1] !== 0x01) return null;
  if (unpackParamId(plain[2], plain[3]) !== 0x2ff) return null;
  const fields: string[] = [];
  let cur = '';
  for (let i = 4; i < plain.length; i++) {
    const b = plain[i];
    if (b === 0x00 || b === 0xff) {
      if (cur) {
        fields.push(cur);
        cur = '';
      }
      continue;
    }
    if (b >= 32 && b < 127) cur += String.fromCharCode(b);
    else if (cur) {
      fields.push(cur);
      cur = '';
    }
  }
  if (cur) fields.push(cur);
  return fields;
}

export function clampJogUm(um: number): number {
  if (um > MAX_JOG_UM) return MAX_JOG_UM;
  if (um < -MAX_JOG_UM) return -MAX_JOG_UM;
  return um;
}

/** Axis Control speed percent from feed mm/min. 3000 mm/min → 100%. Missing → 100%. */
export function feedToSpeedPct(feedMmMin: number): number {
  if (Number.isFinite(feedMmMin) && feedMmMin > 0) {
    return Math.max(5, Math.min(100, Math.round(feedMmMin / 30)));
  }
  return 100;
}

export type Origin = 'top-right' | 'top-left' | 'bottom-left' | 'bottom-right';

export function flipAxes(origin: Origin): [boolean, boolean] {
  if (origin === 'top-left') return [false, true];
  if (origin === 'bottom-left') return [false, false];
  if (origin === 'bottom-right') return [true, false];
  return [true, true];
}

export function toWireAbs(origin: Origin, bedW: number, bedH: number, x: number, y: number): [number, number] {
  const [fx, fy] = flipAxes(origin);
  return [fx ? bedW - x : x, fy ? bedH - y : y];
}

export function fromWireAbs(origin: Origin, bedW: number, bedH: number, x: number, y: number): [number, number] {
  return toWireAbs(origin, bedW, bedH, x, y);
}

export function toWireRel(origin: Origin, dx: number, dy: number): [number, number] {
  const [fx, fy] = flipAxes(origin);
  return [fx ? -dx : dx, fy ? -dy : dy];
}

export function parseOrigin(v: unknown): Origin {
  if (v === 'top-left' || v === 'bottom-left' || v === 'bottom-right' || v === 'top-right') return v;
  return 'top-right';
}
