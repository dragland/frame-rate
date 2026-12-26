import getRedisClient from './redis';

/** Returns undefined for a miss or a Redis failure. A cached null stays null. */
export async function readCache<T>(key: string): Promise<T | undefined> {
  try {
    const cached = await getRedisClient().get(key);
    return cached === null ? undefined : JSON.parse(cached);
  } catch (error) {
    console.warn(`Cache read failed for ${key}:`, error);
    return undefined;
  }
}

/** Never throws. */
export async function writeCache(key: string, ttl: number, value: unknown): Promise<void> {
  try {
    await getRedisClient().setex(key, ttl, JSON.stringify(value));
  } catch (error) {
    console.warn(`Cache write failed for ${key}:`, error);
  }
}
