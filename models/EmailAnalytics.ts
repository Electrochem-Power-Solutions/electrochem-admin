import mongoose, { Schema, Document, Model } from "mongoose";

export interface IEmailRecord extends Document {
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
  receivedAt: Date;
}

const EmailRecordSchema = new Schema<IEmailRecord>(
  {
    inboundEmailId: { type: String, required: true, unique: true, index: true },
    threadId: { type: String, required: true, index: true },
    messageId: { type: String, index: true },
    inReplyTo: { type: String, default: null },
    sender: { type: String, required: true, index: true },
    subject: { type: String, required: true },
    question: { type: String, required: true },
    reply: { type: String, default: "" },
    isFollowUp: { type: Boolean, default: false },
    category: { type: String, default: "General" },
    outcome: {
      type: String,
      enum: [
        "AGENT_REPLIED",
        "FOLLOWUP_REPLIED",
        "HUMAN_ESCALATED",
        "CLOSED_NO_QUESTION",
        "SEND_FAILED",
      ],
      required: true,
    },
    escalationReason: { type: String },
    status: {
      type: String,
      enum: ["PENDING", "RESOLVED", "CLOSED"],
      default: "RESOLVED",
    },
    receivedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const EmailRecord: Model<IEmailRecord> =
  mongoose.models.EmailRecord ||
  mongoose.model<IEmailRecord>("EmailRecord", EmailRecordSchema);

export interface IFailedEmailDLQ extends Document {
  inboundEmailId: string;
  threadId: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  messageId?: string;
  attempts: number;
  lastError: string;
  failedAt: Date;
}

const FailedEmailDLQSchema = new Schema<IFailedEmailDLQ>(
  {
    inboundEmailId: { type: String, required: true, unique: true },
    threadId: { type: String, required: true },
    recipientEmail: { type: String, required: true },
    subject: { type: String, required: true },
    bodyText: { type: String, required: true },
    messageId: { type: String },
    attempts: { type: Number, required: true },
    lastError: { type: String, required: true },
    failedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const FailedEmailDLQ: Model<IFailedEmailDLQ> =
  mongoose.models.FailedEmailDLQ ||
  mongoose.model<IFailedEmailDLQ>("FailedEmailDLQ", FailedEmailDLQSchema);