import { Resend } from "resend";
import { redis } from "./redis";
import { evaluateAndProcessEmail } from "./rag-agent";
import { QueuedInboundEmail } from "./benchmark-store";

const resend = new Resend(process.env.RESEND_API_KEY);
const PENDING = "inbound_pending";
const DLQ = "failed_ai_dlq";
const MAX_ATTEMPTS = 4; // 1 try + 3 retries

type PendingEmail = {
  email: QueuedInboundEmail;
  attempts: number;
  lastTriedAt: number;
  lastError?: string;
};

export async function saveInbound(email: QueuedInboundEmail) {
  await redis.hsetnx(PENDING, email.inboundEmailId, {
    email,
    attempts: 0,
    lastTriedAt: 0,
  });
}

async function deadLetter(item: PendingEmail) {
  const id = item.email.inboundEmailId;
  await redis.hset(DLQ, { [id]: item });

  const { error } = await resend.emails.send({
    from: process.env.SUPPORT_FROM_EMAIL || "sales@electrochembattery.com",
    to: process.env.HUMAN_ESCALATION_EMAIL!,
    subject: `[AI Failed] ${item.email.subject}`,
    text: `From: ${item.email.sender}\nError: ${item.lastError}\n\n${item.email.body}`,
  });
  // If the alert fails, keep it pending so the cron alerts again
  if (!error) await redis.hdel(PENDING, id);
}

export async function processInbound(id: string) {
  const item = await redis.hget<PendingEmail>(PENDING, id);
  if (!item) return;
  if (item.attempts >= MAX_ATTEMPTS) return deadLetter(item);

  item.attempts++;
  item.lastTriedAt = Date.now();
  await redis.hset(PENDING, { [id]: item }); 

  try {
    await evaluateAndProcessEmail(item.email);
    await redis.hdel(PENDING, id);
  } catch (err) {
    item.lastError = err instanceof Error ? err.message : String(err);
    console.error(`AI attempt ${item.attempts} failed for ${id}:`, item.lastError);
    await redis.hset(PENDING, { [id]: item });
    if (item.attempts >= MAX_ATTEMPTS) await deadLetter(item);
  }
}

export async function retryPendingInbound(limit = 5) {
  const all = (await redis.hgetall<Record<string, PendingEmail>>(PENDING)) ?? {};
  const due = Object.values(all)
    .filter((i) => Date.now() - i.lastTriedAt > 10 * 60 * 1000) 
    .slice(0, limit);

  for (const i of due) await processInbound(i.email.inboundEmailId);
  return due.length;
}