/** The reply that closed the session's latest turn, which the summary page shows above everything else. */
export interface SessionReply {
  text: string;
  /** When the session wrote it, as an ISO time. */
  at: string;
}

/** One entry of a session's branch, as `ctx.sessionManager.getBranch()` gives it. */
interface BranchEntry {
  type: string;
  timestamp: string;
  message?: { role: string; content: unknown };
}

/**
 * Reads the reply that closed the session's latest turn, its executive summary and recap included, so the summary page
 * opens with exactly what the session last told the user.
 *
 * Examples:
 *   latestReply(ctx.sessionManager.getBranch())?.text; // "Today's calls can do part of the job, …"
 */
export function latestReply(entries: readonly BranchEntry[]): SessionReply | undefined {
  return entries
    .flatMap((entry) =>
      entry.type === "message" && entry.message?.role === "assistant"
        ? [{ text: messageText(entry.message.content).trim(), at: entry.timestamp }]
        : [],
    )
    .filter((reply) => reply.text)
    .at(-1);
}

/** Reads the text of a message's content, a string or a list of blocks. */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}
