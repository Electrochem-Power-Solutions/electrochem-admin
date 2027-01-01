import { NextRequest, NextResponse } from "next/server";
import { dbConnect } from "../../../../../models/dbconnect";
import { EmailRecord, FailedEmailDLQ } from "../../../../../models/EmailAnalytics";
import { syncRedisToMongoDB } from "@/lib/sync-db";
import { Redis } from "@upstash/redis";

export const dynamic = "force-dynamic";

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});
function getIsoWeekKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7
  );
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function getIsoWeekBounds(weekKey: string): {
  start: Date;
  end: Date;
  label: string;
} | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!match) return null;

  const year = Number(match[1]);
  const week = Number(match[2]);

  // Jan 4 is always in ISO Week 1
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4IsoDay = jan4.getUTCDay() || 7;
  const week1Monday = new Date(jan4);
  week1Monday.setUTCDate(jan4.getUTCDate() - (jan4IsoDay - 1));

  const start = new Date(week1Monday);
  start.setUTCDate(week1Monday.getUTCDate() + (week - 1) * 7);

  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 7);

  const sunday = new Date(end);
  sunday.setUTCDate(end.getUTCDate() - 1);

  const fmt = (d: Date) =>
    d.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });

  return { start, end, label: `${fmt(start)} – ${fmt(sunday)}` };
}

interface WeeklyBucket {
  weekKey: string;
  weekLabel: string;
  totalEmails: number;
  agentReplies: number;
  followUps: number;
  totalRepliesWithFollowUps: number;
  humanReviewsNeeded: number;
  closedNoQuestion: number;
  sendFailed: number;
  autoResolutionRate: number;
}

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const { searchParams } = request.nextUrl;
    const selectedWeek = searchParams.get("week") || "ALL";
    const outcome = searchParams.get("outcome") || "ALL";
    const category = searchParams.get("category") || "ALL";
    const search = (searchParams.get("search") || "").trim();
    const page = Math.max(1, Number(searchParams.get("page") || "1"));
    const limit = Math.min(
      50,
      Math.max(10, Number(searchParams.get("limit") || "20"))
    );

    // Date filter when a specific ISO week is selected
    const weekFilter: Record<string, unknown> = {};
    if (selectedWeek !== "ALL") {
      const bounds = getIsoWeekBounds(selectedWeek);
      if (bounds) {
        weekFilter.receivedAt = { $gte: bounds.start, $lt: bounds.end };
      }
    }

    // Conversation table filter
    const listFilter: Record<string, unknown> = { ...weekFilter };
    if (outcome !== "ALL") listFilter.outcome = outcome;
    if (category !== "ALL") listFilter.category = category;
    if (search) {
      const regex = new RegExp(
        search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "i"
      );
      listFilter.$or = [
        { sender: regex },
        { subject: regex },
        { question: regex },
        { reply: regex },
      ];
    }

    const [
      totalEmails,
      agentReplied,
      followUpsReplied,
      humanEscalated,
      pendingEscalations,
      closedNoQuestion,
      sendFailed,
      failedDlqCount,
      rawWeeklyStats,
      categoryBreakdown,
      allCategories,
      emails,
      filteredTotal,
      failedEmails,
      pendingEmailsInRedis,
      pendingDlqInRedis,
    ] = await Promise.all([
      EmailRecord.countDocuments(weekFilter),
      EmailRecord.countDocuments({ ...weekFilter, outcome: "AGENT_REPLIED" }),
      EmailRecord.countDocuments({
        ...weekFilter,
        outcome: "FOLLOWUP_REPLIED",
      }),
      EmailRecord.countDocuments({ ...weekFilter, outcome: "HUMAN_ESCALATED" }),
      EmailRecord.countDocuments({
        ...weekFilter,
        outcome: "HUMAN_ESCALATED",
        status: "PENDING",
      }),
      EmailRecord.countDocuments({
        ...weekFilter,
        outcome: "CLOSED_NO_QUESTION",
      }),
      EmailRecord.countDocuments({ ...weekFilter, outcome: "SEND_FAILED" }),
      FailedEmailDLQ.countDocuments(),
      
      EmailRecord.aggregate([
        {
          $group: {
            _id: {
              year: { $isoWeekYear: "$receivedAt" },
              week: { $isoWeek: "$receivedAt" },
            },
            totalEmails: { $sum: 1 },
            agentReplies: {
              $sum: { $cond: [{ $eq: ["$outcome", "AGENT_REPLIED"] }, 1, 0] },
            },
            followUps: {
              $sum: {
                $cond: [{ $eq: ["$outcome", "FOLLOWUP_REPLIED"] }, 1, 0],
              },
            },
            humanReviewsNeeded: {
              $sum: {
                $cond: [{ $eq: ["$outcome", "HUMAN_ESCALATED"] }, 1, 0],
              },
            },
            closedNoQuestion: {
              $sum: {
                $cond: [{ $eq: ["$outcome", "CLOSED_NO_QUESTION"] }, 1, 0],
              },
            },
            sendFailed: {
              $sum: { $cond: [{ $eq: ["$outcome", "SEND_FAILED"] }, 1, 0] },
            },
          },
        },
        { $sort: { "_id.year": -1, "_id.week": -1 } },
        { $limit: 12 },
      ]),
      EmailRecord.aggregate([
        { $match: weekFilter },
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
        { $project: { _id: 0, category: "$_id", count: 1 } },
      ]),
      EmailRecord.distinct("category"),
      EmailRecord.find(listFilter)
        .sort({ receivedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      EmailRecord.countDocuments(listFilter),
      FailedEmailDLQ.find().sort({ failedAt: -1 }).limit(50).lean(),
      redis.hlen("pending_db_sync:emails"),
      redis.hlen("pending_db_sync:dlq"),
    ]);

    // Format weekly breakdown (newest first for table)
    const weeklyStats: WeeklyBucket[] = rawWeeklyStats.map((row) => {
      const weekKey = `${row._id.year}-W${String(row._id.week).padStart(2, "0")}`;
      const bounds = getIsoWeekBounds(weekKey);
      const totalRepliesWithFollowUps = row.agentReplies + row.followUps;
      const autoResolutionRate =
        row.totalEmails > 0
          ? Math.round((totalRepliesWithFollowUps / row.totalEmails) * 100)
          : 0;

      return {
        weekKey,
        weekLabel: bounds?.label || weekKey,
        totalEmails: row.totalEmails,
        agentReplies: row.agentReplies,
        followUps: row.followUps,
        totalRepliesWithFollowUps,
        humanReviewsNeeded: row.humanReviewsNeeded,
        closedNoQuestion: row.closedNoQuestion,
        sendFailed: row.sendFailed,
        autoResolutionRate,
      };
    });

    // Current week vs Previous week comparison
    const now = new Date();
    const currentWeekKey = getIsoWeekKey(now);
    const prevDate = new Date(now);
    prevDate.setUTCDate(now.getUTCDate() - 7);
    const previousWeekKey = getIsoWeekKey(prevDate);

    const emptyWeek = (wk: string): WeeklyBucket => ({
      weekKey: wk,
      weekLabel: getIsoWeekBounds(wk)?.label || wk,
      totalEmails: 0,
      agentReplies: 0,
      followUps: 0,
      totalRepliesWithFollowUps: 0,
      humanReviewsNeeded: 0,
      closedNoQuestion: 0,
      sendFailed: 0,
      autoResolutionRate: 0,
    });

    const currentWeekStats =
      weeklyStats.find((w) => w.weekKey === currentWeekKey) ||
      emptyWeek(currentWeekKey);
    const previousWeekStats =
      weeklyStats.find((w) => w.weekKey === previousWeekKey) ||
      emptyWeek(previousWeekKey);

    const totalRepliesWithFollowUps = agentReplied + followUpsReplied;
    const autoResolutionRate =
      totalEmails > 0
        ? Math.round((totalRepliesWithFollowUps / totalEmails) * 100)
        : 0;

    // Outcome Summary of Responses
    const pct = (n: number) =>
      totalEmails > 0 ? Math.round((n / totalEmails) * 100) : 0;

    const outcomeSummary = [
      {
        key: "AGENT_REPLIED",
        label: "Agent Replies (First Contact)",
        count: agentReplied,
        percentage: pct(agentReplied),
        color: "bg-emerald-500",
      },
      {
        key: "FOLLOWUP_REPLIED",
        label: "Follow-Up Replies",
        count: followUpsReplied,
        percentage: pct(followUpsReplied),
        color: "bg-blue-500",
      },
      {
        key: "HUMAN_ESCALATED",
        label: "Human Reviews Needed",
        count: humanEscalated,
        percentage: pct(humanEscalated),
        color: "bg-amber-400",
      },
      {
        key: "CLOSED_NO_QUESTION",
        label: "Closed (No Reply Needed)",
        count: closedNoQuestion,
        percentage: pct(closedNoQuestion),
        color: "bg-slate-400",
      },
      {
        key: "SEND_FAILED",
        label: "Delivery Failed",
        count: sendFailed,
        percentage: pct(sendFailed),
        color: "bg-red-500",
      },
    ];

    return NextResponse.json({
      selectedWeek,
      summary: {
        totalEmails,
        agentReplied,
        followUpsReplied,
        totalRepliesWithFollowUps,
        humanEscalated,
        pendingEscalations,
        closedNoQuestion,
        sendFailed,
        failedDlqCount,
        autoResolutionRate,
      },
      weekComparison: {
        currentWeek: currentWeekStats,
        previousWeek: previousWeekStats,
      },
      weeklyStats,
      outcomeSummary,
      pendingSyncCount: (pendingEmailsInRedis || 0) + (pendingDlqInRedis || 0),
      categoryBreakdown,
      categories: allCategories.filter(Boolean).sort(),
      emails,
      pagination: {
        page,
        limit,
        total: filteredTotal,
        totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
      },
      failedEmails,
    });
  } catch (err) {
    // console.error("GET /api/admin/analytics error:", err);
    return NextResponse.json(
      { error: "Failed to load analytics data" },
      { status: 500 }
    );
  }
}

export async function POST() {
  try {
    const result = await syncRedisToMongoDB();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { error: "Failed to sync Redis to MongoDB" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await dbConnect();
    const { id, status } = (await request.json()) as {
      id?: string;
      status?: "PENDING" | "RESOLVED" | "CLOSED";
    };

    if (!id || !status || !["PENDING", "RESOLVED", "CLOSED"].includes(status)) {
      return NextResponse.json(
        { error: "Valid id and status (PENDING | RESOLVED | CLOSED) are required" },
        { status: 400 }
      );
    }

    const updated = await EmailRecord.findByIdAndUpdate(
      id,
      { $set: { status } },
      { new: true }
    ).lean();

    if (!updated) {
      return NextResponse.json({ error: "Record not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, record: updated });
  } catch (err) {
    // console.error("PATCH /api/admin/analytics error:", err);
    return NextResponse.json(
      { error: "Failed to update ticket status" },
      { status: 500 }
    );
  }
}