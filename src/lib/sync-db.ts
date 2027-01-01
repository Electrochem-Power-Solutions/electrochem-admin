import { dbConnect } from "../../models/dbconnect";
import { EmailRecord,FailedEmailDLQ } from "../../models/EmailAnalytics";
import { EmailOutcomeRecord, PendingRetryJob } from "@/lib/benchmark-store";
import { redis } from "@/lib/redis";

export async function syncRedisToMongoDB() {
  await dbConnect();

  // 1. Sync Email Questions & Replies
  const bufferedEmails = await redis.hgetall<Record<string, EmailOutcomeRecord>>(
    "pending_db_sync:emails"
  );
  let emailsSynced = 0;

  if (bufferedEmails && Object.keys(bufferedEmails).length > 0) {
    const entries = Object.entries(bufferedEmails);
    for (const [id, record] of entries) {
      await EmailRecord.updateOne(
        { inboundEmailId: id },
        {
          $set: {
            ...record,
            receivedAt: new Date(record.receivedAt),
          },
        },
        { upsert: true }
      );
      await redis.hdel("pending_db_sync:emails", id);
      emailsSynced++;
    }
  }

  // 2. Sync Dead-Letter Queue (Failed after 3 retries)
  const bufferedDLQ = await redis.hgetall<Record<string, PendingRetryJob & { failedAt: number }>>(
    "pending_db_sync:dlq"
  );
  let dlqSynced = 0;

  if (bufferedDLQ && Object.keys(bufferedDLQ).length > 0) {
    const entries = Object.entries(bufferedDLQ);
    for (const [id, job] of entries) {
      await FailedEmailDLQ.updateOne(
        { inboundEmailId: id },
        {
          $set: {
            inboundEmailId: job.inboundEmailId,
            threadId: job.threadId,
            recipientEmail: job.recipientEmail,
            subject: job.subject,
            bodyText: job.bodyText,
            messageId: job.messageId,
            attempts: job.attempts,
            lastError: job.lastError || "Exceeded max 3 retries",
            failedAt: new Date(job.failedAt || Date.now()),
          },
        },
        { upsert: true }
      );
      await redis.hdel("pending_db_sync:dlq", id);
      dlqSynced++;
    }
  }

  return { emailsSynced, dlqSynced, syncedAt: new Date().toISOString() };
}