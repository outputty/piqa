import { spawn } from "node:child_process";
import { QUESTION_AGENT_ENV } from "./agent.ts";
import type { ThreadMessage } from "./board.ts";

/** The words a summary asks for; the window shows a summary whole, never cut. */
export const SUMMARY_WORDS = 15;
const SUMMARY_TIMEOUT_MS = 60_000;

/** How a summary is written: in which folder and on which model. */
export interface SummaryOptions {
  cwd: string;
  /** `provider/id` of a small model, such as `claude-bridge/claude-haiku-5-5`; pi's default when absent. */
  model?: string;
}

/**
 * Writes the one-line summary a folded round of a question's discussion shows, with a one-shot `pi -p` on a small
 * model, so the summary never holds up the session or the window.
 *
 * Examples:
 *   const summary = await summarizeRound(
 *     [{ from: "user", text: "which is faster?" }, { from: "agent", text: "Parquet, 4x" }],
 *     "question Q1, Which export format? (A. CSV, B. Parquet)",
 *     { cwd },
 *   );
 *   // "User asked which format is faster; agent said Parquet, by 4x."
 *
 * Raises:
 *   Error: when pi fails, times out or prints nothing.
 */
export function summarizeRound(messages: ThreadMessage[], subject: string, options: SummaryOptions): Promise<string> {
  const model = options.model ? ["--model", options.model] : [];
  const prompt = [
    `Write one line on what this exchange did, as actions in the past tense, such as "Questioned CSV streaming; kept Parquet with zstd" or "Disagreed with the bronze layout; moved exports to silver": decided, disagreed with, questioned, dropped, added, changed, confirmed. At most ${SUMMARY_WORDS} words. Name no speaker, and never write who asked or answered what. It is about ${subject}; take the subject as known and never say something is missing. Reply with the line only.`,
    ...messages.map((message) => `${message.from}: ${message.text}`),
  ].join("\n\n");
  return new Promise((resolve, reject) => {
    const child = spawn("pi", ["-p", "--no-session", "--thinking", "off", ...model, prompt], {
      cwd: options.cwd,
      // A summary's pi registers no questions panel of its own, as a question agent's does not.
      env: { ...process.env, [QUESTION_AGENT_ENV]: "1" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    const timer = setTimeout(() => child.kill(), SUMMARY_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => (output += chunk));
    child.on("error", (error) => reject(new Error(`summary failed to start: ${error.message}`)));
    child.on("close", (code) => {
      clearTimeout(timer);
      const summary = summaryLines(output);
      if (code !== 0 || !summary) return reject(new Error(`summary failed with code ${code}`));
      resolve(summary);
    });
  });
}

/** Keeps the summary whole, as one line: a model that breaks it over lines has them joined, never cut. */
function summaryLines(output: string): string {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * Picks the small model summaries run on: a Haiku of the session's provider, else any Haiku, else the session's own.
 *
 * Examples:
 *   summaryModel(["claude-bridge/claude-haiku-4-5", "claude-bridge/claude-haiku-5-5"], "claude-bridge/claude-opus-5-5");
 *   // "claude-bridge/claude-haiku-5-5"
 */
export function summaryModel(available: string[], session: string | undefined): string | undefined {
  const haikus = available.filter((model) => /haiku/i.test(model)).sort();
  const provider = session?.split("/")[0];
  const own = haikus.filter((model) => model.startsWith(provider + "/"));
  return own.at(-1) ?? haikus.at(-1) ?? session;
}
