import getRedisClient from './redis';

const CACHE_DEADLINE_MS = 1_000;

// ioredis can take 40 seconds to give up on a server that does not answer
async function withDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis timed out')), CACHE_DEADLINE_MS);
  });

  try {
    return await Promise.race([operation, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Returns null for a miss or a Redis failure. */
export async function readCache<T>(key: string): Promise<T | null> {
  try {
    const cached = await withDeadline(getRedisClient().get(key));
    return cached && JSON.parse(cached);
  } catch (error) {
    console.warn(`Cache read failed for ${key}:`, error);
    return null;
  }
}

/** Never throws. */
export async function writeCache(key: string, ttl: number, value: unknown): Promise<void> {
  try {
    await withDeadline(getRedisClient().setex(key, ttl, JSON.stringify(value)));
  } catch (error) {
    console.warn(`Cache write failed for ${key}:`, error);
  }
}
