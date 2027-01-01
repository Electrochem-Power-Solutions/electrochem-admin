import { Redis } from '@upstash/redis'

export const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

export async function isRedisAvailable(): Promise<boolean> {
  try {
    const res=await redis.ping();
    return res === "PONG";
  } catch {
    console.warn("Redis is unavailable.");
    return false;
  }
}