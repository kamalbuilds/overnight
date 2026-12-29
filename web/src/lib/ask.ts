export function withTimeout<T>(p: Promise<T>, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Request timed out')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });
}

/** Asks the network again while it says it is busy, and twice more when it is only slow. Only for requests that change nothing. */
export async function ask<T>(request: () => Promise<T>, ms?: number): Promise<T> {
  let slow = 0;
  for (let wait = 1000; ; wait *= 2) {
    try {
      return await withTimeout(request(), ms);
    } catch (e) {
      const message = String((e as { message?: unknown })?.message);
      const busy = /queue full|retry later|status code (429|50[234])/i.test(message);
      if (/^Request timed out$/.test(message) && ++slow <= 2) {
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (!busy || wait > 16_000) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
