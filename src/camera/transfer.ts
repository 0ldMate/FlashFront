// Downloading a batch of files from the camera as fast as it allows. We can't know up front whether
// its little web server gains anything from two requests at once, so measure: fetch one file at a
// time, then two, and keep whichever moves more bytes per second. A failure while going in parallel
// drops back to one at a time for good. Transport-agnostic, so it can be tested without a camera.

export type TransferResult<T> = { done: T[]; failed: { item: T; error: unknown }[]; lanes: number; /** Whether `lanes` was worked out (now or before), so worth remembering. */ known: boolean };

export type TransferOptions<T> = {
  /** Fetch one item and return its size in bytes. Called again for an item whose parallel attempt failed. */
  fetch: (item: T) => Promise<number>;
  /** After each finished item, in completion order. */
  onDone?: (item: T, progress: { done: number; total: number; bytes: number; bytesPerSecond: number }) => void;
  /** Checked before each new file. */
  cancelled?: () => boolean;
  /** What worked last time, to skip measuring: 1 or 2. */
  lanes?: number;
  /** Tries per item, one at a time (a failed parallel attempt doesn't count). */
  attempts?: number;
  /** Stop after this many items in a row have failed (the connection is probably gone); the rest count as failed. */
  giveUpAfter?: number;
  now?: () => number;
};

/** Files per measurement. Two lanes need an even count so both stay busy. */
const SAMPLE = 2;
/** Two at once has to beat one at a time by this much to be worth the load on the camera. */
const WORTH_IT = 1.15;

export async function transferAll<T>(items: T[], opts: TransferOptions<T>): Promise<TransferResult<T>> {
  const now = opts.now ?? Date.now;
  const attempts = opts.attempts ?? 3;
  const queue = [...items];
  const out: TransferResult<T> = { done: [], failed: [], lanes: opts.lanes === 2 ? 2 : 1, known: opts.lanes !== undefined };
  const t0 = now();
  let bytes = 0;
  let inARow = 0;

  const finish = (item: T, size: number) => {
    bytes += size;
    inARow = 0;
    out.done.push(item);
    const s = (now() - t0) / 1000;
    opts.onDone?.(item, { done: out.done.length, total: items.length, bytes, bytesPerSecond: s > 0 ? bytes / s : 0 });
  };
  const stop = () => !queue.length || inARow >= (opts.giveUpAfter ?? 2) || !!opts.cancelled?.();

  const single = async (item: T) => {
    for (let a = 1; ; a++) {
      try { finish(item, await opts.fetch(item)); return; } catch (error) {
        if (a >= attempts || opts.cancelled?.()) { out.failed.push({ item, error }); inARow++; return; }
      }
    }
  };

  /** Run up to `limit` items over two lanes; false if any attempt failed (those go back to the front of the queue). */
  const parallel = async (limit: number): Promise<boolean> => {
    const retry: T[] = [];
    let started = 0;
    const lane = async () => {
      while (!stop() && started < limit && !retry.length) {
        started++;
        const item = queue.shift()!;
        try { finish(item, await opts.fetch(item)); } catch { retry.push(item); }
      }
    };
    await Promise.all([lane(), lane()]);
    queue.unshift(...retry);
    return !retry.length;
  };

  /** Bytes per second while running `f`. */
  const rate = async (f: () => Promise<unknown>): Promise<number> => {
    const b = bytes, t = now();
    await f();
    return (bytes - b) / Math.max(1, now() - t);
  };

  // Measuring only pays off when enough files are left to benefit.
  if (opts.lanes === undefined && queue.length > SAMPLE * 3) {
    const one = await rate(async () => { for (let i = 0; i < SAMPLE && !stop(); i++) await single(queue.shift()!); });
    let ok = true;
    const two = await rate(async () => { ok = await parallel(SAMPLE * 2); });
    out.known = !opts.cancelled?.();
    out.lanes = ok && two > one * WORTH_IT ? 2 : 1;
  }
  while (!stop()) {
    if (out.lanes === 2) { if (!(await parallel(Infinity))) out.lanes = 1; } else await single(queue.shift()!);
  }
  if (queue.length && !opts.cancelled?.()) out.failed.push(...queue.map((item) => ({ item, error: out.failed.at(-1)?.error })));
  return out;
}
