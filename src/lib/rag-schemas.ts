import z from "zod";

export const SubQueriesSchema = z.object({
  queries: z
    .array(z.string())
    .min(1)
    .max(4)
    .describe(
      "1 to 4 short, focused search queries covering every distinct question, product SKU, or topic in the email."
    ),
});
export const CombinedRagSchema = z.object({
  explicitlyAsksForPriceOrQuote: z
    .boolean()
    .describe(
      "ONLY true if the customer text explicitly asks for price, cost, rate, quotation, quote, or discount."
    ),
  explicitlyAsksForClaimVisitOrMissingDoc: z
    .boolean()
    .describe(
      "ONLY true if the customer explicitly asks for a warranty/repair claim, factory visit date, or documents/certificates missing from the Retrieved Context."
    ),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe("Confidence (0.0 to 1.0) that the Retrieved Context answers the question."),
  reason: z.string().describe("Short 1-line explanation of the triage decision."),
  emailReply: z
    .string()
    .describe(
      "ONLY the email body (no greeting, no sign-off/footer) grounded strictly in the Retrieved Context, with blank lines between paragraphs and '- ' bullets for multi-part answers."
    ),
  category: z.string().describe("Short topic label, e.g., Solar, EV, Pricing, Warranty."),
  containsAnswerableQuestion: z
    .boolean()
    .describe("True if the customer asks a question that can be answered from the context."),
});