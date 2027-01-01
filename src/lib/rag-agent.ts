import { Resend } from "resend";
import { generateText, Output } from "ai";
import { google } from "@ai-sdk/google";
import { SubQueriesSchema, CombinedRagSchema } from "./rag-schemas";
import { systemPrompt } from "./rag-prompts";
import { buildHtmlEmail,composePlainEmail} from "./formatting-text";
import {
  appendThreadMessage,
  bufferEmailOutcomeForDB,
  findThreadIdByHeaders,
  getThreadHistory,
  mapMessageIdToThread,
  PendingRetryJob,
  QueuedInboundEmail,
  queueEmailRetry,
  vectorIndex,
} from "./benchmark-store";
import { redis } from "./redis";

const resend = new Resend(process.env.RESEND_API_KEY);
const MODEL_NAME = process.env.LLM_MODEL_NAME || "gemini-3.5-flash-lite";
const HANDLED_TTL_SECONDS = 60 * 60 * 24 * 7;


async function retrieveContextWithSubQueries(
  subject: string,
  body: string,
  formattedHistory: string,
) {
  const fallbackQuery = `Subject: ${subject}\n${body}`.slice(0, 1500);
  let subQueries: string[] = [fallbackQuery];

  try {
    const { output } = await generateText({
      model: google(MODEL_NAME),
      output: Output.object({ schema: SubQueriesSchema }),
      prompt: `Break this customer email into 1 to 4 concise, standalone knowledge-base search queries so every distinct question, product spec, or company detail is retrieved separately.
              - If it is a follow-up referencing an earlier product ("this battery", "its warranty"), resolve the reference using the Previous Conversation History.
              - If the email asks for multiple unrelated things (e.g., company overview + GST number + EV warranty + golf cart warranty), generate a separate short query for each.

              Previous Conversation History:
              ${formattedHistory}

              Latest Email Subject: ${subject}
              Latest Email Body:
              ${body.slice(0, 1500)}`,
    });

    if (output.queries.length > 0) {
      subQueries = output.queries;
    }
    // 
    // console.log("Sub-query decomposition successful:", subQueries);
  } catch (err) {
    console.warn("Sub-query decomposition failed, using fallback query:", err);
  }

  // Query Upstash Vector in parallel for every sub-query
  const resultsPerQuery = await Promise.all(
    subQueries.map((q) =>
      vectorIndex.query<{ section: string; text: string }>({
        data: q,
        topK: 6,
        includeMetadata: true,
      }),
    ),
  );

  // Deduplicate by vector ID, keeping the highest similarity score
  const uniqueChunks = new Map<
    string,
    { id: string; score: number; section: string; text: string }
  >();

  for (const matches of resultsPerQuery) {
    for (const m of matches) {
      if (!m.metadata?.text) continue;
      const key = m.id.toString();
      const existing = uniqueChunks.get(key);
      if (!existing || m.score > existing.score) {
        uniqueChunks.set(key, {
          id: key,
          score: m.score,
          section: m.metadata.section || "General",
          text: m.metadata.text,
        });
      }
    }
  }

  // Rank merged chunks and take the top 10 unique chunks
  const merged = Array.from(uniqueChunks.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);

  const topScore = merged[0]?.score ?? 0;
  const retrievedContext = merged
    .map((c, i) => `[Chunk ${i + 1} | ${c.section}]\n${c.text}`)
    .join("\n\n---\n\n");

  return { subQueries, topScore, retrievedContext };
}

export async function sendEmailWithRetryTracking(job: PendingRetryJob) {
  const attempt = job.attempts + 1;
  const fromAddress =
    process.env.SUPPORT_FROM_EMAIL || "sales@electrochembattery.com";
  const replyToAddress =
    process.env.SUPPORT_REPLY_TO_EMAIL || "sales@electrochempower.in";
  const { data, error } = await resend.emails.send({
    from: fromAddress,
    replyTo: replyToAddress,
    to: job.recipientEmail,
    subject: job.subject,
    text: job.bodyText.replace(/\*\*(.+?)\*\*/g, "$1"),
    html: buildHtmlEmail(job.bodyText),
    headers: job.messageId
      ? { "In-Reply-To": job.messageId, References: job.messageId }
      : undefined,
  });

  if (error || !data?.id) {
    const errMsg = error?.message || "Unknown Resend send error";
    console.error(
      `Send failed for ${job.recipientEmail} (Attempt ${attempt}):`,
      errMsg,
    );
    await queueEmailRetry({ ...job, attempts: attempt, lastError: errMsg });
    return { sent: false, error: errMsg };
  }

  // Map the outbound Resend email ID so future replies can be matched to this thread
  await mapMessageIdToThread(
    `<${data.id}@electrochembattery.com>`,
    job.threadId,
  );
  return { sent: true, id: data.id };
}

export async function evaluateAndProcessEmail(email: QueuedInboundEmail) {
  // 0. Skip if an earlier attempt already replied, escalated or queued a send
  const handledKey = `handled:${email.inboundEmailId}`;
  if (await redis.get(handledKey)) {
    return { action: "already_handled" };
  }
  const markHandled = () =>
    redis.set(handledKey, "1", { ex: HANDLED_TTL_SECONDS });

  // 1. Check if this email is a follow-up using In-Reply-To / References
  const existingThreadId = await findThreadIdByHeaders(
    email.inReplyTo,
    email.references,
  );
  const isFollowUp = Boolean(existingThreadId);
  const threadId = existingThreadId || email.inboundEmailId;

  // Map current inbound messageId to threadId
  await mapMessageIdToThread(email.messageId, threadId);

  // Load previous Q&A context if it's a follow-up
  const history = isFollowUp ? await getThreadHistory(threadId) : [];
  const formattedHistory = history.length
    ? history
        .map(
          (m) => `${m.role === "customer" ? "Customer" : "Agent"}: ${m.text}`,
        )
        .join("\n\n")
    : "None (First email in thread)";

  // 2. Multi-query RAG retrieval (handles multi-topic & follow-up emails)
  const { topScore, retrievedContext } = await retrieveContextWithSubQueries(
    email.subject,
    email.body,
    formattedHistory,
  );

  // 3. Gemini call for Triage + Contextual Reply
  const { output: decision } = await generateText({
    model: google(MODEL_NAME),
    output: Output.object({ schema: CombinedRagSchema }),
    system: `${systemPrompt}\n\nRetrieved Context:\n${retrievedContext}`,
    prompt: `Is Follow-Up: ${isFollowUp ? "Yes" : "No"}\n\nPrevious Conversation History:\n${formattedHistory}\n\nLatest Customer Email:\nSubject: ${email.subject}\nBody:\n${email.body}`,
  });

  const appendCustomerMessage = () =>
    appendThreadMessage(threadId, {
      role: "customer",
      text: email.body,
      timestamp: email.receivedAt,
    });

  const outcomeBase = {
    inboundEmailId: email.inboundEmailId,
    threadId,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    sender: email.sender,
    subject: email.subject,
    question: email.body,
    isFollowUp,
    category: decision.category || "General",
    receivedAt: email.receivedAt,
  };

  const asksForHuman =
    decision.explicitlyAsksForClaimVisitOrMissingDoc ||
    decision.explicitlyAsksForPriceOrQuote;

  // CASE A: No question asked -> Close
  if (!decision.containsAnswerableQuestion && !asksForHuman) {
    await appendCustomerMessage();
    await bufferEmailOutcomeForDB({
      ...outcomeBase,
      reply: "",
      outcome: "CLOSED_NO_QUESTION",
      status: "CLOSED",
    });

    return { action: "closed_no_question", threadId };
  }

  const finalConfidence = 0.4 * topScore + 0.6 * decision.confidence;
  const requiresHuman =
    asksForHuman || topScore < 0.72 || finalConfidence < 0.7;

  // CASE B: Escalate to Human
  if (requiresHuman) {
    console.log(
      `Escalating email ${email.inboundEmailId} to human support due to low confidence or explicit request.`,
    );
    const reason = decision.reason || "Needs human review";
    const { error } = await resend.emails.send({
      from: process.env.SUPPORT_FROM_EMAIL || "sales@electrochembattery.com",
      to: process.env.HUMAN_ESCALATION_EMAIL!,
      replyTo: email.sender,
      subject: `[Action Required - ${decision.category}] Human Review: ${email.subject}`,
      text: `A customer email requires human review.\n\nFrom: ${email.sender}\nFollow-Up: ${isFollowUp ? "Yes" : "No"}\nSubject: ${email.subject}\nReason: ${reason}\n\nMessage:\n${email.body}`,
    });
    const replyToAddress =
      process.env.SUPPORT_REPLY_TO_EMAIL || "sales@electrochempower.in";
    await resend.emails.send({
      from: process.env.SUPPORT_FROM_EMAIL || "sales@electrochembattery.com",
      to: email.sender!,
      replyTo: replyToAddress,
      subject: `Re: ${email.subject}`,
      text: `Dear Sir/Madam,\n\nThank you for reaching out to us. Your email has been escalated to our human support team for further assistance. We will get back to you shortly.\n\nBest regards,\nSales & Support Team\nElectrochem Power Systems Private Limited (ELECTROCHEM – INFINITE POWER)\nNoida, Uttar Pradesh | https://www.electrochem-store.com/`,
    });
    if (error) throw new Error(`Escalation failed: ${error.message}`);
    await markHandled();

    await appendCustomerMessage();
    await bufferEmailOutcomeForDB({
      ...outcomeBase,
      reply: "",
      outcome: "HUMAN_ESCALATED",
      escalationReason: reason,
      status: "PENDING",
    });

    return { action: "escalated_to_human", threadId };
  }

  // CASE C: Send AI Reply
  const replySubject = /^re:/i.test(email.subject)
    ? email.subject
    : `Re: ${email.subject}`;
  const formattedReply = composePlainEmail(decision.emailReply);
  const plainReply = formattedReply.replace(/\*\*(.+?)\*\*/g, "$1");

  const sendResult = await sendEmailWithRetryTracking({
    inboundEmailId: email.inboundEmailId,
    threadId,
    recipientEmail: email.sender,
    subject: replySubject,
    bodyText: formattedReply,
    messageId: email.messageId,
    attempts: 0,
  });
  await markHandled();

  await appendCustomerMessage();
  await appendThreadMessage(threadId, {
    role: "agent",
    text: plainReply,
    timestamp: Date.now(),
  });

  await bufferEmailOutcomeForDB({
    ...outcomeBase,
    reply: plainReply,
    outcome: !sendResult.sent
      ? "SEND_FAILED"
      : isFollowUp
        ? "FOLLOWUP_REPLIED"
        : "AGENT_REPLIED",
    status: sendResult.sent ? "RESOLVED" : "PENDING",
  });

  return {
    action: isFollowUp ? "followup_replied" : "agent_replied",
    threadId,
  };
}
