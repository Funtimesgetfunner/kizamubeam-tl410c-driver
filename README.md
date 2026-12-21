# KizamuBeam TL-410C driver plugin

Author: **Funtimesgetfunner**

GPL-3.0-or-later. This is a KizamuBeam **driver plugin** for TopWisdom TL-410C controllers (shop machine: KH-7050). It translates app commands and store/upload jobs into serial bytes. The app keeps the port, Stop, work-area checks and the laser lock.

This pass did **not** run hardware tests. No COM3 session, no motion, no tube, no SSH.

## What works (software / unit tests)

- Serial 19200 8N1. Work area default 700 × 500 mm.
- Connect handshake: keepalive `D1 09`, bed reads `0x26`/`0x36`, version `0x2FF`.
- Status/position from `D1 12`. Origin remap matches the ungated built-in driver (default top-right).
- Relative jog: Axis Control `D2` (X axis `0x02`, Y axis `0x01` with `param0=1`). 50 mm clamp per command. Axis `0x03` is never sent.
- Absolute move and home: `0x2C` / `0x85`. Home seeks the panel work origin at wire `(0,0)`.
- Pause / resume TX: `D1 02` / `D1 03`.
- Stop: host `stopSequence` is the wire form of `D1 01` (`b2 62`).
- `encodeJob` writes a store/upload `.out` (same role as ungated Save / “In Steuerung speichern”). Curve circles are resampled at **0.050 mm** sagitta.
- Curve/path packing uses documented `0x80`/`0x81`/`0x82`/`0x83`/`0xa0`/`0xa1` records.

## What does not work, or is not offered

- The plugin cannot open the serial port, set DTR, or talk Ethernet. Framing is serial raw chunks of 256 bytes with no ACK (serial `.out` pull has no type-4 ACK).
- **Start / Job fire stays off.** `encodeJob` never appends Start-tail `E1 04 D1 00` and never sends other `E1` opcodes. After a host job write the file is stored; panel Start is the fire path.
- Host `job` still waits until status is Idle. Store-only upload does not start a cut, so the host can treat the transfer as finished while the panel still holds the file.
- `CE` Idle/Run mapping is unconfirmed, so status reports Idle (or Hold after Pause) plus `D1 12` position, matching the ungated driver’s host state more than a DSP enum.
- Ethernet 50-byte file frames, USB framed transfer, `0x2B` / 机器原点, `$X` soft reset, and disconnect teardown are outside the plugin contract.
- Live fire, non-zero tube power, and cut-time Stop/Pause are untested here.
- Panel LCD does not follow host OnlineOperate; no LCD-refresh opcode is claimed.

## Confirmed protocol facts used

- TX XOR `0x63`; RX plaintext in captures.
- Connect capture bytes: `B2 6A`, `B7 63 63 45 B7 63 63 55`, `B7 63 66 1C`.
- Position `D1 12` + two 35-bit µm values. Scale mm × 1000.
- Jog capture: logical `D2 00 02` + −999 µm → wire `B1 63 61 1C 1C 1C 1B 7A`.
- Absolute `0x85` moves and home to `(0,0)` are live-proven on the shop controller in earlier work; this pass only re-encodes those bytes.
- `.out` container, ±`e3 01` extents, `c5` feed, `c0` power table, and path opcodes as recorded in the public TL-410 notes.

Unknown opcodes stay unnamed. This repository does not include vendor binaries, decompiled vendor code, or disassembly dumps.

## Capabilities declared

`status`, `jog`, `move`, `home`, `pause`, `job`, `upload`.

`job` + `upload` + `file.ext=out` encode a **store/upload** file. The ungated built-in driver can store without Start; this plugin does the same and omits the Start-tail.

## Contract limits for this controller

- No `stop` or `fire` command; Stop is the manifest sequence.
- Connect is multi-step; keepalive often has no reply.
- Serial upload settle/drain between chunks is host-side; the plugin only supplies bytes.
- `startFrom: user` is treated like `current` (contract).
- Document/geometry stay in the app; this repo is device-byte translation only. Units are mm in the plugin API and µm on the wire. The driver does not retry physical operations.

## Build

```bash
npm install
npm test
npm run pack -- plugins/tl410c-driver
```

The pack is `plugins/tl410c-driver/dist/io.github.funtimesgetfunner.tl410c-driver.kzp`.

SDK and pack scripts are vendored from [KizamuBeam/kizamubeam-plugins](https://github.com/KizamuBeam/kizamubeam-plugins) (GPL-3.0-or-later). See `NOTICE`.

A TL-410C virtual serial controller lives in a separate KizamuBeam Virtual Machine fork (`kizamubeam-vm`). A driver plugin only translates bytes; it is not a virtual machine.

Optional catalogue-style check, from a KizamuBeam checkout:

```bash
npm run plugin:check /path/to/kizamubeam-tl410c-driver/plugins/tl410c-driver
```

## Install (laser stays locked)

KizamuBeam 2.9.31 or later: **File → Extensions → Install** the `.kzp`. Create a device with firmware **Driver plugin**, this driver, serial 19200. A driver that is not from the signed catalogue starts with the laser locked.

## Guide steps done in this pass

| Step | Result |
| --- | --- |
| plugin-development.md §§1, 2, 4 | Layout, manifest, pack |
| driver-development.md §§3–7.1–7.2 | Template layout, encoder unit tests |
| `npm test` / pack | Run in this repo |
| `plugin:check` | Passed against KizamuBeam 2.9.31 |
| Simulated controller / in-app / laser | **Not done** in this plugin pass |
| Hardware | **Not done** |

## Sources

1. Existing TL-410C driver on `Funtimesgetfunner/kizamubeam-tl410c` branch `ungated`
2. [Funtimesgetfunner/tl410-protocol](https://github.com/Funtimesgetfunner/tl410-protocol) notes and `OPCODES.md`
3. [driver-development.md](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/driver-development.md), [plugin-development.md](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/plugin-development.md), [driver-plugins.md](https://github.com/KizamuBeam/kizamubeam/blob/main/docs/driver-plugins.md)
4. [KizamuBeam issue 384](https://github.com/KizamuBeam/kizamubeam/issues/384) module split, explicit units, no automatic retry of physical operations
