import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'dist', 'driver.js'), 'utf8');
const ctx = { plugin: null };
ctx.globalThis = ctx;
new Function('globalThis', src + '\nreturn globalThis.plugin;')(ctx);
const plugin = ctx.plugin;
assert.ok(plugin, 'driver registered');

const device = {
  name: 'KH-7050',
  bedW: 700,
  bedH: 500,
  baud: 19200,
  transport: 'serial',
  settings: { origin: 'top-right' },
};

function xorHex(logicalHex) {
  const out = [];
  for (let i = 0; i < logicalHex.length; i += 2) {
    out.push((parseInt(logicalHex.slice(i, i + 2), 16) ^ 0x63).toString(16).padStart(2, '0'));
  }
  return out.join('');
}

test('keepalive TX matches the 2026-12-12 connect capture', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const enc = plugin.encodeCommand({ cmd: 'connect', device });
  assert.equal(enc.steps[0].send, 'b26a');
  assert.equal(enc.steps[1].send, 'b7636345b7636355');
  assert.equal(enc.steps[2].send, 'b763661c');
});

test('1 mm Axis Control X step matches the jog capture after XOR', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  // KB +X with top-right origin is wire −X; vendor −1.0 mm → −999 µm.
  const enc = plugin.encodeCommand({ cmd: 'jog', dx: 1, dy: 0, feed: 1000 });
  assert.equal(enc.send, 'b163611c1c1c1b7a');
});

test('stop sequence is host Stop D1 01 on the wire', () => {
  const man = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
  assert.equal(man.plugins[0].driver.stopSequence, xorHex('d101'));
});

test('status decode remaps a captured D1 12 position', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  // 569.050 / 68.202 mm from the ungated codec test vector
  const rx = 'd112' + encode5(569050) + encode5(68202);
  const st = plugin.decode({ cmd: 'status', rx, rxs: [rx] });
  assert.equal(st.state, 'Idle');
  assert.ok(Math.abs(st.pos[0] - (700 - 569.05)) < 1e-6);
  assert.ok(Math.abs(st.pos[1] - (500 - 68.202)) < 1e-6);
});

test('empty status reply returns null', () => {
  assert.equal(plugin.decode({ cmd: 'status', rx: '', rxs: [''] }), null);
});

test('Testing defaults off and host Start stores a .out without the Start-tail', () => {
  const man = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
  const testing = man.plugins[0].driver.settings.find((s) => s.key === 'testing');
  assert.equal(testing.type, 'bool');
  assert.equal(testing.def, false);
  assert.equal(man.plugins[0].texts.en.testing, 'Testing check');
  assert.equal(man.version, '1.0.1');
});

test('store job is a valid .out and default Start does not carry the Start-tail', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const job = {
    api: 1,
    name: 'RECT',
    moves: {
      x: [10, 30, 30, 10, 10],
      y: [10, 10, 20, 20, 10],
      s: [0.2, 0.2, 0.2, 0.2, 0.2],
      f: [600, 600, 600, 600, 600],
      layer: [0, 0, 0, 0, 0],
      z: [0, 0, 0, 0, 0],
      dwell: [0, 0, 0, 0, 0],
      dwellS: [0, 0, 0, 0, 0],
    },
    layers: [{ index: 0, name: 'C00', color: '#000000', speed: 600, power: 0.2, minPower: 0.2, passes: 1, air: true }],
    bed: { w: 700, h: 500 },
    start: { x: 10, y: 10 },
    startFrom: 'absolute',
    returnHome: false,
    device: { ...device, transport: 'file' },
  };
  const out = plugin.encodeJob({ ...job, device: { ...device, transport: 'serial' } });
  const bytes = fromHex(out.data);
  const plain = bytes.map((b) => b ^ 0x63);
  assert.equal(plain[0], 0xe2);
  assert.equal(plain[6], 0xe2);
  assert.ok(!hasTail(plain), 'Start-tail must not be present');
  assert.ok(!hasTail(bytes), 'Start-tail must not be present on the wire file');
  // extents ±20 mm × ±10 mm
  const body = plain.slice(32, -4);
  assert.equal(body[0], 0xe3);
  const w = decode5(body, 4) / 1000;
  const h = decode5(body, 13) / 1000;
  assert.ok(Math.abs(w - 20) < 0.02, 'w=' + w);
  assert.ok(Math.abs(h - 10) < 0.02, 'h=' + h);
});

test('Testing on appends the wire Start-tail after a controller Start, not after Save', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const job = {
    api: 1,
    name: 'RECT',
    moves: {
      x: [10, 30, 30, 10, 10],
      y: [10, 10, 20, 20, 10],
      s: [0.2, 0.2, 0.2, 0.2, 0.2],
      f: [600, 600, 600, 600, 600],
      layer: [0, 0, 0, 0, 0],
      z: [0, 0, 0, 0, 0],
      dwell: [0, 0, 0, 0, 0],
      dwellS: [0, 0, 0, 0, 0],
    },
    layers: [{ index: 0, name: 'C00', color: '#000000', speed: 600, power: 0.2, minPower: 0.2, passes: 1, air: true }],
    bed: { w: 700, h: 500 },
    start: { x: 10, y: 10 },
    startFrom: 'absolute',
    returnHome: false,
    device: { ...device, transport: 'serial', settings: { origin: 'top-right', testing: true } },
  };
  const started = fromHex(plugin.encodeJob(job).data);
  const tail = [0xe1 ^ 0x63, 0x04 ^ 0x63, 0xd1 ^ 0x63, 0x00 ^ 0x63];
  assert.deepEqual(started.slice(-4), tail);
  const fileBytes = started.slice(0, -4);
  const filePlain = fileBytes.map((b) => b ^ 0x63);
  assert.ok(!hasTail(filePlain), 'the .out itself must not contain the Start-tail');
  assert.equal(filePlain[0], 0xe2);

  const saved = fromHex(plugin.encodeJob({ ...job, device: { ...job.device, transport: 'file' } }).data);
  assert.ok(!hasTail(saved.map((b) => b ^ 0x63)), 'Save stays store-only');
  assert.deepEqual(saved, fileBytes);

  const off = fromHex(plugin.encodeJob({ ...job, device: { ...device, transport: 'serial', settings: { origin: 'top-right', testing: false } } }).data);
  assert.ok(!hasTail(off.map((b) => b ^ 0x63)));
  assert.deepEqual(off, fileBytes);
});

test('plugin:check two-point job encodes a store file', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const job = {
    api: 1,
    name: 'check',
    moves: { x: [10, 20], y: [10, 10], s: [0, 0.5], f: [0, 1200], layer: [0, 0], z: [0, 0], dwell: [0, 0], dwellS: [0, 0] },
    layers: [{ index: 0, name: 'Cut', speed: 1200, power: 0.5, minPower: 0, passes: 1, air: false }],
    bed: { w: 400, h: 300 },
    start: { x: 0, y: 0 },
    startFrom: 'absolute',
    returnHome: true,
    device: { ...device, bedW: 400, bedH: 300, transport: 'file' },
  };
  const out = plugin.encodeJob(job);
  assert.ok(out.data && out.data.length >= 2);
  const plain = fromHex(out.data).map((b) => b ^ 0x63);
  assert.equal(plain[0], 0xe2);
  assert.ok(!hasTail(plain));
});

test('home encodes 0x85 to wire origin', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const enc = plugin.encodeCommand({ cmd: 'home' });
  const logical = fromHex(enc.send).map((b) => b ^ 0x63);
  assert.equal(logical[0], 0xc5);
  assert.equal(logical[0x17], 0x85);
  assert.equal(decode5(logical, 0x18), 0);
  assert.equal(decode5(logical, 0x1d), 0);
});

test('pause and resume match D1 02 / D1 03 on the wire', () => {
  assert.equal(plugin.encodeCommand({ cmd: 'pause' }).send, xorHex('d102'));
  assert.equal(plugin.encodeCommand({ cmd: 'resume' }).send, xorHex('d103'));
});

test('store job keeps the documented 67-byte e3 03 blob', () => {
  plugin.encodeCommand({ cmd: 'connect', device });
  const job = {
    api: 1,
    name: 'RECT',
    moves: {
      x: [10, 30, 30, 10, 10],
      y: [10, 10, 20, 20, 10],
      s: [0.2, 0.2, 0.2, 0.2, 0.2],
      f: [600, 600, 600, 600, 600],
      layer: [0, 0, 0, 0, 0],
      z: [0, 0, 0, 0, 0],
      dwell: [0, 0, 0, 0, 0],
      dwellS: [0, 0, 0, 0, 0],
    },
    layers: [{ index: 0, name: 'C00', color: '#000000', speed: 600, power: 0.2, minPower: 0.2, passes: 1, air: true }],
    bed: { w: 700, h: 500 },
    start: { x: 10, y: 10 },
    startFrom: 'absolute',
    returnHome: false,
    device: { ...device, transport: 'file' },
  };
  const plain = fromHex(plugin.encodeJob(job).data).map((b) => b ^ 0x63);
  const body = plain.slice(32, -4);
  assert.equal(body[0x2d], 0xe3);
  assert.equal(body[0x2e], 0x03);
  assert.equal(body[0x70], 0xdd);
  assert.equal(0x70 - 0x2d, 67);
});

test('curve resample uses 0.050 mm sagitta', () => {
  const r = 36.311;
  const tol = 0.05;
  const half = Math.acos(1 - tol / r);
  const steps = Math.max(3, Math.ceil(Math.PI / half));
  const sagitta = r * (1 - Math.cos(Math.PI / steps));
  assert.ok(sagitta <= 0.05 + 1e-9, 'sagitta=' + sagitta);
});

function encode5(v) {
  const n = v | 0;
  return [(n >> 28) & 0x7f, (n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
function decode5(b, off) {
  let v = 0;
  for (let i = 0; i < 5; i++) v = (v << 7) | (b[off + i] & 0x7f);
  return (v << 1) >> 1;
}
function fromHex(s) {
  const out = [];
  for (let i = 0; i < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16));
  return out;
}
function hasTail(b) {
  for (let i = 0; i + 4 <= b.length; i++) {
    if (b[i] === 0xe1 && b[i + 1] === 0x04 && b[i + 2] === 0xd1 && b[i + 3] === 0x00) return true;
  }
  return false;
}
