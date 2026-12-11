import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Question, Section, Summary } from "./board.ts";

/** One session's questions and answers, as stored on disk. */
export interface QuestionRecord {
  /** The pi session the questions were asked in. */
  sessionId: string;
  /** Its session file, which `pi --session <file>` resumes. */
  sessionFile?: string;
  sessionName?: string;
  cwd: string;
  updatedAt: string;
  questions: Question[];
  /** The sections' preambles and discussions; a set stored before sections had pages has none. */
  sections?: Section[];
  /** The executive summary and the user's steering; a set stored before the summary had a page has none. */
  summary?: Summary;
  /** Whether the window hides answered questions. */
  hideAnswered?: boolean;
}

/**
 * Keeps every session's questions and answers in a file of its own, `<root>/<project>/<session id>.json`, so a
 * session can be resumed with them, and another session can take them up or read them as context.
 *
 * Examples:
 *   const store = new QuestionStore(join(getAgentDir(), "questions"), ctx.cwd);
 *   store.save(record);
 *   store.list()[0].sessionId; // the most recently changed set first
 */
export class QuestionStore {
  private readonly dir: string;

  constructor(root: string, cwd: string) {
    // One project reached through a symlink, such as macOS's /var → /private/var, keeps one folder.
    this.dir = join(root, projectFolder(realpathSync(cwd)));
  }

  /** Writes a session's record whole, through a temporary file so a crash never leaves half a file. */
  save(record: QuestionRecord): void {
    mkdirSync(this.dir, { recursive: true });
    const path = this.pathOf(record.sessionId);
    writeFileSync(path + ".tmp", JSON.stringify(record, null, 2) + "\n");
    renameSync(path + ".tmp", path);
  }

  /** Lists the project's records, the most recently changed first. */
  list(): QuestionRecord[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      // A project that never asked a question has no folder yet.
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(join(this.dir, name), "utf8")) as QuestionRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Reads one session's record by its ID, or by the start of it.
   *
   * Raises:
   *   Error: when no record, or more than one, matches.
   */
  load(id: string): QuestionRecord {
    const matches = this.list().filter((record) => record.sessionId.startsWith(id));
    // An ID that matches nothing or several would take up the wrong questions.
    if (matches.length !== 1) throw new Error(`${matches.length} question sets match "${id}"; /questions lists them`);
    return matches[0];
  }

  /** Returns the file a session's record lives in. */
  /** Returns the file a session's record is saved in, which its question agents read the board from. */
  pathOf(sessionId: string): string {
    return join(this.dir, sessionId + ".json");
  }
}

/** Names the folder of a project the way pi names its session folders: the path with separators replaced. */
function projectFolder(cwd: string): string {
  return "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--";
}

/**
 * Writes a record as context another session can read: each question with its status, answer and rounds.
 *
 * Returns:
 *   The record as plain text, question by question.
 */
export function describeRecord(record: QuestionRecord): string {
  const questions = record.questions.map((question) => {
    const head = `${question.code}${question.parent ? ` (follows ${question.parent})` : ""}: ${question.question} - ${question.status === "final" ? `answered: ${question.answer}` : "open"}`;
    const thread = question.thread.map((message) => `  ${message.from}: ${message.text}`);
    return [head, ...thread].join("\n");
  });
  return [
    `Questions and answers from session ${record.sessionId}${record.sessionName ? ` (${record.sessionName})` : ""}, ${record.updatedAt}:`,
    ...questions,
  ].join("\n\n");
}
