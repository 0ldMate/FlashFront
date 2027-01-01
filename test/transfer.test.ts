import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferAll } from '../src/camera/transfer';

// A pretend camera on a virtual clock. `shared` = one request at a time (a second one waits),
// otherwise each connection gets its own `bps` up to `cap` in total.
function fakeCamera(o: { bps: number; cap: number; size?: number; failWhenParallel?: boolean; failItems?: Record<number, number> }) {
  let t = 0, seq = 0, peak = 0;
  const active = new Map<number, { left: number; resolve: (n: number) => void }>();
  const size = o.size ?? 1000;
  const fails = { ...o.failItems };
  let ticking = false;
  const tick = () => {
    if (ticking) return;
    ticking = true;
    setImmediate(() => {
      ticking = false;
      if (!active.size) return;
      const each = Math.min(o.bps, o.cap / active.size) / 1000;
      const dt = Math.min(...[...active.values()].map((a) => a.left / each));
      t += dt;
      for (const [k, a] of active) { a.left -= each * dt; if (a.left <= 1e-6) { active.delete(k); a.resolve(size); } }
      tick();
    });
  };
  return {
    now: () => t, peak: () => peak,
    fetch: (item: number) => new Promise<number>((resolve, reject) => {
      if (fails[item]) { fails[item]--; t += 5; setImmediate(() => reject(new Error(`item ${item}`))); return; }
      if (o.failWhenParallel && active.size) { t += 5; setImmediate(() => reject(new Error('busy'))); return; }
      active.set(seq++, { left: size, resolve });
      peak = Math.max(peak, active.size);
      tick();
    }),
  };
}
const items = (n: number) => Array.from({ length: n }, (_, i) => i);
const sorted = (a: number[]) => [...a].sort((x, y) => x - y);

test('keeps two lanes when they are faster', async () => {
  const cam = fakeCamera({ bps: 1000, cap: 1800 });
  const r = await transferAll(items(20), { fetch: cam.fetch, now: cam.now });
  assert.equal(r.lanes, 2);
  assert.deepEqual(sorted(r.done), items(20));
  assert.ok(cam.now() < 15000, `took ${cam.now()} ms, one at a time takes 20000`);
});

test('goes back to one lane when two are no faster', async () => {
  const cam = fakeCamera({ bps: 1000, cap: 1000 });
  const r = await transferAll(items(20), { fetch: cam.fetch, now: cam.now });
  assert.equal(r.lanes, 1);
  assert.deepEqual(sorted(r.done), items(20));
  assert.ok(cam.now() < 20100, `measuring must not cost time: ${cam.now()}`);
});

test('a camera that refuses parallel requests still delivers everything', async () => {
  const cam = fakeCamera({ bps: 1000, cap: 1800, failWhenParallel: true });
  for (const lanes of [undefined, 2]) {
    const r = await transferAll(items(12), { fetch: cam.fetch, now: cam.now, lanes });
    assert.equal(r.lanes, 1);
    assert.deepEqual(sorted(r.done), items(12));
    assert.equal(r.failed.length, 0);
  }
});

test('retries a file, then reports it and carries on', async () => {
  const cam = fakeCamera({ bps: 1000, cap: 1000, failItems: { 1: 2, 3: 99 } });
  const r = await transferAll(items(5), { fetch: cam.fetch, now: cam.now });
  assert.deepEqual(sorted(r.done), [0, 1, 2, 4]);
  assert.deepEqual(r.failed.map((f) => f.item), [3]);
});

test('small batches never go parallel, and a remembered lane count skips measuring', async () => {
  const a = fakeCamera({ bps: 1000, cap: 2000 });
  const r = await transferAll(items(4), { fetch: a.fetch, now: a.now });
  assert.deepEqual([r.lanes, r.known], [1, false]);
  assert.equal(a.peak(), 1);
  const b = fakeCamera({ bps: 1000, cap: 2000 });
  await transferAll(items(4), { fetch: b.fetch, now: b.now, lanes: 2 });
  assert.equal(b.peak(), 2);
});

test('stops when cancelled', async () => {
  const cam = fakeCamera({ bps: 1000, cap: 1000 });
  let n = 0;
  const r = await transferAll(items(10), { fetch: cam.fetch, now: cam.now, onDone: () => { n++; }, cancelled: () => n >= 3 });
  assert.ok(r.done.length >= 3 && r.done.length <= 4, `${r.done.length}`); // files already under way finish
});

test('gives up when the connection is gone, and reports everything left', async () => {
  let calls = 0;
  const r = await transferAll(items(20), { fetch: async (i) => { calls++; if (i >= 3) throw new Error('gone'); return 1000; } });
  assert.deepEqual(sorted(r.done), [0, 1, 2]);
  assert.deepEqual(sorted(r.failed.map((f) => f.item)), items(20).slice(3));
  assert.ok(calls < 15, `${calls} calls`);
});
