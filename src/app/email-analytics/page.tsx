"use client";

import { useCallback, useEffect, useState } from "react";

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

interface OutcomeSummaryItem {
  key: string;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

interface EmailItem {
  _id: string;
  inboundEmailId: string;
  threadId: string;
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
  receivedAt: string;
}

interface FailedItem {
  _id: string;
  inboundEmailId: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  attempts: number;
  lastError: string;
  failedAt: string;
}

interface AnalyticsResponse {
  selectedWeek: string;
  summary: {
    totalEmails: number;
    agentReplied: number;
    followUpsReplied: number;
    totalRepliesWithFollowUps: number;
    humanEscalated: number;
    pendingEscalations: number;
    closedNoQuestion: number;
    sendFailed: number;
    failedDlqCount: number;
    autoResolutionRate: number;
  };
  weekComparison: {
    currentWeek: WeeklyBucket;
    previousWeek: WeeklyBucket;
  };
  weeklyStats: WeeklyBucket[];
  outcomeSummary: OutcomeSummaryItem[];
  pendingSyncCount: number;
  categoryBreakdown: { category: string; count: number }[];
  categories: string[];
  emails: EmailItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  failedEmails: FailedItem[];
}

const OUTCOME_STYLES: Record<string, string> = {
  AGENT_REPLIED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  FOLLOWUP_REPLIED: "bg-blue-50 text-blue-700 border-blue-200",
  HUMAN_ESCALATED: "bg-amber-50 text-amber-800 border-amber-200",
  CLOSED_NO_QUESTION: "bg-slate-100 text-slate-600 border-slate-200",
  SEND_FAILED: "bg-red-50 text-red-700 border-red-200",
};

const OUTCOME_LABELS: Record<string, string> = {
  AGENT_REPLIED: "AI Replied",
  FOLLOWUP_REPLIED: "Follow-Up Replied",
  HUMAN_ESCALATED: "Human Review",
  CLOSED_NO_QUESTION: "Closed (No Q)",
  SEND_FAILED: "Send Failed",
};

function formatDelta(current: number, previous: number): string {
  const diff = current - previous;
  if (diff === 0) return "No change vs last wk";
  const sign = diff > 0 ? "+" : "";
  return `${sign}${diff} vs last wk`;
}

export default function AdminAnalyticsDashboard() {
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Filters
  const [selectedWeek, setSelectedWeek] = useState("ALL");
  const [activeTab, setActiveTab] = useState<
    "conversations" | "escalations" | "dlq"
  >("conversations");
  const [outcome, setOutcome] = useState("ALL");
  const [category, setCategory] = useState("ALL");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

 
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        week: selectedWeek,
        outcome: activeTab === "escalations" ? "HUMAN_ESCALATED" : outcome,
        category,
        search: debouncedSearch,
        page: String(page),
        limit: "20",
      });

      const res = await fetch(`/api/aiEmailReply/analytics?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to fetch analytics");
      const json: AnalyticsResponse = await res.json();
      setData(json);
    } catch {
      setToast({ type: "err", text: "Could not load analytics from MongoDB." });
    } finally {
      setLoading(false);
    }
  }, [selectedWeek, outcome, category, debouncedSearch, page, activeTab]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  const handleSyncNow = async () => {
    setSyncing(true);
    setToast(null);
    try {
      const res = await fetch("/api/aiEmailReply/analytics", { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Sync failed");
      setToast({
        type: "ok",
        text: `Synced ${json.emailsSynced} email(s) and ${json.dlqSynced} failed record(s) to MongoDB.`,
      });
      await fetchAnalytics();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Sync failed.",
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleStatusUpdate = async (
    id: string,
    nextStatus: "PENDING" | "RESOLVED" | "CLOSED"
  ) => {
    setUpdatingId(id);
    try {
      const res = await fetch("/api/aiEmailReply/analytics", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: nextStatus }),
      });
      if (!res.ok) throw new Error("Update failed");
      setToast({ type: "ok", text: `Ticket marked as ${nextStatus}.` });
      await fetchAnalytics();
    } catch {
      setToast({ type: "err", text: "Failed to update ticket status." });
    } finally {
      setUpdatingId(null);
    }
  };

  const handleRetryDLQ = async (inboundEmailId: string) => {
    setRetryingId(inboundEmailId);
    setToast(null);
    try {
      const res = await fetch("/api/aiEmailReply/retry-dlq", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inboundEmailId }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Retry send failed");
      }
      setToast({
        type: "ok",
        text: "Email sent successfully and removed from DLQ.",
      });
      await fetchAnalytics();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Manual retry failed.",
      });
    } finally {
      setRetryingId(null);
    }
  };

  const chartWeeks = [...(data?.weeklyStats || [])].slice(0, 8).reverse();
  const maxWeeklyTotal = Math.max(
    1,
    ...chartWeeks.map((w) => w.totalEmails)
  );
  const cw = data?.weekComparison.currentWeek;
  const pw = data?.weekComparison.previousWeek;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 p-5 md:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Top Bar */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              Weekly Email Analysis & Support Dashboard
            </h1>
            <p className="text-sm text-slate-500 mt-0.5">
              Weekly breakdown of inbound emails, AI replies + follow-ups, human reviews needed, and response outcomes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Week Filter Dropdown */}
            <select
              value={selectedWeek}
              onChange={(e) => {
                setSelectedWeek(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg font-medium text-slate-700"
            >
              <option value="ALL">All Weeks (Cumulative)</option>
              {data?.weeklyStats.map((w) => (
                <option key={w.weekKey} value={w.weekKey}>
                  {w.weekKey} ({w.weekLabel})
                </option>
              ))}
            </select>

            {/* Sync Now Button */}
            <button
              onClick={handleSyncNow}
              disabled={syncing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50 transition shadow-sm"
            >
              <span>{syncing ? "Syncing DB..." : "Sync Now"}</span>
              {data && data.pendingSyncCount > 0 && (
                <span className="px-2 py-0.5 text-xs rounded-full bg-amber-400 text-slate-950 font-semibold">
                  {data.pendingSyncCount} new
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Toast */}
        {toast && (
          <div
            className={`px-4 py-3 rounded-lg text-sm border flex items-center justify-between ${
              toast.type === "ok"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <span>{toast.text}</span>
            <button
              onClick={() => setToast(null)}
              className="text-xs underline opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Current Week Highlight Cards (Benchmark KPIs) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {selectedWeek === "ALL"
                ? `This Week Snapshot (${cw?.weekKey ?? "Current Week"} • ${cw?.weekLabel ?? ""})`
                : `Selected Week Summary (${selectedWeek})`}
            </h2>
            {selectedWeek !== "ALL" && (
              <button
                onClick={() => setSelectedWeek("ALL")}
                className="text-xs text-blue-600 hover:underline font-medium"
              >
                Reset to All Weeks
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            {[
              {
                label: "Total Emails",
                value:
                  selectedWeek === "ALL"
                    ? cw?.totalEmails ?? "—"
                    : data?.summary.totalEmails ?? "—",
                sub:
                  selectedWeek === "ALL" && cw && pw
                    ? formatDelta(cw.totalEmails, pw.totalEmails)
                    : "In selected week",
              },
              {
                label: "Agent Replies + Follow-Ups",
                value:
                  selectedWeek === "ALL"
                    ? cw?.totalRepliesWithFollowUps ?? "—"
                    : data?.summary.totalRepliesWithFollowUps ?? "—",
                sub:
                  selectedWeek === "ALL" && cw
                    ? `${cw.agentReplies} replies + ${cw.followUps} follow-ups`
                    : `${data?.summary.agentReplied ?? 0} replies + ${data?.summary.followUpsReplied ?? 0} follow-ups`,
                accent: "text-emerald-700",
              },
              {
                label: "Human Reviews Needed",
                value:
                  selectedWeek === "ALL"
                    ? cw?.humanReviewsNeeded ?? "—"
                    : data?.summary.humanEscalated ?? "—",
                sub:
                  selectedWeek === "ALL" && cw && pw
                    ? formatDelta(cw.humanReviewsNeeded, pw.humanReviewsNeeded)
                    : `${data?.summary.pendingEscalations ?? 0} still pending`,
                accent: "text-amber-700",
              },
              {
                label: "Auto-Resolution Rate",
                value:
                  selectedWeek === "ALL"
                    ? cw
                      ? `${cw.autoResolutionRate}%`
                      : "—"
                    : data
                    ? `${data.summary.autoResolutionRate}%`
                    : "—",
                sub: "Handled without human",
                accent: "text-blue-700",
              },
              {
                label: "Failed Deliveries (DLQ)",
                value: data?.summary.failedDlqCount ?? "—",
                sub: "After 3 cron retries",
                accent: "text-red-700",
              },
            ].map((card) => (
              <div
                key={card.label}
                className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm"
              >
                <p className="text-xs font-medium text-slate-500">
                  {card.label}
                </p>
                <p
                  className={`text-2xl font-bold mt-1 ${
                    card.accent || "text-slate-900"
                  }`}
                >
                  {card.value}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">{card.sub}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Weekly Chart + Outcome Summary of Responses */}
        <div className="grid lg:grid-cols-5 gap-6">
          {/* Weekly Stacked Bar Chart */}
          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-semibold text-sm">
                  Weekly Volume Trend (Last 8 Weeks)
                </h2>
                <p className="text-xs text-slate-400">
                  Click any bar to filter conversations by week
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> AI Replies
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-blue-500" /> Follow-Ups
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" /> Human Review
                </span>
              </div>
            </div>

            {chartWeeks.length === 0 ? (
              <p className="text-sm text-slate-400 py-12 text-center">
                No weekly email data yet. Click &quot;Sync Now&quot; to pull records.
              </p>
            ) : (
              <div className="flex items-end gap-3 h-48 pt-4">
                {chartWeeks.map((w) => {
                  const aiH = Math.round((w.agentReplies / maxWeeklyTotal) * 100);
                  const fuH = Math.round((w.followUps / maxWeeklyTotal) * 100);
                  const escH = Math.round(
                    (w.humanReviewsNeeded / maxWeeklyTotal) * 100
                  );
                  const isSelected = selectedWeek === w.weekKey;

                  return (
                    <button
                      key={w.weekKey}
                      onClick={() => {
                        setSelectedWeek(isSelected ? "ALL" : w.weekKey);
                        setPage(1);
                      }}
                      title={`${w.weekKey} (${w.weekLabel}): ${w.totalEmails} emails | ${w.agentReplies} AI | ${w.followUps} follow-ups | ${w.humanReviewsNeeded} human review`}
                      className={`flex-1 flex flex-col items-center gap-1.5 h-full justify-end rounded-lg p-1 transition ${
                        isSelected ? "bg-slate-100 ring-1 ring-slate-300" : "hover:bg-slate-50"
                      }`}
                    >
                      <span className="text-[11px] font-semibold text-slate-600">
                        {w.totalEmails}
                      </span>
                      <div className="w-full max-w-10 flex flex-col justify-end h-32 bg-slate-100 rounded-t-md overflow-hidden">
                        {escH > 0 && (
                          <div
                            style={{ height: `${escH}%` }}
                            className="bg-amber-400 w-full"
                          />
                        )}
                        {fuH > 0 && (
                          <div
                            style={{ height: `${fuH}%` }}
                            className="bg-blue-500 w-full"
                          />
                        )}
                        {aiH > 0 && (
                          <div
                            style={{ height: `${aiH}%` }}
                            className="bg-emerald-500 w-full"
                          />
                        )}
                      </div>
                      <span className="text-[10px] font-medium text-slate-500">
                        {w.weekKey.split("-")[1]}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Outcome Summary of Responses */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col justify-between">
            <div>
              <h2 className="font-semibold text-sm">
                Outcome Summary of Responses
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {selectedWeek === "ALL"
                  ? `All-time distribution (${data?.summary.totalEmails ?? 0} emails)`
                  : `Week ${selectedWeek} distribution (${data?.summary.totalEmails ?? 0} emails)`}
              </p>

              {/* Segmented Bar */}
              <div className="h-3 w-full bg-slate-100 rounded-full overflow-hidden flex my-4">
                {data?.outcomeSummary.map(
                  (item) =>
                    item.percentage > 0 && (
                      <div
                        key={item.key}
                        style={{ width: `${item.percentage}%` }}
                        className={`${item.color} h-full`}
                        title={`${item.label}: ${item.count} (${item.percentage}%)`}
                      />
                    )
                )}
              </div>

              {/* Breakdown Rows */}
              <div className="space-y-2.5">
                {data?.outcomeSummary.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between text-xs"
                  >
                    <span className="inline-flex items-center gap-2 text-slate-700 font-medium">
                      <span className={`w-2.5 h-2.5 rounded-full ${item.color}`} />
                      {item.label}
                    </span>
                    <span className="text-slate-600 font-semibold">
                      {item.count}{" "}
                      <span className="text-slate-400 font-normal">
                        ({item.percentage}%)
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Weekly Breakdown Table */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-semibold text-sm">
              Weekly Analysis Breakdown
            </h2>
            <span className="text-xs text-slate-400">
              Click any week row to filter conversations below
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Week</th>
                  <th className="px-4 py-3 text-right">Total Emails</th>
                  <th className="px-4 py-3 text-right">Agent Replies</th>
                  <th className="px-4 py-3 text-right">Follow-Ups</th>
                  <th className="px-4 py-3 text-right">Human Reviews</th>
                  <th className="px-4 py-3 text-right">Closed (No Q)</th>
                  <th className="px-5 py-3 text-right">Auto-Resolved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!data || data.weeklyStats.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-5 py-6 text-center text-slate-400 text-sm"
                    >
                      No weekly records yet.
                    </td>
                  </tr>
                ) : (
                  data.weeklyStats.map((w) => {
                    const isSelected = selectedWeek === w.weekKey;
                    return (
                      <tr
                        key={w.weekKey}
                        onClick={() => {
                          setSelectedWeek(isSelected ? "ALL" : w.weekKey);
                          setPage(1);
                        }}
                        className={`cursor-pointer transition ${
                          isSelected
                            ? "bg-blue-50/70 font-medium"
                            : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="px-5 py-3">
                          <span className="font-semibold text-slate-900">
                            {w.weekKey}
                          </span>{" "}
                          <span className="text-xs text-slate-500">
                            ({w.weekLabel})
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-medium">
                          {w.totalEmails}
                        </td>
                        <td className="px-4 py-3 text-right text-emerald-700">
                          {w.agentReplies}
                        </td>
                        <td className="px-4 py-3 text-right text-blue-700">
                          {w.followUps}
                        </td>
                        <td className="px-4 py-3 text-right text-amber-700">
                          {w.humanReviewsNeeded}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-500">
                          {w.closedNoQuestion}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700">
                            {w.autoResolutionRate}%
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Tabs & Conversations Log */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="border-b border-slate-200 px-5 pt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-6 text-sm font-medium">
              <button
                onClick={() => {
                  setActiveTab("conversations");
                  setPage(1);
                }}
                className={`pb-3 border-b-2 transition ${
                  activeTab === "conversations"
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                All Conversations
              </button>
              <button
                onClick={() => {
                  setActiveTab("escalations");
                  setPage(1);
                }}
                className={`pb-3 border-b-2 transition flex items-center gap-2 ${
                  activeTab === "escalations"
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <span>Human Reviews Needed</span>
                {data && data.summary.pendingEscalations > 0 && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                    {data.summary.pendingEscalations}
                  </span>
                )}
              </button>
              <button
                onClick={() => setActiveTab("dlq")}
                className={`pb-3 border-b-2 transition flex items-center gap-2 ${
                  activeTab === "dlq"
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <span>Failed Deliveries</span>
                {data && data.summary.failedDlqCount > 0 && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                    {data.summary.failedDlqCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {activeTab !== "dlq" && (
            <div className="p-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap gap-3">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search sender, subject, or question..."
                className="flex-1 min-w-45 px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />

              {activeTab === "conversations" && (
                <select
                  value={outcome}
                  onChange={(e) => {
                    setOutcome(e.target.value);
                    setPage(1);
                  }}
                  className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                >
                  <option value="ALL">All Outcomes</option>
                  <option value="AGENT_REPLIED">AI Replied</option>
                  <option value="FOLLOWUP_REPLIED">Follow-Up Replied</option>
                  <option value="HUMAN_ESCALATED">Human Review Needed</option>
                  <option value="CLOSED_NO_QUESTION">Closed (No Q)</option>
                  <option value="SEND_FAILED">Send Failed</option>
                </select>
              )}

              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
              >
                <option value="ALL">All Categories</option>
                {data?.categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeTab !== "dlq" ? (
            <div className="divide-y divide-slate-100">
              {loading && !data ? (
                <p className="p-8 text-center text-sm text-slate-500">
                  Loading conversations...
                </p>
              ) : !data || data.emails.length === 0 ? (
                <p className="p-8 text-center text-sm text-slate-500">
                  No matching records found.
                </p>
              ) : (
                data.emails.map((item) => {
                  const isOpen = expandedId === item._id;
                  return (
                    <div
                      key={item._id}
                      className="p-5 hover:bg-slate-50/70 transition"
                    >
                      <div
                        onClick={() => setExpandedId(isOpen ? null : item._id)}
                        className="flex flex-col md:flex-row md:items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-sm text-slate-900">
                              {item.subject}
                            </span>
                            {item.isFollowUp && (
                              <span className="text-[11px] font-medium bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">
                                Follow-Up
                              </span>
                            )}
                            <span className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">
                              {item.category}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500">
                            {item.sender} •{" "}
                            {new Date(item.receivedAt).toLocaleString()}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-medium px-2.5 py-1 rounded-full border ${
                              OUTCOME_STYLES[item.outcome] ||
                              "bg-slate-100 text-slate-700 border-slate-200"
                            }`}
                          >
                            {OUTCOME_LABELS[item.outcome] || item.outcome}
                          </span>
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                            {item.status}
                          </span>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="mt-4 space-y-3">
                          <div className="grid md:grid-cols-2 gap-4 text-sm">
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1.5">
                                Customer Question
                              </p>
                              <p className="whitespace-pre-wrap text-slate-800 leading-relaxed">
                                {item.question}
                              </p>
                            </div>

                            <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3.5">
                              <p className="text-xs font-semibold text-emerald-800 uppercase tracking-wide mb-1.5">
                                {item.reply
                                  ? "AI Reply Sent"
                                  : "Escalation / Status Note"}
                              </p>
                              <p className="whitespace-pre-wrap text-slate-800 leading-relaxed">
                                {item.reply ||
                                  item.escalationReason ||
                                  "No automated reply sent."}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2 pt-1">
                            {item.status !== "RESOLVED" && (
                              <button
                                onClick={() =>
                                  handleStatusUpdate(item._id, "RESOLVED")
                                }
                                disabled={updatingId === item._id}
                                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                {updatingId === item._id
                                  ? "Updating..."
                                  : "Mark Resolved"}
                              </button>
                            )}
                            {item.status !== "CLOSED" && (
                              <button
                                onClick={() =>
                                  handleStatusUpdate(item._id, "CLOSED")
                                }
                                disabled={updatingId === item._id}
                                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                              >
                                Close
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {data && data.pagination.totalPages > 1 && (
                <div className="px-5 py-3 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Page {data.pagination.page} of {data.pagination.totalPages}{" "}
                    ({data.pagination.total} records)
                  </span>
                  <div className="flex gap-2">
                    <button
                      disabled={page <= 1}
                      onClick={() => setPage((p) => p - 1)}
                      className="px-3 py-1.5 rounded border border-slate-200 bg-white disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      disabled={page >= data.pagination.totalPages}
                      onClick={() => setPage((p) => p + 1)}
                      className="px-3 py-1.5 rounded border border-slate-200 bg-white disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {!data || data.failedEmails.length === 0 ? (
                <p className="p-8 text-center text-sm text-slate-500">
                  No permanently failed emails in the dead-letter queue.
                </p>
              ) : (
                data.failedEmails.map((f) => (
                  <div
                    key={f._id}
                    className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <p className="font-semibold text-sm text-slate-900">
                        {f.subject}
                      </p>
                      <p className="text-xs text-slate-600">
                        To: {f.recipientEmail} • Failed after {f.attempts}{" "}
                        attempts • {new Date(f.failedAt).toLocaleString()}
                      </p>
                      <p className="text-xs text-red-700 bg-red-50 border border-red-100 px-2.5 py-1 rounded w-fit mt-1">
                        Error: {f.lastError}
                      </p>
                    </div>
                    <button
                      onClick={() => handleRetryDLQ(f.inboundEmailId)}
                      disabled={retryingId === f.inboundEmailId}
                      className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 disabled:opacity-50 shrink-0"
                    >
                      {retryingId === f.inboundEmailId
                        ? "Retrying..."
                        : "Retry Send"}
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}