import { redis } from "./redis";
import { Index } from "@upstash/vector";

export const vectorIndex = new Index({
  url: process.env.UPSTASH_VECTOR_REST_URL!,
  token: process.env.UPSTASH_VECTOR_REST_TOKEN!,
});

export interface QueuedInboundEmail {
  inboundEmailId: string;
  sender: string;
  subject: string;
  body: string;
  messageId?: string;
  inReplyTo?: string | null;
  references?: string | null;
  receivedAt: number;
}

export interface ThreadMessage {
  role: "customer" | "agent";
  text: string;
  timestamp: number;
}

export interface PendingRetryJob {
  inboundEmailId: string;
  threadId: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  messageId?: string;
  attempts: number;
  lastError?: string;
}

export interface EmailOutcomeRecord {
  inboundEmailId: string;
  threadId: string;
  messageId?: string;
  inReplyTo?: string | null;
  sender: string;
  subject: string;
  question: string;
  reply?: string;
  isFollowUp: boolean;
  category: string;
  outcome:
    | "AGENT_REPLIED"
    | "FOLLOWUP_REPLIED"
    | "HUMAN_ESCALATED"
    | "CLOSED_NO_QUESTION"
    | "SEND_FAILED";
  escalationReason?: string;
  status: "PENDING" | "RESOLVED" | "CLOSED";
  receivedAt: number;
}

const MAX_RETRIES = 3;

// --- Thread & Follow-Up Helpers ---
export function parseMessageIds(headerValue?: string | null): string[] {
  if (!headerValue) return [];
  return headerValue.match(/<[^<>\s]+>/g) ?? [];
}

export async function findThreadIdByHeaders(
  inReplyTo?: string | null,
  references?: string | null
): Promise<string | null> {
  const candidates = [
    ...parseMessageIds(inReplyTo),
    ...parseMessageIds(references).reverse(),
  ];

  for (const msgId of candidates) {
    const threadId = await redis.get<string>(`msgid_to_thread:${msgId}`);
    if (threadId) return threadId;
  }
  return null;
}

export async function mapMessageIdToThread(messageId: string | undefined, threadId: string) {
  if (!messageId) return;
  const cleanId = messageId.trim();
  await redis.set(`msgid_to_thread:${cleanId}`, threadId, { ex: 60 * 60 * 24 * 30 });
}

export async function appendThreadMessage(threadId: string, msg: ThreadMessage) {
  await redis.rpush(`thread_history:${threadId}`, msg);
  await redis.expire(`thread_history:${threadId}`, 60 * 60 * 24 * 30);
}

export async function getThreadHistory(threadId: string): Promise<ThreadMessage[]> {
  const history = await redis.lrange<ThreadMessage>(`thread_history:${threadId}`, 0, -1);
  return history || [];
}

// --- MongoDB Sync Buffer ---
export async function bufferEmailOutcomeForDB(record: EmailOutcomeRecord) {
  await redis.hset("pending_db_sync:emails", { [record.inboundEmailId]: record });
}

// --- Retry & Dead-Letter Queue (DLQ) ---
export async function queueEmailRetry(job: PendingRetryJob) {
  if (job.attempts >= MAX_RETRIES) {
    const dlqEntry = {
      ...job,
      lastError: job.lastError || "Exceeded max 3 retries",
      failedAt: Date.now(),
    };
    await redis.hset("pending_db_sync:dlq", { [job.inboundEmailId]: dlqEntry });
    await redis.hset("failed_emails_dlq", { [job.inboundEmailId]: dlqEntry });
    return;
  }
  await redis.rpush("email_retry_queue", job);
}

export function stripQuotedReply(text: string): string {
  // Remove Gmail / Outlook / Apple Mail "On ... wrote:" blocks and ">" quoted lines
  const withoutQuoteHeader = text.split(/\r?\nOn .+wrote:\s*\r?\n/i)[0];
  const lines = withoutQuoteHeader
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith(">"));

  return lines.join("\n").trim();
}