import { NextResponse } from "next/server";
import { PendingRetryJob } from "@/lib/benchmark-store";
import { sendEmailWithRetryTracking } from "@/lib/rag-agent";
import { syncRedisToMongoDB } from "@/lib/sync-db";
import { redis } from "@/lib/redis";
import { retryPendingInbound } from "@/lib/inbound-queues";
const QUEUE_KEY = "email_retry_queue";
const BATCH_SIZE = 20;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 1. Process the email retry queue
  let retried = 0;
  let failed = 0;
  
  const count = Math.min(await redis.llen(QUEUE_KEY), BATCH_SIZE);

  for (let i = 0; i < count; i++) {
    const job = await redis.lpop<PendingRetryJob>(QUEUE_KEY);
    if (!job) break;
    try {
      await sendEmailWithRetryTracking(job);
      retried++;
    } catch (err) {
      console.error("Retry job failed:", err);
      await redis.rpush(QUEUE_KEY, job);
      failed++;
    }
  }
  await retryPendingInbound();
  // 2. Sync buffered outcomes and DLQ to MongoDB
  const syncResult = await syncRedisToMongoDB();

  return NextResponse.json({ ok: true, retried, failed, ...syncResult });
}