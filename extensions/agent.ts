import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Revision } from "./board.ts";
import { newestOfFamily } from "./models.ts";
import { AGENT_SCOPE_ENV, QUESTIONS_RECORD_ENV } from "./revise.ts";

/** The environment flag a question agent runs under, so it registers no questions panel of its own. */
export const QUESTION_AGENT_ENV = "OUTPUTTY_QUESTION_AGENT";
/** The extension that gives a question's agent its `revise_question` and `answer_question` tools. */
const REVISE_EXTENSION = fileURLToPath(new URL("./revise.ts", import.meta.url));

/**
 * Picks the model a question's or a section's agent runs on: a Sonnet of the session's provider, else any Sonnet, else
 * the session's own. Each agent starts its own pi and writes its own prompt cache, so it stays off the session's Opus.
 *
 * Examples:
 *   agentModel(["claude-bridge/claude-sonnet-5-5", "claude-bridge/claude-opus-5-5"], "claude-bridge/claude-opus-5-5");
 *   // "claude-bridge/claude-sonnet-5-5"
 */
export function agentModel(available: string[], session: string | undefined): string | undefined {
  return newestOfFamily(/sonnet/i, available, session);
}

/** How a question agent is started and where its replies go. */
export interface QuestionAgentOptions {
  cwd: string;
  /** `provider/id` of the model the agent runs on, as `agentModel` picks it; pi's default when absent. */
  model?: string;
  onReply: (text: string) => void;
  onError: (message: string) => void;
  /** The session's saved record, which `read_questions` reads every question, answer and discussion from. */
  record?: string;
  /** Which page the agent serves; a section's agent revises any of its questions and the section's preamble. */
  scope?: "question" | "section";
  /** Called with each revision the agent makes with `revise_question`; a section's agent names the question's code. */
  onRevise: (revision: Revision & { code?: string }) => void;
  /** Called with each new preamble a section's agent writes with `revise_section`. */
  onReviseSection?: (preamble: string) => void;
  /** Called with each set of choices the agent offers the user with `offer_choices`. */
  onOfferChoices?: (offer: ChoiceOffer) => void;
  /** Called when the agent answers its question for the user with `answer_question`. */
  onAnswer: (answer: AgentAnswer) => void;
}

/** Choices an agent offers the user under its reply, which the window shows as buttons or checkboxes. */
export interface ChoiceOffer {
  prompt: string;
  choices: string[];
  multiple?: boolean;
}

/** The answer a question's agent gives for the user: option letters or the user's own words, and their notes. */
export interface AgentAnswer {
  options?: string[];
  own?: string;
  notes?: string;
}

/**
 * The agent the user talks to about one question: a `pi --mode rpc` child of its own, so the discussion never
 * blocks the session that asked. It starts on the first message and keeps its conversation until stopped.
 *
 * Examples:
 *   const agent = new QuestionAgent({ cwd, onReply: (text) => board.addMessage("Q1", { from: "agent", text }), onError });
 *   agent.send("How is A different from two models?");
 */
export class QuestionAgent {
  private child?: ChildProcess;
  private buffer = "";
  private replyParts: string[] = [];
  private isRunning = false;

  private readonly options: QuestionAgentOptions;

  constructor(options: QuestionAgentOptions) {
    this.options = options;
  }

  /** Sends the user's message; a message sent while the agent answers is queued as a follow-up. */
  send(text: string): void {
    const child = this.child ?? this.start();
    const command = { type: "prompt", message: text, ...(this.isRunning ? { streamingBehavior: "followUp" } : {}) };
    this.isRunning = true;
    child.stdin?.write(JSON.stringify(command) + "\n");
  }

  /** Ends the agent's process; its conversation ends with it. */
  stop(): void {
    this.child?.stdin?.end();
    this.child = undefined;
  }

  /** Starts the child process and wires its output to the reply callback. */
  private start(): ChildProcess {
    const model = this.options.model ? ["--model", this.options.model] : [];
    const child = spawn("pi", ["--mode", "rpc", "--no-session", "-e", REVISE_EXTENSION, ...model], {
      cwd: this.options.cwd,
      env: {
        ...process.env,
        [QUESTION_AGENT_ENV]: "1",
        [AGENT_SCOPE_ENV]: this.options.scope ?? "question",
        ...(this.options.record ? { [QUESTIONS_RECORD_ENV]: this.options.record } : {}),
      },
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.readRecords(chunk));
    child.on("error", (error) => this.options.onError(`question agent failed to start: ${error.message}`));
    child.on("exit", (code) => this.handleExit(code));
    this.child = child;
    return child;
  }

  /** Splits stdout into JSON records on LF only, as the RPC framing requires. */
  private readRecords(chunk: string): void {
    this.buffer += chunk;
    let end = this.buffer.indexOf("\n");
    while (end >= 0) {
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      this.handleRecord(line);
      end = this.buffer.indexOf("\n");
    }
  }

  /** Collects the assistant's text and hands the reply over once the agent settles. */
  private handleRecord(line: string): void {
    let record: {
      type?: string;
      success?: boolean;
      error?: string;
      message?: { role?: string; content?: { type: string; text?: string }[] };
      toolName?: string;
      args?: Revision & AgentAnswer & Partial<ChoiceOffer> & { code?: string; preamble?: string };
    };
    try {
      record = JSON.parse(line);
    } catch {
      // Stdout carries only protocol records; a line that is not JSON is not one of them.
      return;
    }
    if (record.type === "response" && record.success === false) this.options.onError(`question agent: ${record.error}`);
    if (record.type === "message_end" && record.message?.role === "assistant")
      this.replyParts.push(textOf(record.message.content));
    // The tool itself only acknowledges; the revision takes effect here, in the session that owns the question.
    if (record.type === "tool_execution_start" && record.toolName === "revise_question" && record.args)
      this.options.onRevise(record.args);
    if (record.type === "tool_execution_start" && record.toolName === "answer_question" && record.args)
      this.options.onAnswer(record.args);
    if (record.type === "tool_execution_start" && record.toolName === "offer_choices" && record.args?.prompt)
      this.options.onOfferChoices?.({
        prompt: record.args.prompt,
        choices: record.args.choices ?? [],
        multiple: record.args.multiple,
      });
    if (record.type === "tool_execution_start" && record.toolName === "revise_section" && record.args?.preamble)
      this.options.onReviseSection?.(record.args.preamble);
    if (record.type === "agent_settled") this.finishReply();
  }

  /** Passes the settled reply on and clears it for the next turn. */
  private finishReply(): void {
    const reply = this.replyParts.filter(Boolean).join("\n\n");
    this.replyParts = [];
    this.isRunning = false;
    if (reply) this.options.onReply(reply);
  }

  /** Reports an exit nobody asked for, since the user's next message would otherwise vanish. */
  private handleExit(code: number | null): void {
    const wasStopped = this.child === undefined;
    this.child = undefined;
    this.isRunning = false;
    if (!wasStopped) this.options.onError(`question agent exited with code ${code}`);
  }
}

/** Joins the text blocks of an assistant message. */
function textOf(content: { type: string; text?: string }[] = []): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}
