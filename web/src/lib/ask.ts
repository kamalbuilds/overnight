export function withTimeout<T>(p: Promise<T>, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Request timed out')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });
}

/** Asks the network again while it says it is busy. Only for requests that change nothing. */
export async function ask<T>(request: () => Promise<T>, ms?: number): Promise<T> {
  for (let wait = 1000; ; wait *= 2) {
    try {
      return await withTimeout(request(), ms);
    } catch (e) {
      const busy = /queue full|retry later|status code (429|50[234])/i.test(String((e as { message?: unknown })?.message));
      if (!busy || wait > 16_000) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
