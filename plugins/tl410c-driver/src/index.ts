// KizamuBeam driver plugin for the TopWisdom TL-410C (KH-7050 shop machine).
// The app keeps the serial port, Stop, work-area checks and the laser lock.
// This file only encodes/decodes bytes. Host Start stores the path .out.
// Start-tail E1 04 D1 00 is appended only when the Testing device setting is on
// and the job is sent to the controller. Save (transport file) stays store-only.
import {
  defineDriver,
  fromHex,
  hex,
  type DriverCommand,
  type DriverDevice,
  type DriverEncoded,
  type DriverJob,
  type DriverReply,
  type DriverStatus,
  type DriverStep,
} from '../../../sdk/ts';
import {
  CURVE_TOLERANCE_MM,
  ENGRAVE_HATCH_PITCH_MM,
  buildLayeredOut,
  circleStepsMm,
  cutParamsFromLayer,
  e011ForLayer,
  fitCircleMm,
  hatchPathOps,
  mmToUnits,
  polygonHatchSegsMm,
  polylineAbsA0,
  polylineAxisAligned,
  polylinePathOps,
  sampleCircleUm,
  type JobLayer,
  type PathOp,
} from './out';
import {
  STEP_AXIS_X,
  STEP_AXIS_Y,
  STEP_PARAM0_Y,
  clampJogUm,
  decodeD4Value,
  decodePosition,
  decodeVersion,
  encodeAbsMove,
  encodeAxisStep,
  encodeConnectParamReads,
  encodeKeepalive,
  encodePause,
  encodeReadPosition,
  encodeReadVersion,
  encodeResume,
  feedToSpeedPct,
  fromWireAbs,
  parseOrigin,
  toWireAbs,
  toWireRel,
  vendorMmToUm,
  xorWire,
  type Origin,
} from './wire';

let origin: Origin = 'top-right';
let bedW = 700;
let bedH = 500;
let paused = false;

/** Logical Start-tail. Documented; sent only when Testing is on. */
const START_TAIL = [0xe1, 0x04, 0xd1, 0x00];

const wireHex = (logical: ArrayLike<number>) => hex(xorWire(logical));

function applyDevice(device: DriverDevice | undefined) {
  if (!device) return;
  origin = parseOrigin(device.settings?.origin);
  if (device.bedW > 1) bedW = device.bedW;
  if (device.bedH > 1) bedH = device.bedH;
}

/** Start-tail follows the stored file only for a controller job with Testing on. */
function wantHostStartTail(device: DriverDevice | undefined): boolean {
  if (!device || device.transport === 'file') return false;
  return device.settings?.testing === true;
}

function step(logical: ArrayLike<number>, replyBytes = 0, replyMs = 500): DriverStep {
  const s: DriverStep = { send: wireHex(logical) };
  if (replyBytes > 0) {
    s.replyBytes = replyBytes;
    s.replyMs = replyMs;
  }
  return s;
}

function connectSteps(): DriverEncoded {
  return {
    steps: [
      step(encodeKeepalive(), 0, 200),
      step(encodeConnectParamReads(), 18, 900),
      step(encodeReadVersion(), 64, 900),
    ],
  };
}

function jogSteps(dxMm: number, dyMm: number): DriverEncoded {
  const [wx, wy] = toWireRel(origin, dxMm, dyMm);
  const dx = clampJogUm(vendorMmToUm(wx));
  const dy = clampJogUm(vendorMmToUm(wy));
  const steps: DriverStep[] = [];
  if (dx !== 0) steps.push(step(encodeAxisStep(0x00, STEP_AXIS_X, dx), 8, 900));
  if (dy !== 0) steps.push(step(encodeAxisStep(STEP_PARAM0_Y, STEP_AXIS_Y, dy), 8, 900));
  if (!steps.length) return step(encodeReadPosition(), 12, 900);
  return steps.length === 1 ? steps[0] : { steps };
}

function absGoto(xMm: number, yMm: number, feed: number): DriverStep {
  const [wx, wy] = toWireAbs(origin, bedW, bedH, xMm, yMm);
  const xUm = Math.max(0, Math.min(vendorMmToUm(bedW), vendorMmToUm(wx)));
  const yUm = Math.max(0, Math.min(vendorMmToUm(bedH), vendorMmToUm(wy)));
  return step(encodeAbsMove(xUm, yUm, feedToSpeedPct(feed)), 16, 900);
}

type Acc = {
  polys: [number, number][][];
  poly: [number, number][];
  hatch: [[number, number], [number, number]][];
  sMax: number;
  sMin: number;
  fMax: number;
};

function newAcc(): Acc {
  return { polys: [], poly: [], hatch: [], sMax: 0, sMin: 100, fMax: 0 };
}

function flushPoly(acc: Acc) {
  // A single horizontal cut is a path, not a hatch fill. Hatch reconstruction
  // still runs later for closed engrave outlines.
  if (acc.poly.length >= 2) acc.polys.push(acc.poly);
  acc.poly = [];
}

function jobLayers(job: DriverJob): { layers: JobLayer[]; minX: number; minY: number; maxX: number; maxY: number } {
  const byLayer = new Map<number, Acc>();
  const m = job.moves;
  const n = m.x.length;
  let cx = job.start?.x ?? 0;
  let cy = job.start?.y ?? 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const consider = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };

  for (let i = 0; i < n; i++) {
    const nx = m.x[i];
    const ny = m.y[i];
    const s = m.s[i] ?? 0;
    const f = m.f[i] ?? 0;
    const layer = m.layer[i] ?? 0;
    const cut = f > 0 && s > 0;
    let acc = byLayer.get(layer);
    if (!acc) {
      acc = newAcc();
      byLayer.set(layer, acc);
    }
    if (cut) {
      acc.sMax = Math.max(acc.sMax, s * 100);
      acc.sMin = Math.min(acc.sMin, s * 100);
      acc.fMax = Math.max(acc.fMax, f);
      if (!acc.poly.length) acc.poly.push([cx, cy]);
      acc.poly.push([nx, ny]);
      consider(cx, cy);
      consider(nx, ny);
    } else {
      flushPoly(acc);
    }
    cx = nx;
    cy = ny;
  }
  for (const acc of byLayer.values()) flushPoly(acc);

  if (!Number.isFinite(minX)) throw new Error('no-cut-moves');

  const originMm: [number, number] = [minX, minY];
  const ids = [...byLayer.keys()].sort((a, b) => a - b);
  const built: { id: number; engrave: boolean; layer: JobLayer }[] = [];

  for (const [id, acc] of byLayer) {
    if (!acc.polys.length && !acc.hatch.length) continue;
    const engrave = acc.hatch.length > 0;
    const spec = job.layers.find((l) => l.index === id);
    const sMax = spec ? spec.power * 100 : acc.sMax;
    const sMin = spec ? spec.minPower * 100 : acc.sMin;
    const f = spec ? spec.speed : acc.fMax;
    const ops: PathOp[] = [];
    const local = (p: [number, number]): [number, number] => [mmToUnits(p[0] - originMm[0]), mmToUnits(p[1] - originMm[1])];

    for (const pts of acc.polys) {
      const fit = fitCircleMm(pts);
      if (fit) {
        const steps = circleStepsMm(fit.r, CURVE_TOLERANCE_MM);
        const c = local([fit.cx, fit.cy]);
        const sampled = sampleCircleUm(c[0], c[1], mmToUnits(fit.r), steps);
        ops.push(...polylinePathOps(sampled.start, sampled.pts, true));
        continue;
      }
      const start = local(pts[0]);
      const rest = pts.slice(1).map(local);
      if (polylineAxisAligned(start, rest)) ops.push(...polylineAbsA0(start, rest));
      else ops.push(...polylinePathOps(start, rest, true));
    }

    let hatch = acc.hatch;
    if (engrave) {
      const closed = acc.polys.filter((p) => p.length >= 3 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) <= 0.05);
      const expected = closed.reduce((n, p) => n + polygonHatchSegsMm(p, ENGRAVE_HATCH_PITCH_MM).length, 0);
      if (!(hatch.length >= 10 && hatch.length * 2 >= expected)) {
        hatch = closed.flatMap((p) => polygonHatchSegsMm(p, ENGRAVE_HATCH_PITCH_MM));
      }
    }
    if (hatch.length) {
      const segs: [number, number, number, number][] = hatch.map(([a, b]) => {
        const p0 = local(a);
        const p1 = local(b);
        return [p0[0], p0[1], p1[0], p1[1]];
      });
      ops.push(...hatchPathOps(segs));
    }
    if (!ops.length) continue;
    const rank = ids.indexOf(id);
    built.push({
      id,
      engrave,
      layer: {
        header: {
          cdSub: engrave ? 2 : 0,
          e011: e011ForLayer(Math.max(0, id), Math.max(0, rank)),
          cut: cutParamsFromLayer(sMin, sMax, f, engrave),
        },
        ops,
      },
    });
  }

  built.sort((a, b) => Number(a.engrave) - Number(b.engrave));
  const layers = built.map((b) => b.layer);
  if (!layers.length) throw new Error('no-path');
  return { layers, minX, minY, maxX, maxY };
}

defineDriver({
  encodeCommand(c: DriverCommand): DriverEncoded {
    switch (c.cmd) {
      case 'connect':
        applyDevice(c.device);
        paused = false;
        return connectSteps();
      case 'status':
        return step(encodeReadPosition(), 12, 900);
      case 'jog':
        return jogSteps(c.dx, c.dy);
      case 'move':
        return absGoto(c.x, c.y, c.feed);
      case 'home':
        // Panel work origin is wire (0,0), not the front-left bed corner.
        return step(encodeAbsMove(0, 0, 100), 16, 900);
      case 'pause':
        paused = true;
        return step(encodePause(), 0, 200);
      case 'resume':
        paused = false;
        return step(encodeResume(), 0, 200);
    }
    return null;
  },

  decode(r: DriverReply): DriverStatus | null {
    if (r.cmd === 'connect') {
      const params = fromHex(r.rxs[1] || r.rx);
      const ver = fromHex(r.rxs[2] || '');
      const a = decodeD4Value(params, 0);
      const b = decodeD4Value(params, 9);
      const fields = decodeVersion(ver);
      if (!a || a.id !== 0x26 || !b || b.id !== 0x36) return { ok: false, message: 'TL-410C bed read failed' };
      if (!fields || !fields.length) return { ok: false, message: 'TL-410C version read failed' };
      return { ok: true, message: fields.join(' ') };
    }
    if (r.cmd === 'status') {
      const pos = decodePosition(fromHex(r.rx));
      if (!pos) return null;
      const [x, y] = fromWireAbs(origin, bedW, bedH, pos.x / 1000, pos.y / 1000);
      return { state: paused ? 'Hold' : 'Idle', pos: [x, y] };
    }
    if (r.cmd === 'pause') return { state: 'Hold' };
    if (r.cmd === 'resume') return { state: 'Idle' };
    return null;
  },

  encodeJob(job: DriverJob) {
    applyDevice(job.device);
    const built = jobLayers(job);
    const w = Math.max(1, built.maxX - built.minX);
    const h = Math.max(1, built.maxY - built.minY);
    const bytes = buildLayeredOut(job.name || 'KIZAMU', w, h, built.layers);
    // The .out itself never contains the tail. When Testing is on, the host write
    // carries the wire Start-tail after the file, matching ungated Start.
    if (wantHostStartTail(job.device)) bytes.push(...xorWire(START_TAIL));
    return { data: hex(bytes) };
  },
});
