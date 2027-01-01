import type { NextRequest } from "next/server";
import { after, NextResponse } from "next/server";
import { Resend } from "resend";
import { Webhook } from "svix";
import { QueuedInboundEmail, stripQuotedReply } from "@/lib/benchmark-store";
import { redis } from "@/lib/redis";
import { saveInbound, processInbound } from "@/lib/inbound-queues";

export const maxDuration = 60;

const resend = new Resend(process.env.RESEND_INBOUND_API_KEY);
const DEDUPE_TTL_SECONDS = 60 * 60 * 24 * 7;

type ResendWebhookEvent = {
  type?: string;
  data?: {
    email_id?: string;
  };
};


const toAddress = (value: string) =>
  (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();

export const POST = async (request: NextRequest) => {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("Missing RESEND_WEBHOOK_SECRET");
    return NextResponse.json(
      { error: "Webhook secret not configured" },
      { status: 500 },
    );
  }

  const svixId = request.headers.get("svix-id");
  const svixTimestamp = request.headers.get("svix-timestamp");
  const svixSignature = request.headers.get("svix-signature");

  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json(
      { error: "Missing Svix signature headers" },
      { status: 400 },
    );
  }

  const rawBody = await request.text();

  let event: ResendWebhookEvent;
  try {
    new Webhook(webhookSecret).verify(rawBody, {
      "svix-id": svixId,
      "svix-timestamp": svixTimestamp,
      "svix-signature": svixSignature,
    });
    event = JSON.parse(rawBody);
  } catch (err) {
    console.error("Invalid Resend webhook:", err);
    return NextResponse.json(
      { error: "Invalid webhook signature" },
      { status: 401 },
    );
  }

  const dedupeKey = `webhook:processed:svix:${svixId}`;
  const acquired = await redis.set(dedupeKey, "1", {
    nx: true,
    ex: DEDUPE_TTL_SECONDS,
  });

  if (!acquired) {
    console.log(`Duplicate webhook event received: svix-id=${svixId}`);
    return NextResponse.json({ success: true, duplicate: true });
  }

  try {
    if (event.type !== "email.received") {
      return NextResponse.json({ received: true });
    }

    const emailId = event.data?.email_id;
    if (!emailId) {
      await redis.del(dedupeKey);
      return NextResponse.json(
        { error: "Missing email_id in webhook payload" },
        { status: 400 },
      );
    }

    const { data: email, error } = await resend.emails.receiving.get(emailId);

    if (error || !email) {
      console.error(`Error fetching email ${emailId}:`, error);
      await redis.del(dedupeKey);
      return NextResponse.json(
        { error: "Failed to fetch email details" },
        { status: 500 },
      );
    }

    const sender = toAddress(email.from);
    const ownEmail = process.env.SUPPORT_FROM_EMAIL;
    if (ownEmail && sender === toAddress(ownEmail)) {
      return NextResponse.json({ ignored: "self_email" });
    }

    const headers = email.headers as Record<string, string> | undefined;

    const autoSubmitted = headers?.["auto-submitted"] || headers?.["Auto-Submitted"];
    if (
      (autoSubmitted && autoSubmitted.toLowerCase() !== "no") ||
      /^(mailer-daemon|no-?reply|postmaster)@/.test(sender)
    ) {
      return NextResponse.json({ ignored: "auto_email" });
    }

    const queuedEmail: QueuedInboundEmail = {
      inboundEmailId: email.id,
      sender: email.from,
      subject: email.subject ?? "(No Subject)",
      body: stripQuotedReply(email.text || email.html || ""),
      messageId: email.message_id,
      inReplyTo: headers?.["in-reply-to"] || headers?.["In-Reply-To"] || null,
      references: headers?.["references"] || headers?.["References"] || null,
      receivedAt: Date.now(),
    };

    
    // console.log(queuedEmail);
    await saveInbound(queuedEmail);

    after(() => processInbound(queuedEmail.inboundEmailId));

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Webhook handler crashed:", err);
    await redis.del(dedupeKey);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
};