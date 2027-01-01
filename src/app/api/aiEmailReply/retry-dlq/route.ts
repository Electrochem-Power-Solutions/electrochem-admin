import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { dbConnect } from "../../../../../models/dbconnect";
import { EmailRecord, FailedEmailDLQ } from "../../../../../models/EmailAnalytics";
import { mapMessageIdToThread} from "@/lib/benchmark-store";
import { redis } from "@/lib/redis";

const resend = new Resend(process.env.RESEND_API_KEY);

export async function POST(request: NextRequest) {
  try {
    await dbConnect();
    const { inboundEmailId } = (await request.json()) as {
      inboundEmailId?: string;
    };

    if (!inboundEmailId) {
      return NextResponse.json(
        { error: "inboundEmailId is required" },
        { status: 400 }
      );
    }

    const dlqItem = await FailedEmailDLQ.findOne({ inboundEmailId });
    if (!dlqItem) {
      return NextResponse.json(
        { error: "Failed email record not found" },
        { status: 404 }
      );
    }

    const { data, error } = await resend.emails.send({
      from: process.env.SUPPORT_FROM_EMAIL!,
      to: dlqItem.recipientEmail,
      subject: dlqItem.subject,
      text: dlqItem.bodyText,
      headers: dlqItem.messageId
        ? { "In-Reply-To": dlqItem.messageId, References: dlqItem.messageId }
        : undefined,
    });

    if (error || !data?.id) {
      dlqItem.attempts += 1;
      dlqItem.lastError = error?.message || "Manual retry failed";
      dlqItem.failedAt = new Date();
      await dlqItem.save();

      return NextResponse.json(
        { ok: false, error: dlqItem.lastError },
        { status: 502 }
      );
    }

    // Success: map outbound ID, remove from DLQ (Mongo + Redis), and update EmailRecord
    await mapMessageIdToThread(`<${data.id}@electrochembattery.com>`, dlqItem.threadId);
    await FailedEmailDLQ.deleteOne({ inboundEmailId });
    await redis.hdel("failed_emails_dlq", inboundEmailId);

    await EmailRecord.updateOne(
      { inboundEmailId },
      {
        $set: {
          outcome: "AGENT_REPLIED",
          status: "RESOLVED",
        },
      }
    );

    return NextResponse.json({ ok: true, resendId: data.id });
  } catch (err) {
    // console.error("POST /api/admin/analytics/retry-dlq error:", err);
    return NextResponse.json(
      { error: "Unexpected error retrying failed email" },
      { status: 500 }
    );
  }
}