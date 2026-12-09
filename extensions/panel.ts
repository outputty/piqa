import type { QuestionBoard } from "./board.ts";

const ADDRESSED = /^@(q\d+[a-z]*)(?:\s+([\s\S]*))?$/i;

/** The theme calls the status line draws with. */
export interface PanelStyle {
  fg(color: "accent" | "muted" | "dim" | "warning", text: string): string;
  bold(text: string): string;
}

/** Where the questions window stands: on screen, closed, or impossible without the native binary. */
export type WindowState = "open" | "closed" | { missing: string };

/** A line the user addressed to a question: `@Q1a B notes`, `@Q1a = words`, `@Q1a question` or `@Q1a`. */
export interface AddressedLine {
  code: string;
  rest: string;
}

/** Reads a line that starts with a question's code, in any case: `@Q1A` names `Q1a`. */
export function readAddressed(text: string): AddressedLine | undefined {
  const match = ADDRESSED.exec(text.trim());
  // Only a line that starts with a code is addressed to a question.
  if (!match) return undefined;
  const [, raw, rest = ""] = match;
  return { code: "Q" + raw.slice(1).toLowerCase(), rest: rest.trim() };
}

/**
 * Reads an answer that picks an option: its letter first, then any notes, `B keep the old CSV too`.
 *
 * Returns:
 *   The option's index and the notes, or undefined when the words do not start with one of the question's letters.
 */
export function readOptionAnswer(
  board: QuestionBoard,
  code: string,
  rest: string,
): { option: number; notes: string } | undefined {
  const match = /^([a-z])(?:\s+([\s\S]*))?$/i.exec(rest);
  // An answer by option starts with a lone letter.
  if (!match) return undefined;
  const option = board.optionIndex(code, match[1]);
  // A letter past the last option starts ordinary words.
  if (option < 0) return undefined;
  return { option, notes: (match[2] ?? "").trim() };
}

/**
 * Draws the one line above the editor that stands for the questions window: the counts, and how to open the window
 * or why it cannot open.
 *
 * Examples:
 *   statusLine(board, "closed", style); // "● Questions (2 open) · click to open the window · @Q1 … asks its agent"
 */
export function statusLine(board: QuestionBoard, window: WindowState, style: PanelStyle): string {
  const { open, blocking } = board.countOpen();
  const counts = `${open} open${blocking ? `, ${blocking} blocking` : ""}`;
  const action =
    typeof window === "object"
      ? style.fg("warning", `no questions window: ${window.missing}`)
      : style.fg("dim", window === "open" ? "window open" : "click to open the window");
  return (
    style.fg(open ? "accent" : "dim", open ? "● " : "○ ") +
    style.bold("Questions") +
    style.fg("muted", ` (${counts}) · `) +
    action +
    style.fg("dim", " · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers")
  );
}
