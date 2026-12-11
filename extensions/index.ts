import { Type } from "typebox";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { assertRunsAlone } from "./examples.ts";
import { agentModel, QuestionAgent, QUESTION_AGENT_ENV, type AgentAnswer, type ChoiceOffer } from "./agent.ts";
import {
  DEFAULT_SECTION,
  QuestionBoard,
  SECTION_KEY,
  SUMMARY_SHAPE,
  type AnswerBy,
  type AskInput,
  type Question,
  type Revision,
  type Section,
  type Summary,
  type ThreadMessage,
  type TicketSummary,
} from "./board.ts";
import type { PageMessage, pageState } from "./page.ts";
import { readAddressed, readOptionAnswer, statusLine, type WindowState } from "./panel.ts";
import { latestReply, messageText } from "./reply.ts";
import { describeRecord, QuestionStore, type QuestionRecord } from "./store.ts";
import { summarizeRound, summaryModel } from "./summary.ts";
import type { QuestionWindow } from "./window.ts";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";

const ENTRY_TYPE = "questions";
/** The notes the extension writes into a thread as the agent's, which are not something the agent said. */
const NOTE = /^(revised: |answered for you: |could not )/;
/** Tells whether a round's summary is in the current shape, one line of actions; one in an older shape is written again. */
const isCurrentSummary = (opening: ThreadMessage) => !!opening.summary && opening.summaryShape === SUMMARY_SHAPE;
/** The key of the summary page's steering among question codes, in the summaries being written. */
const SUMMARY_KEY = "★summary";
const WIDGET_KEY = "questions";
/** Starts an answer in the user's own words: `@Q1 = JSON lines`. */
const OWN_ANSWER = /^=\s*/;
const CONTEXT_CHARS = 2000;
const RECENT_REPLIES = 3;

/**
 * Lets a session ask the user questions without stopping: `ask` returns at once, the questions live in a native
 * window that one status line above the editor opens, and the user answers there or starts a line with its code: `@Q1 …` talks to the question's own agent,
 * `@Q1 B notes` or `@Q1 = …` answers it, which wakes the session to check the answer and go on or reopen it. A blocking question
 * makes `ask` wait for the final answer.
 */
export default function orchestrateQuestions(pi: ExtensionAPI): void {
  // A question agent is a pi child of its own; a panel there would let it ask questions nobody sees.
  if (process.env[QUESTION_AGENT_ENV]) return;
  const questions = new QuestionSession(pi);
  questions.register();
}

/** The questions of one session: the board, each question's agent, the window and the waiting `ask` calls. */
class QuestionSession {
  private board = new QuestionBoard();
  private readonly agents = new Map<string, QuestionAgent>();
  private readonly thinking = new Set<string>();
  /** Sections whose agent owes the session a report on work it was handed with `section_work`. */
  private readonly reporting = new Set<string>();
  private readonly waiters = new Map<string, (answer: string) => void>();
  /** The rounds whose summary is being written, as `Q1:2`, so a save while one runs starts no second. */
  private readonly summarizing = new Set<string>();
  /** The summaries run one after another, so a set with many closed rounds starts one pi at a time. */
  private summaryQueue: Promise<void> = Promise.resolve();
  /** The question whose page is open in the window. */
  private active?: string;
  /** The section whose page is open in the window, in place of a question's. */
  private activeSection?: string;
  /** Whether the executive summary's page is open in the window. */
  private isSummaryOpen = false;
  private hideAnswered = false;
  private error?: string;
  private panelTui?: { requestRender(): void };
  /** The window and its page renderer, imported at the session's first question, since a session that asks none never shows them. */
  private view?: { window: QuestionWindow; QuestionWindow: typeof QuestionWindow; pageState: typeof pageState };
  private viewLoading?: Promise<void>;
  private store?: QuestionStore;
  private ctx?: ExtensionContext;

  private readonly pi: ExtensionAPI;

  constructor(pi: ExtensionAPI) {
    this.pi = pi;
  }

  /** Registers the tools, the input routing and the session hooks. */
  register(): void {
    this.pi.on("session_start", async (_event, ctx) => this.restore(ctx));
    this.pi.on("session_tree", async (_event, ctx) => this.restore(ctx));
    // The summary page opens with the reply that closed the latest turn, so a finished turn redraws an open window.
    this.pi.on("agent_end", async () => this.refresh());
    this.pi.on("session_shutdown", async () => {
      this.stopAgents();
      // A window left open would outlive the session and answer into nothing.
      this.view?.window.close();
    });
    this.registerAsk();
    this.registerReopen();
    this.registerSectionWork();
    this.registerSteering();
    this.registerDrop();
    this.registerAnswerAndClose();
    this.pi.on("input", async (event, ctx) => this.route(event.text, ctx));
    this.pi.registerCommand("questions", {
      description:
        "Resume another session's questions here, or add them as context: /questions [resume|context] [session id]",
      handler: async (args, ctx) => this.takeUp(args, ctx),
    });
  }

  /** Registers the tool the session asks with. */
  private registerAsk(): void {
    this.pi.registerTool({
      name: "ask",
      label: "Ask",
      description:
        "Asks the user one question. It returns at once with the question's code, and the answer arrives later as a message once it and its follow-ups are answered; with blocking: true it waits for the final answer and returns it.",
      promptSnippet: "Ask the user a question without stopping your work",
      promptGuidelines: [
        "Keep question to one short sentence, the page's title, and put what it is about and why it is asked in description.",
        "Use ask for every question to the user, one call per question, with its own example and its options; give each option a context saying what exactly it does, with an example, and why it is suggested or not. Leave out an Other option: the user answers in their own words in the window's Ask box.",
        "Write every example, the question's and each option's, as one file that runs as is in an empty folder: it imports no relative path such as ./crm.ts, pastes in each definition it uses from the repo's files, imports only installed packages, and shows its real output.",
        "Give each top question a short section, such as Export or Permissions, reusing an earlier question's section where it fits, so the window groups questions by topic; a follow-up stays in its parent's section.",
        "Pass preamble with a section's first question, and again whenever its context changes, so the section's page opens with what the user needs to know.",
        "Make each section unblock one piece of work on its own: an answer reaches you once its question and every follow-up under it are answered, and a section's last answer tells you to start that section's work while the user answers the rest.",
        "Pass parent to ask for a follow-up to an earlier question, so the questions form a tree; a follow-up goes at most two levels below a top question (Q1, Q1a, Q1aa).",
        "Set blocking in ask only when the next step cannot start without the answer; otherwise keep working.",
        'Set multiple in ask when the user may pick several options, and exclusive for options that cannot hold together, such as [["A", "B"]].',
        'Set waitsFor in ask on a question that can only be answered after others, such as whether to file the ticket: the codes it depends on, or "all" for every other question.',
      ],
      parameters: Type.Object({
        question: Type.String({ description: "The question itself, one short sentence; it is the page's title" }),
        description: Type.Optional(
          Type.String({
            description: "The lead under the title, markdown: what the question is about and why it is asked",
          }),
        ),
        example: Type.Optional(
          Type.String({
            description:
              "Its own end-to-end example, as the user would write it, one file that runs as is in an empty folder, with no relative import, with its output, as markdown: code in a fenced block, such as ```ts; an example with no fence shows as one code block",
          }),
        ),
        options: Type.Optional(
          Type.Array(
            Type.Object({
              label: Type.String(),
              detail: Type.Optional(Type.String({ description: "A few words on what it changes and costs" })),
              context: Type.Optional(
                Type.String({
                  description:
                    "What exactly the option does, shown as an example that runs as is, and why it is suggested or not",
                }),
              ),
            }),
          ),
        ),
        section: Type.Optional(
          Type.String({ description: "The section the window lists the question under, such as Export" }),
        ),
        preamble: Type.Optional(
          Type.String({
            description:
              "The section's preamble, markdown: the few plain lines a reader needs before its questions - what is being built, what is settled, why these questions. It replaces the section's earlier preamble",
          }),
        ),
        parent: Type.Optional(Type.String({ description: "The code of the question this one follows, such as Q1" })),
        blocking: Type.Optional(Type.Boolean({ description: "Wait for the final answer before returning" })),
        multiple: Type.Optional(Type.Boolean({ description: "Let the user pick several options" })),
        exclusive: Type.Optional(
          Type.Array(Type.Array(Type.String()), {
            description: 'Groups of option letters of which the user may pick at most one, such as [["A", "B"]]',
          }),
        ),
        waitsFor: Type.Optional(
          Type.Union([Type.Array(Type.String()), Type.Literal("all")], {
            description:
              'The codes of the questions to answer first, such as ["Q1", "Q2"], or "all" for every other question',
          }),
        ),
      }),
      execute: async (_id, params: AskInput, signal, _onUpdate, ctx) => this.ask(params, signal, ctx),
    });
  }

  /** Registers the tool the session hands a section's checks and spikes to that section's agent with. */
  private registerSectionWork(): void {
    this.pi.registerTool({
      name: "section_work",
      label: "Section work",
      description:
        "Hands one section's checks, spikes and code reading to that section's agent, which runs on a cheaper model with a short context of its own, and returns at once; the agent's report arrives later as a message.",
      promptGuidelines: [
        "Use section_work for a section's checks, spikes and code reading rather than running them yourself: each of your own tool calls re-reads this session's whole history. Keep the decisions, the questions and the summary yourself.",
        "Brief section_work with what to check, which fact a spike settles and which files to read: the section's agent sees the section's questions and answers, not this session.",
      ],
      parameters: Type.Object({
        section: Type.String({ description: "The section whose agent does the work, such as Export" }),
        brief: Type.String({ description: "What to check, which fact a spike settles, and which files to read" }),
      }),
      execute: async (_id, params: { section: string; brief: string }) => {
        this.handToSection(params.section, params.brief);
        return {
          content: [
            { type: "text", text: `Section ${params.section}'s agent has the work; its report arrives as a message.` },
          ],
          details: {},
        };
      },
    });
  }

  /** Registers the tool the session sends an answer back with. */
  private registerReopen(): void {
    this.pi.registerTool({
      name: "reopen_question",
      label: "Reopen question",
      description: "Sends a final answer back to the user, with why it does not fit, and opens the question again.",
      promptGuidelines: [
        "Use reopen_question when a final answer conflicts with a fact, a principle or the code, naming the conflict in why.",
      ],
      parameters: Type.Object({ code: Type.String(), why: Type.String() }),
      execute: async (_id, params: { code: string; why: string }) => {
        const dependents = this.board.dependentsOf(params.code);
        this.board.reopen(params.code, params.why);
        this.reopenDependents(params.code, dependents);
        this.save();
        const also = dependents.length ? `, with ${dependents.join(", ")} that wait for it` : "";
        this.ctx?.ui.notify(`${params.code} reopened${also}: ${params.why}`, "warning");
        return {
          content: [
            {
              type: "text",
              text: `${params.code} is open again${also}; each next answer arrives as a message once its follow-ups are answered.`,
            },
          ],
          details: {},
        };
      },
    });
  }

  /**
   * Registers the tools the session keeps the executive summary with and acts on the user's steering: it rewrites the
   * summary, an open question, or a section's preamble.
   */
  private registerSteering(): void {
    this.pi.registerTool({
      name: "write_summary",
      label: "Write summary",
      description:
        "Rewrites the summary page in the user's questions window: one executive summary per ticket that will be filed, or is, as the answers stand now. Each has the problem, the solution and the end state in a sentence or two each, then either a high-level overview of the architecture change or, for one specific code change, the code before and after, and the ticket's link once it is filed. Never the full plan, and never a log of steps taken. The user steers the whole solution from it.",
      promptGuidelines: [
        "Use write_summary whenever answers reach you, after a section's work or spike, after filing a ticket, and after acting on the user's steering, so the page always shows the tickets as they stand.",
        "In write_summary give each ticket either architecture, a high-level overview where a mermaid diagram fits, or before and after code for one specific change; keep problem, solution and endState to a sentence or two each.",
      ],
      parameters: Type.Object({
        tickets: Type.Array(
          Type.Object({
            title: Type.String({ description: "The ticket's title" }),
            url: Type.Optional(Type.String({ description: "The filed ticket's link; leave out while it is a draft" })),
            problem: Type.String({ description: "What is wrong or missing today, a sentence or two, markdown" }),
            solution: Type.String({ description: "What the answers decided to build, a sentence or two, markdown" }),
            endState: Type.Optional(Type.String({ description: "What holds once it is built, a sentence or two" })),
            architecture: Type.Optional(
              Type.String({
                description: "A high-level overview of the architecture change, markdown; a mermaid block draws",
              }),
            ),
            before: Type.Optional(Type.String({ description: "The code as it is today, for one specific change" })),
            after: Type.Optional(Type.String({ description: "The same code once the ticket is built" })),
            language: Type.Optional(Type.String({ description: "The language of before and after, such as ts" })),
          }),
        ),
        after: Type.Optional(
          Type.String({ description: "The section whose finished work it follows, such as Export" }),
        ),
      }),
      execute: async (_id, params: { tickets: TicketSummary[]; after?: string }) => {
        this.board.writeSummary(params.tickets, params.after);
        this.save();
        return {
          content: [{ type: "text" as const, text: `The summary page shows ${params.tickets.length} ticket(s).` }],
          details: {},
        };
      },
    });
    this.pi.registerTool({
      name: "revise_question",
      label: "Revise question",
      description:
        "Rewrites an open question in the user's window, when the user's steering changes it: its title, description, example or options. Pass only what changes.",
      parameters: Type.Object({
        code: Type.String({ description: "The code of the question, such as Q2" }),
        question: Type.Optional(Type.String({ description: "Its new title: one short sentence, markdown" })),
        description: Type.Optional(Type.String({ description: "Its new lead under the title, markdown" })),
        example: Type.Optional(Type.String({ description: "Its new end-to-end example, markdown" })),
        options: Type.Optional(
          Type.Array(
            Type.Object({
              label: Type.String(),
              detail: Type.Optional(Type.String()),
              context: Type.Optional(Type.String()),
            }),
            { description: "The whole new list of options, which replaces the old one" },
          ),
        ),
      }),
      execute: async (_id, { code, ...revision }: Revision & { code: string }) => {
        assertExamplesRunAlone(revision);
        this.board.revise(code, revision);
        this.save();
        return {
          content: [{ type: "text" as const, text: `${code} is rewritten in the user's window.` }],
          details: {},
        };
      },
    });
    this.pi.registerTool({
      name: "revise_section",
      label: "Revise section",
      description: "Rewrites a section's preamble in the user's window, when the user's steering changes its context.",
      parameters: Type.Object({
        section: Type.String({ description: "The section, such as Export" }),
        preamble: Type.String({ description: "Its new preamble, markdown" }),
      }),
      execute: async (_id, params: { section: string; preamble: string }) => {
        this.board.revisePreamble(params.section, params.preamble);
        this.save();
        return {
          content: [{ type: "text" as const, text: `Section ${params.section}'s preamble is rewritten.` }],
          details: {},
        };
      },
    });
  }

  /**
   * Registers the tool the session drops a question it no longer needs with, such as one a newer question replaced.
   * Its result hands over the answers the dropped question was holding back.
   */
  private registerDrop(): void {
    this.pi.registerTool({
      name: "drop_question",
      label: "Drop question",
      description:
        "Drops an open question you no longer need, such as one a newer question replaced, with why. An answer reaches you only once its question and every follow-up under it are answered or dropped, so an open question you replaced holds back the user's answers in its tree; the result returns any answers it released.",
      promptGuidelines: [
        "Use drop_question on an earlier question as soon as a newer one replaces it, so the user's answers in its tree reach you.",
      ],
      parameters: Type.Object({ code: Type.String(), why: Type.String() }),
      execute: async (_id, params: { code: string; why: string }) => {
        this.board.drop(params.code, params.why);
        const ready = this.board.readyToSend(params.code);
        this.board.markSent(ready.map((question) => question.code));
        this.save();
        const released = ready.length
          ? this.releaseLines(ready, this.board.get(params.code).section ?? DEFAULT_SECTION)
          : [
              `${params.code} is dropped; ${this.board.heldUntil(params.code).join(", ") || "nothing else"} still open in its tree.`,
            ];
        return { content: [{ type: "text" as const, text: released.join("\n") }], details: {} };
      },
    });
  }

  /**
   * Registers the tools the session answers a question with on the user's word, and closes the questions window with.
   * An answer the session gives is not sent back to it as a message: the tool's result hands over the answers it
   * released, or says what still holds them.
   */
  private registerAnswerAndClose(): void {
    this.pi.registerTool({
      name: "answer_question",
      label: "Answer question",
      description:
        "Answers a question for the user, or replaces their answer, with the options they chose or their own words, when they tell you their answer in the conversation. The window shows it as answered by you on their word.",
      promptGuidelines: [
        "Use answer_question only when the user tells you their answer in the conversation, such as 'Q1a: skip it' or 'answer Q2 with B'; never on a guess, and never for an answer that reached you as a message, which the window already has.",
      ],
      parameters: Type.Object({
        code: Type.String({ description: "The question's code, such as Q1a" }),
        options: Type.Optional(Type.Array(Type.String(), { description: 'The letters the user chose, such as ["B"]' })),
        own: Type.Optional(Type.String({ description: "The user's answer in their own words, when no option fits" })),
        notes: Type.Optional(Type.String({ description: "Only what the user added to their choice, in their words" })),
      }),
      execute: async (_id, params: AgentAnswer & { code: string }) => {
        this.board.requireAnswerable(params.code);
        const picks = (params.options ?? []).map((letter) => letter.trim().toUpperCase().charCodeAt(0) - 65);
        const answer = params.own?.trim() || this.board.choiceAnswer(params.code, picks);
        const question = this.board.get(params.code);
        // The answer the question already has needs no second record, and wakes nothing.
        if (question.status === "final" && question.answer === this.board.resolveAnswer(params.code, answer))
          return {
            content: [{ type: "text" as const, text: `${params.code} already has that answer: ${question.answer}.` }],
            details: {},
          };
        if (question.status === "final") {
          const dependents = this.board.dependentsOf(params.code);
          this.board.replace(params.code, answer, params.notes, "session");
          this.reopenDependents(params.code, dependents, "changed");
        } else this.board.finalize(params.code, answer, params.notes, "session");
        const ready = this.board.readyToSend(params.code);
        this.board.markSent(ready.map((released) => released.code));
        this.save();
        const lines = ready.length
          ? this.releaseLines(ready, question.section ?? DEFAULT_SECTION)
          : [
              `${params.code} is answered: ${question.answer}. Its tree still waits for ${this.board.heldUntil(params.code).join(", ")}.`,
            ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: {} };
      },
    });
    this.pi.registerTool({
      name: "close_questions",
      label: "Close questions window",
      description:
        "Closes the user's questions window. The questions stay; the status line or an @Q1 line opens it again.",
      parameters: Type.Object({}),
      execute: async () => {
        this.view?.window.close();
        this.refresh();
        return { content: [{ type: "text" as const, text: "The questions window is closed." }], details: {} };
      },
    });
  }

  /** Adds a question, and waits for its final answer only when it blocks. */
  private async ask(params: AskInput, signal: AbortSignal | undefined, ctx: ExtensionContext) {
    this.ctx = ctx;
    assertExamplesRunAlone(params);
    // The user answers in their own words in the Ask box, so a model-made Other option would only repeat it.
    const options = params.options?.filter((option) => !/^other\b/i.test(option.label.trim()));
    const question = this.board.ask({ ...params, options });
    this.save();
    if (!question.blocking) {
      return {
        content: [
          {
            type: "text" as const,
            text: `${question.code} asked. Keep working; its answer arrives as a message once it and its follow-ups are answered.`,
          },
        ],
        details: { code: question.code },
      };
    }
    const answer = await this.waitForAnswer(question.code, signal);
    return {
      content: [{ type: "text" as const, text: `Final answer to ${question.code}: ${answer}` }],
      details: { code: question.code, answer },
    };
  }

  /** Resolves with the final answer, or rejects when the run is aborted. */
  private waitForAnswer(code: string, signal: AbortSignal | undefined): Promise<string> {
    return new Promise((resolve, reject) => {
      this.waiters.set(code, resolve);
      signal?.addEventListener("abort", () => {
        this.waiters.delete(code);
        reject(new Error(`${code} was still open when the run was aborted`));
      });
    });
  }

  /** Sends the user's message to the question's agent, starting it with the question's brief the first time. */
  private send(code: string, text: string): void {
    const ctx = this.requireContext();
    this.board.addMessage(code, { from: "user", text });
    this.save();
    const existing = this.agents.get(code);
    const agent = existing ?? this.startAgent(code, ctx);
    this.thinking.add(code);
    this.refresh();
    agent.send(existing ? text : this.brief(this.board.get(code), text, ctx));
  }

  /** Picks the model the question and section agents run on, from the models this session can reach. */
  private agentModelOf(ctx: ExtensionContext): string | undefined {
    const available = ctx.modelRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`);
    return agentModel(available, ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
  }

  /** Starts the agent for one question, on a Sonnet as `agentModel` picks it. */
  private startAgent(code: string, ctx: ExtensionContext): QuestionAgent {
    const agent = new QuestionAgent({
      cwd: ctx.cwd,
      model: this.agentModelOf(ctx),
      record: this.recordFile(),
      onReply: (text) => this.receive(code, text),
      onError: (message) => this.fail(code, message),
      onRevise: (revision) => this.revise(code, revision),
      onAnswer: (answer) => this.answerFor(code, answer),
      onOfferChoices: (offer) => {
        this.board.addMessage(code, offerMessage(offer));
        this.save();
      },
    });
    this.agents.set(code, agent);
    return agent;
  }

  /** Puts the agent's reply in the thread. */
  private receive(code: string, text: string): void {
    this.thinking.delete(code);
    this.board.addMessage(code, { from: "agent", text });
    this.save();
  }

  /** Rewrites the question as its agent revised it; a revision the board refuses shows in its thread instead. */
  private revise(code: string, revision: Revision): void {
    try {
      this.board.revise(code, revision);
    } catch (error) {
      this.board.addMessage(code, {
        from: "agent",
        text: `could not revise the question: ${(error as Error).message}`,
      });
    }
    this.save();
  }

  /**
   * Answers the question as its agent did on the user's word. The letters are read now, after any revision in the same
   * turn; an answer the board refuses shows in the thread, since the agent already told the user it was sent.
   */
  private answerFor(code: string, given: AgentAnswer): void {
    try {
      this.board.requireAnswerable(code);
      const picks = (given.options ?? []).map((letter) => letter.trim().toUpperCase().charCodeAt(0) - 65);
      const answer = given.own?.trim() || this.board.choiceAnswer(code, picks);
      this.answer(code, answer, given.notes, "agent");
    } catch (error) {
      this.board.addMessage(code, {
        from: "agent",
        text: `could not answer the question: ${(error as Error).message}`,
      });
      this.save();
    }
  }

  /** Shows an agent failure in the thread, where the user waits for its reply. */
  private fail(code: string, message: string): void {
    this.thinking.delete(code);
    this.agents.delete(code);
    this.board.addMessage(code, { from: "agent", text: message });
    this.save();
  }

  /** Sends the user's message to a section's agent, starting it with the section's brief the first time. */
  private sendToSection(name: string, text: string): void {
    const ctx = this.requireContext();
    const key = SECTION_KEY + name;
    this.board.addSectionMessage(name, { from: "user", text });
    this.save();
    const existing = this.agents.get(key);
    const agent = existing ?? this.startSectionAgent(name, ctx);
    this.thinking.add(key);
    this.refresh();
    agent.send(existing ? text : this.sectionBrief(name, text, ctx));
  }

  /**
   * Hands a section's checks and spikes to its agent, starting it with the section's brief the first time. Its next reply
   * goes back to the session as a report, so the session keeps the decisions while the agent runs the tool calls.
   */
  private handToSection(name: string, brief: string): void {
    const ctx = this.requireContext();
    const key = SECTION_KEY + name;
    this.board.addSectionMessage(name, { from: "session", text: brief });
    this.save();
    const existing = this.agents.get(key);
    const agent = existing ?? this.startSectionAgent(name, ctx);
    this.reporting.add(name);
    this.thinking.add(key);
    this.refresh();
    agent.send(existing ? workRequest(brief) : this.sectionBrief(name, brief, ctx, "session"));
  }

  /** Starts the agent of one section, which rewrites its preamble and its questions, and does the work it is handed. */
  private startSectionAgent(name: string, ctx: ExtensionContext): QuestionAgent {
    const key = SECTION_KEY + name;
    const say = (text: string) => this.board.addSectionMessage(name, { from: "agent", text });
    const agent = new QuestionAgent({
      cwd: ctx.cwd,
      model: this.agentModelOf(ctx),
      record: this.recordFile(),
      scope: "section",
      onReply: (text) => {
        this.thinking.delete(key);
        say(text);
        this.save();
        // A reply to work the session handed over is its report; a reply to the user stays in the section's discussion.
        if (!this.reporting.delete(name)) return;
        this.wake("section-report", [
          `Section ${name}'s agent reports on the work you handed it:`,
          text,
          `Act on it without rerunning what it proved: reopen_question where it found a conflict, and ask a follow-up where it shows one is needed. Then rewrite the summary with write_summary, after ${name}, with each ticket as it now stands.`,
        ]);
      },
      onError: (message) => {
        this.thinking.delete(key);
        this.agents.delete(key);
        say(message);
        this.save();
        // The session waits for the report, so it hears the failure and can hand the work again.
        if (this.reporting.delete(name))
          this.wake("section-report", [
            `Section ${name}'s agent failed: ${message}. Hand the work again with section_work.`,
          ]);
      },
      onRevise: (revision) => this.reviseInSection(name, revision),
      onReviseSection: (preamble) => {
        this.board.revisePreamble(name, preamble);
        this.save();
      },
      onAnswer: () => {},
      onOfferChoices: (offer) => {
        this.board.addSectionMessage(name, offerMessage(offer));
        this.save();
      },
    });
    this.agents.set(key, agent);
    return agent;
  }

  /** Rewrites one of a section's questions as the section's agent asked; a refused revision shows in its discussion. */
  private reviseInSection(name: string, { code, ...revision }: Revision & { code?: string }): void {
    try {
      // The tool requires a code, so a missing one is the agent skipping it.
      if (!code) throw new Error("revise_question needs the code of the question to rewrite");
      this.board.requireInSection(name, code);
      this.board.revise(code, revision);
    } catch (error) {
      this.board.addSectionMessage(name, {
        from: "agent",
        text: `could not revise the question: ${(error as Error).message}`,
      });
    }
    this.save();
  }

  /** Writes the brief a section's agent starts from: the preamble, the section's questions and the session's work. */
  private sectionBrief(name: string, text: string, ctx: ExtensionContext, from: "user" | "session" = "user"): string {
    const section = this.board.sectionOf(name);
    const questions = this.board.questionsIn(name).map(({ question }) => {
      const options = question.options.map((option, index) => `${String.fromCharCode(65 + index)}. ${option.label}`);
      const state = question.status === "final" ? `answered: ${question.answer}` : "open";
      return `${question.code}${question.parent ? ` (follows ${question.parent})` : ""}: ${question.question} [${state}]${options.length ? " - options " + options.join(", ") : ""}`;
    });
    return [
      `You are the agent for section ${name}, a group of questions a pi session asked the user while it keeps working. Help the user understand the section: answer what they ask, explain its context, and run read-only checks or spikes that settle a fact. Edit no repo files. When the user asks to expand or correct the section's context, rewrite its preamble with revise_section. When they ask to change one of its questions, rewrite it with revise_question and its code; only open questions in this section can change. When you put a question to them whose reply would be a pick, such as yes or no or one of a few, offer it with offer_choices rather than asking them to type; answer their own questions in words. read_questions gives every question of the session as it stands now, with its answer and discussion: when the user points at another question or its answer, read it and work from what it says.`,
      ...(section.preamble ? [`The section's preamble: ${section.preamble}`] : []),
      `Its questions:\n${questions.join("\n")}`,
      `What the asking session was doing:\n${this.sessionContext(ctx)}`,
      ...(section.thread.length > 1
        ? [
            `The discussion so far:\n${section.thread
              .slice(0, -1)
              .map((message) => `${message.from}: ${message.text}`)
              .join("\n")}`,
          ]
        : []),
      from === "user" ? `The user says: ${text}` : workRequest(text),
    ].join("\n\n");
  }

  /**
   * Records the final answer and hands it to the session. The user's answer ends the question's agent; an answer the
   * agent gave keeps it running, so it finishes telling the user what it did.
   */
  private finalize(code: string, answer: string, notes?: string, by: AnswerBy = "user"): void {
    this.board.finalize(code, answer, notes, by);
    if (by === "user") this.stopAgent(code);
    this.save();
    this.deliver(this.board.get(code));
  }

  /** Returns the answer to a waiting `ask`, or wakes the session with it. */
  private deliver(question: Question): void {
    const waiter = this.waiters.get(question.code);
    this.waiters.delete(question.code);
    // A blocking ask waits for this answer alone, so it never holds.
    if (waiter) {
      this.board.markSent([question.code]);
      this.save();
      return waiter(question.answer ?? "");
    }
    const ready = this.board.readyToSend(question.code);
    // An answer whose follow-ups are open stays held; the session hears its whole tree at once.
    if (ready.length === 0) return;
    this.board.markSent(ready.map((answered) => answered.code));
    this.save();
    this.wake("question-final", this.releaseLines(ready, question.section ?? DEFAULT_SECTION));
  }

  /**
   * Writes the message that hands a finished tree to the session: each answer with its notes and its agent's last
   * words, and, when the tree was the last open part of its section, that the section's work can start.
   */
  private releaseLines(ready: Question[], section: string): string[] {
    const isSectionDone = this.board.openInSection(section).length === 0;
    return [
      ...(ready.length > 1 ? [`${ready[0].code} and its follow-ups are answered:`] : []),
      ...ready.flatMap((question) => {
        const discussion = question.thread
          .filter((message) => message.from === "agent" && !NOTE.test(message.text))
          .at(-1)?.text;
        return [
          `Final answer to ${question.code} (${question.question}): ${question.answer}`,
          ...(question.notes ? [`The user's notes on it: ${question.notes}`] : []),
          ...(discussion ? [`The question's agent last said: ${discussion.slice(0, CONTEXT_CHARS)}`] : []),
        ];
      }),
      `Check each against what you know, without running anything. If one conflicts with a fact, a principle or the code, call reopen_question with its code and why.`,
      // Each wake re-reads the session's whole history, so a section's work runs once, on its agent, at its last answer.
      isSectionDone
        ? `Every question in section ${section} is answered. Hand that section's work to its agent with section_work: what to check against the code, and which fact a spike settles. Its report reaches you as a message; act on it then, while the user answers the other sections.`
        : `Otherwise reply in one line that you took them. Start no work, spike or summary yet: they run once, when section ${section}'s last answer arrives.`,
    ];
  }

  /**
   * Takes a line that starts with a question's code away from the session: `@Q1` opens it in the window, `@Q1 B …`
   * answers it with option B and the notes after it, `@Q1 = …` answers it in the user's own words, and `@Q1 …` goes to its agent.
   */
  private route(text: string, ctx: ExtensionContext): { action: "continue" | "handled" } {
    const line = readAddressed(text);
    // Only a line that starts with a code is the user's; everything else is for the session.
    if (!line) return { action: "continue" };
    this.ctx = ctx;
    try {
      this.address(line.code, line.rest);
    } catch (error) {
      ctx.ui.notify((error as Error).message, "error");
      // A refused line, such as an answer to a question that waits for others, goes back so the user's words are not lost.
      ctx.ui.setEditorText(text);
    }
    return { action: "handled" };
  }

  /** Expands, answers or discusses one question, as the user's line says. */
  private address(code: string, rest: string): void {
    // A blocked question neither opens, answers nor talks until the questions it waits for are answered.
    this.board.requireAnswerable(code);
    this.active = code;
    this.activeSection = undefined;
    this.isSummaryOpen = false;
    if (!rest) return this.openWindow();
    if (OWN_ANSWER.test(rest)) return this.answer(code, this.ownAnswer(rest));
    // An option's letter first, such as `@Q1 B keep the old CSV too`, answers with that option and the notes after it.
    const picked = readOptionAnswer(this.board, code, rest);
    if (picked) return this.answer(code, String.fromCharCode(65 + picked.option), picked.notes);
    this.send(code, rest);
  }

  /**
   * Reads the words after `=` as the user's own answer.
   *
   * Raises:
   *   Error: when nothing follows the `=`, since an empty answer tells the session nothing.
   */
  private ownAnswer(rest: string): string {
    const answer = rest.replace(OWN_ANSWER, "").trim();
    // An empty answer would close the question with nothing to act on.
    if (!answer) throw new Error("Type your answer after the =, such as @Q1 = JSON lines");
    return answer;
  }

  /** Writes the brief a question's agent starts from: the question, and what the asking session was doing. */
  private brief(question: Question, text: string, ctx: ExtensionContext): string {
    const parent = question.parent ? this.board.get(question.parent) : undefined;
    return [
      `You are the agent for question ${question.code}, asked by a pi session that keeps working while the user decides. Help the user decide: answer what they ask about this question, show examples, and run read-only checks or spikes that settle a fact. Edit no repo files. When the user's clarifying questions show that the question, its example or its options are unclear, incomplete or wrong, rewrite them with revise_question, deleting wrong options; the user is reading the question and sees the revision at once. When the user's message states their choice, answer the question for them with answer_question; when their choice matches no option, offer to add it as a new option and answer once they agree. When you put a question to them whose reply would be a pick, such as yes or no or one of a few, offer it with offer_choices rather than asking them to type; answer their own questions in words. read_questions gives every question of the session as it stands now, with its answer and discussion: when the user points at another question or its answer, or this question depends on others, read them and work from what they say.${question.status === "final" ? ` It is answered: ${question.answer}${question.notes ? " - " + question.notes : ""}; answer_question replaces that answer.` : ""}`,
      `Question ${question.code}: ${question.question}`,
      ...(question.description ? [`About it: ${question.description}`] : []),
      ...(question.example ? [`Example: ${question.example}`] : []),
      ...question.options.map(
        (option, index) =>
          `Option ${String.fromCharCode(65 + index)}: ${option.label}${option.detail ? " - " + option.detail : ""}`,
      ),
      ...(parent
        ? [`It follows ${parent.code}: ${parent.question}${parent.answer ? " (answered: " + parent.answer + ")" : ""}`]
        : []),
      `What the asking session was doing:\n${this.sessionContext(ctx)}`,
      ...(question.thread.length > 1
        ? [
            `The discussion so far:\n${question.thread
              .slice(0, -1)
              .map((message) => `${message.from}: ${message.text}`)
              .join("\n")}`,
          ]
        : []),
      `The user says: ${text}`,
    ].join("\n\n");
  }

  /** Reads the session's first user message and its latest replies, the context a question agent needs. */
  private sessionContext(ctx: ExtensionContext): string {
    const messages = ctx.sessionManager
      .getBranch()
      .filter((entry: any) => entry.type === "message")
      .map((entry: any) => ({ role: entry.message.role as string, text: messageText(entry.message.content) }))
      .filter((message) => message.text);
    const first = messages.find((message) => message.role === "user");
    const replies = messages.filter((message) => message.role === "assistant").slice(-RECENT_REPLIES);
    return [first, ...replies]
      .filter(Boolean)
      .map((message) => `${message!.role}: ${message!.text.slice(0, CONTEXT_CHARS)}`)
      .join("\n\n");
  }

  /** Ends every question's agent, so none outlives the session that started it. */
  private stopAgents(): void {
    for (const agent of this.agents.values()) agent.stop();
    this.agents.clear();
    this.thinking.clear();
  }

  /** Restores the board from the session's branch, and shows the open count. */
  private restore(ctx: ExtensionContext): void {
    this.ctx = ctx;
    this.store = new QuestionStore(join(getAgentDir(), "questions"), ctx.cwd);
    const stored = ctx.sessionManager
      .getBranch()
      .filter((entry: any) => entry.type === "custom" && entry.customType === ENTRY_TYPE)
      .at(-1) as
      | {
          data?: {
            questions?: Question[];
            sections?: Section[];
            summary?: Summary;
            hideAnswered?: boolean;
          };
        }
      | undefined;
    this.board = new QuestionBoard(
      stored?.data?.questions ?? [],
      stored?.data?.sections ?? [],
      stored?.data?.summary ?? { thread: [] },
    );
    this.hideAnswered = stored?.data?.hideAnswered ?? false;
    this.active = undefined;
    this.activeSection = undefined;
    this.isSummaryOpen = false;
    this.panelTui = undefined;
    this.refresh();
  }

  /** Stores the board in the session, redraws the status line and the window, and summarizes finished rounds. */
  private save(): void {
    this.pi.appendEntry(ENTRY_TYPE, {
      questions: this.board.snapshot(),
      sections: this.board.sectionSnapshot(),
      summary: this.board.summarySnapshot(),
      ...this.viewState(),
    });
    this.store?.save(this.record());
    this.refresh();
    this.summarizeRounds();
  }

  /**
   * Starts a summary for every round that a later one closed and that has none yet: the window folds those rounds to
   * their time and summary, and keeps only the latest open.
   */
  private summarizeRounds(): void {
    const ctx = this.ctx;
    // Summaries run in the session's folder on its models; before the session starts there is neither.
    if (!ctx) return;
    for (const { question } of this.board.tree()) {
      const rounds = this.board.roundsOf(question.code).slice(0, -1);
      for (const round of rounds.filter((round) => !isCurrentSummary(round.messages[0])))
        this.summarize(question.code, round.number, round.messages, ctx);
    }
    for (const round of this.board
      .summaryRounds()
      .slice(0, -1)
      .filter((round) => !isCurrentSummary(round.messages[0])))
      this.summarize(SUMMARY_KEY, round.number, round.messages, ctx);
    for (const section of this.board.sectionSnapshot()) {
      const rounds = this.board.sectionRounds(section.name).slice(0, -1);
      for (const round of rounds.filter((round) => !isCurrentSummary(round.messages[0])))
        this.summarize(SECTION_KEY + section.name, round.number, round.messages, ctx);
    }
  }

  /** Names what a round is about, so its summary can name the question rather than guess at it. */
  private subjectOf(code: string): string {
    if (code === SUMMARY_KEY)
      return "the executive summary page, where the user steers the whole solution and the session rewrites the summary";
    if (code.startsWith(SECTION_KEY)) return `section ${code.slice(SECTION_KEY.length)} of the user's questions`;
    const question = this.board.get(code);
    const options = question.options.map((option, index) => `${String.fromCharCode(65 + index)}. ${option.label}`);
    return `question ${code}, "${question.question}"${options.length ? ` (options ${options.join(", ")})` : ""}`;
  }

  /** Writes one round's summary in the background, and stores it once it arrives. */
  private summarize(code: string, round: number, messages: ThreadMessage[], ctx: ExtensionContext): void {
    const key = `${code}:${round}`;
    // A summary already on its way would only be written twice.
    if (this.summarizing.has(key)) return;
    this.summarizing.add(key);
    const available = ctx.modelRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`);
    const session = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
    this.summaryQueue = this.summaryQueue
      .then(() =>
        summarizeRound(messages, this.subjectOf(code), { cwd: ctx.cwd, model: summaryModel(available, session) }),
      )
      .then((summary) => {
        this.summarizing.delete(key);
        if (code === SUMMARY_KEY) this.board.summarizeSteer(round, summary);
        else if (code.startsWith(SECTION_KEY))
          this.board.summarizeSection(code.slice(SECTION_KEY.length), round, summary);
        else this.board.summarize(code, round, summary);
        this.save();
      })
      // A failed summary leaves the round's title on its folded line, which still says what it was; its key stays
      // taken, so every later save does not start pi again for it.
      .catch(() => {});
  }

  /** Describes this session's questions as the file the store keeps. */
  /** Returns the file this session's record is saved in, or nothing before the session has a store. */
  private recordFile(): string | undefined {
    return this.store?.pathOf(this.requireContext().sessionManager.getSessionId());
  }

  private record(): QuestionRecord {
    const sessionManager = this.requireContext().sessionManager;
    return {
      sessionId: sessionManager.getSessionId(),
      sessionFile: sessionManager.getSessionFile(),
      sessionName: sessionManager.getSessionName(),
      cwd: sessionManager.getCwd(),
      updatedAt: new Date().toISOString(),
      questions: this.board.snapshot(),
      sections: this.board.sectionSnapshot(),
      summary: this.board.summarySnapshot(),
      ...this.viewState(),
    };
  }

  /** The view state a session keeps: whether answered questions are hidden. */
  private viewState(): { hideAnswered: boolean } {
    return { hideAnswered: this.hideAnswered };
  }

  /**
   * Takes up a stored question set: `resume` continues its questions in this session, `context` adds them to this
   * session's context. With no ID, the user picks the set and what to do from lists.
   */
  private async takeUp(args: string, ctx: ExtensionCommandContext): Promise<void> {
    this.ctx = ctx;
    const [action, id] = args.trim().split(/\s+/).filter(Boolean);
    try {
      const record = id ? this.requireStore().load(id) : await this.pickRecord(ctx);
      // The user closed the list.
      if (!record) return;
      const chosen = action ?? (await ctx.ui.select(`Questions of ${record.sessionId}`, ["resume", "context"]));
      if (chosen === "resume") return this.resume(record, ctx);
      if (chosen === "context") return this.addContext(record, ctx);
      // A word that is neither action would silently do nothing.
      if (chosen) ctx.ui.notify(`usage: /questions [resume|context] [session id]`, "error");
    } catch (error) {
      ctx.ui.notify((error as Error).message, "error");
    }
  }

  /** Lets the user pick one of the project's other question sets. */
  private async pickRecord(ctx: ExtensionCommandContext): Promise<QuestionRecord | undefined> {
    const own = ctx.sessionManager.getSessionId();
    const records = this.requireStore()
      .list()
      .filter((record) => record.sessionId !== own);
    // With nothing stored there is nothing to pick.
    if (records.length === 0)
      return void ctx.ui.notify("No other session in this project has asked questions.", "info");
    const labels = records.map((record) => {
      const open = record.questions.filter((question) => question.status === "open").length;
      return `${record.sessionId.slice(0, 8)} · ${record.sessionName ?? "unnamed"} · ${record.questions.length} questions, ${open} open · ${record.updatedAt}`;
    });
    const picked = await ctx.ui.select("Question sets in this project", labels);
    return picked === undefined ? undefined : records[labels.indexOf(picked)];
  }

  /** Continues a stored set's questions here; their final answers then come to this session. */
  private resume(record: QuestionRecord, ctx: ExtensionCommandContext): void {
    // Two sets would collide on their codes, so a session with its own questions takes another set as context only.
    if (this.board.tree().length > 0)
      throw new Error("This session has questions of its own; use /questions context to read another set");
    this.board = new QuestionBoard(record.questions, record.sections ?? [], record.summary ?? { thread: [] });
    this.hideAnswered = record.hideAnswered ?? false;
    this.save();
    ctx.ui.notify(`Resumed ${record.questions.length} questions from ${record.sessionId}`, "info");
  }

  /** Adds a stored set's questions and answers to this session's context, without starting a turn. */
  private addContext(record: QuestionRecord, ctx: ExtensionCommandContext): void {
    this.pi.sendMessage(
      { customType: "questions-context", content: describeRecord(record), display: true },
      { triggerTurn: false },
    );
    ctx.ui.notify(`Added ${record.questions.length} questions from ${record.sessionId} as context`, "info");
  }

  /** Returns the store, which the session start sets up. */
  private requireStore(): QuestionStore {
    // A command runs only after session_start, which creates the store, so a missing one is a wiring bug.
    if (!this.store) throw new Error("questions: no store yet");
    return this.store;
  }

  /**
   * Draws the status line above the editor, or removes it while the board is empty, and brings an open window up to
   * date. The widget is registered once and then only redrawn, as the todo list does: registering it again remounts
   * pi's widget row.
   */
  private refresh(): void {
    if (this.view?.window.isOpen) this.view.window.update(this.page(this.view.pageState));
    const isEmpty = this.board.tree().length === 0;
    if (isEmpty) return this.removeStatus();
    // The status line names the window's state, which the window module knows; it loads once, then redraws.
    if (!this.view) return void this.loadView();
    if (this.panelTui) return this.panelTui.requestRender();
    this.ctx?.ui.setWidget(WIDGET_KEY, (tui, theme) => {
      this.panelTui = tui;
      return {
        render: () => [statusLine(this.board, this.windowState(), this.ctx?.ui.theme ?? theme)],
        invalidate: () => {},
        handleMouse: (event: TuiMouseEvent) => this.click(event),
      };
    });
  }

  /** Takes the status line away while there is nothing to show. */
  private removeStatus(): void {
    if (!this.panelTui) return;
    this.ctx?.ui.setWidget(WIDGET_KEY, undefined);
    this.panelTui = undefined;
  }

  /**
   * Imports the window and its page renderer once, then redraws. A failed import is reported and can be tried again,
   * since the questions themselves still work without the window.
   */
  private loadView(): Promise<void> {
    this.viewLoading ??= Promise.all([import("./window.ts"), import("./page.ts")])
      .then(([windowModule, pageModule]) => {
        this.view = {
          QuestionWindow: windowModule.QuestionWindow,
          pageState: pageModule.pageState,
          window: new windowModule.QuestionWindow({
            onMessage: (message) => this.act(message),
            onClosed: () => this.refresh(),
          }),
        };
        this.refresh();
      })
      .catch((error: Error) => {
        this.viewLoading = undefined;
        this.ctx?.ui.notify(`The questions window failed to load: ${error.message}`, "error");
      });
    return this.viewLoading;
  }

  /** Describes the board and the view as the window draws them. */
  private page(draw: typeof pageState) {
    const ctx = this.ctx;
    return draw(this.board, {
      active: this.active,
      activeSection: this.activeSection,
      isSummaryOpen: this.isSummaryOpen,
      sessionContext: this.activeSection && ctx ? this.sessionContext(ctx) : undefined,
      latestReply: this.isSummaryOpen && ctx ? latestReply(ctx.sessionManager.getBranch()) : undefined,
      thinking: this.thinking,
      hideAnswered: this.hideAnswered,
      error: this.error,
    });
  }

  /** Says whether the window is open, closed, or cannot open without the native binary. */
  private windowState(): WindowState {
    // Before the window module loads, no window can be open.
    if (!this.view) return "closed";
    if (!this.view.QuestionWindow.isAvailable()) return { missing: this.view.QuestionWindow.buildHint() };
    return this.view.window.isOpen ? "open" : "closed";
  }

  /** Opens the window, or brings it up to date; without the native binary, says how to build it. */
  private openWindow(): void {
    void this.loadView().then(() => this.showWindow());
  }

  /** Shows the loaded window with the board; without the native binary, says how to build it. */
  private showWindow(): void {
    // A failed import was already reported, and the next openWindow tries it again.
    if (!this.view) return;
    // A missing binary has a fix the user can run, so the status line and a notice name it.
    if (!this.view.QuestionWindow.isAvailable())
      return void this.ctx?.ui.notify(`No questions window: ${this.view.QuestionWindow.buildHint()}`, "warning");
    this.view.window.show(this.page(this.view.pageState));
    this.refresh();
  }

  /** Opens the window on a left click on the status line; every other mouse event stays with pi. */
  private click(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    // A drag, a wheel or a modified click keeps its meaning in pi's transcript.
    if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) return undefined;
    this.openWindow();
    return { handled: true };
  }

  /** Carries out what the user did in the window, and shows a refusal there and in pi. */
  private act(message: PageMessage): void {
    this.error = undefined;
    try {
      this.perform(message);
    } catch (error) {
      this.error = (error as Error).message;
      this.ctx?.ui.notify(this.error, "error");
    }
    this.refresh();
  }

  /** Opens a question, hides answered questions, undoes, answers or discusses, as the window's message says. */
  private perform(message: PageMessage): void {
    if (message.action === "open") return this.address(message.code, "");
    if (message.action === "hideAnswered") return this.setHideAnswered(message.hide);
    if (message.action === "undo") return this.undo(message.code);
    if (message.action === "chat") return this.address(message.code, message.text);
    if (message.action === "openSection") return this.openSection(message.name);
    if (message.action === "chatSection") return this.sendToSection(message.name, message.text);
    if (message.action === "openSummary") return this.openSummary();
    if (message.action === "choose") return this.choose(message);
    if (message.action === "steer") return this.steer(message.text);
    this.board.requireAnswerable(message.code);
    if (message.own !== undefined) return this.answer(message.code, this.ownAnswer("= " + message.own), message.notes);
    this.answer(message.code, this.board.choiceAnswer(message.code, message.options ?? []), message.notes);
  }

  /**
   * Takes the user's click on an agent's choices as their reply: the offer locks with the pick, and the pick goes to
   * the agent that offered it, as if typed in the Ask box.
   */
  private choose(message: Extract<PageMessage, { action: "choose" }>): void {
    const text = message.picks.join(", ");
    if (message.section !== undefined) {
      this.board.pickChoice(this.board.sectionOf(message.section).thread, message.index, message.picks);
      return this.sendToSection(message.section, text);
    }
    const code = message.code ?? "";
    this.board.requireAnswerable(code);
    this.board.pickChoice(this.board.get(code).thread, message.index, message.picks);
    // Straight to the agent: a pick such as "B" must not read as an answer by option letter.
    this.send(code, text);
  }

  /** Opens a section's page in the window. */
  private openSection(name: string): void {
    this.board.sectionOf(name);
    this.activeSection = name;
    this.active = undefined;
    this.isSummaryOpen = false;
    this.refresh();
  }

  /** Opens the executive summary's page in the window. */
  private openSummary(): void {
    this.isSummaryOpen = true;
    this.active = undefined;
    this.activeSection = undefined;
    this.refresh();
  }

  /** Hands the user's steering from the summary page to the session, which owns the work it changes. */
  private steer(text: string): void {
    this.board.addSteer(text);
    this.save();
    this.wake("questions-steer", [
      `The user steers the whole solution from the summary page: ${text}`,
      "Act on it across the questions and your work: reopen answers it overturns with reopen_question, rewrite open questions with revise_question and section preambles with revise_section, ask new questions where needed, and correct the work built on what changed. Then rewrite the summary with write_summary: each ticket as it now stands.",
    ]);
  }

  /** Answers an open question, or replaces the answer of an answered one. */
  private answer(code: string, answer: string, notes?: string, by: AnswerBy = "user"): void {
    if (this.board.get(code).status === "final") return this.change(code, answer, notes, by);
    this.finalize(code, answer, notes, by);
  }

  /** Ends a question's agent, whose discussion is over once the user answers. */
  private stopAgent(code: string): void {
    this.agents.get(code)?.stop();
    this.agents.delete(code);
    this.thinking.delete(code);
  }

  /**
   * Replaces the user's answer with a new one, as undoing and answering again would, but tells the session once: what
   * the answer was, what it is now, and which answers that waited for it are open again.
   */
  private change(code: string, answer: string, notes?: string, by: AnswerBy = "user"): void {
    const question = this.board.get(code);
    const before = question.answer + (question.notes ? ` - ${question.notes}` : "");
    const dependents = this.board.dependentsOf(code);
    this.board.replace(code, answer, notes, by);
    this.reopenDependents(code, dependents, "changed");
    this.save();
    // A held answer never reached the session, so the new one simply waits in its place.
    if (question.delivery === "held") return;
    this.tellChanged(this.board.get(code), before, dependents);
  }

  /** Wakes the session with a replaced answer, to correct the work built on the old one. */
  private tellChanged(question: Question, before: string, dependents: string[]): void {
    const after = question.answer + (question.notes ? ` - ${question.notes}` : "");
    this.wake("question-changed", [
      `The user changed their answer to ${question.code} (${question.question}) from: ${before}, to: ${after}`,
      ...(dependents.length ? [`${dependents.join(", ")} waited for it and are open again.`] : []),
      `The new answer is the user's decision and stands: do not reopen ${question.code} because it changed, only if it conflicts with a fact, a principle or the code. Reopen with reopen_question each other answer that relied on the old one and no longer holds, and correct the work built on the old answer.`,
    ]);
  }

  /**
   * Takes back the user's answer: the question and the answered questions that wait for it open again, and the
   * session hears what was undone, to find and correct the answers, questions and work that depended on it.
   */
  private undo(code: string): void {
    const question = this.board.get(code);
    const undone = question.answer + (question.notes ? ` - ${question.notes}` : "");
    const dependents = this.board.dependentsOf(code);
    const wasHeld = question.delivery === "held";
    this.board.withdraw(code);
    this.reopenDependents(code, dependents);
    this.save();
    // A held answer never reached the session, so there is nothing for it to correct.
    if (wasHeld) return;
    this.tellUndone(question, undone, dependents);
  }

  /** Reopens the answered questions that waited for a question that is open again. */
  private reopenDependents(code: string, dependents: string[], what = "reopened"): void {
    // An answer given while this one stood may no longer hold, so the questions that waited for it open again too.
    for (const dependent of dependents) this.board.reopen(dependent, `waits for ${code}, which was ${what}`);
  }

  /** Wakes the session with an undone answer, to correct what was built on it. */
  private tellUndone(question: Question, undone: string, dependents: string[]): void {
    this.wake("question-undone", [
      `The user undid their answer to ${question.code} (${question.question}); it was: ${undone}. ${question.code} is open again.`,
      ...(dependents.length ? [`${dependents.join(", ")} waited for it and are open again too.`] : []),
      "Find every other answer, question and piece of work that relied on it. Reopen with reopen_question each answer that no longer holds, saying why; ask a new question where one is now needed; and correct any work built on the undone answer.",
    ]);
  }

  /** Wakes the asking session with a message about its questions, which it acts on in its next turn. */
  private wake(customType: string, lines: string[]): void {
    this.pi.sendMessage(
      { customType, display: true, content: lines.join("\n") },
      { deliverAs: "steer", triggerTurn: true },
    );
  }

  /** Hides or shows answered questions, and every section whose questions are all answered. */
  private setHideAnswered(hide: boolean): void {
    this.hideAnswered = hide;
    this.save();
  }

  /** Returns the latest context, which every handler sets before the window can send. */
  private requireContext(): ExtensionContext {
    // Input reaches `send` only through a handler that set the context, so a missing one is a wiring bug.
    if (!this.ctx) throw new Error("questions: no session context yet");
    return this.ctx;
  }
}

/** Refuses a question whose example or option context imports a relative path. */
function assertExamplesRunAlone({
  example,
  options,
}: {
  example?: string;
  options?: { label: string; context?: string }[];
}): void {
  assertRunsAlone(example, "The example");
  for (const option of options ?? []) assertRunsAlone(option.context, `Option ${option.label}'s context`);
}

/** Writes the work the session hands a section's agent, with how to do it and what to report back. */
function workRequest(brief: string): string {
  return [
    "The asking session hands you this section's work. Do it with read-only checks, and spikes in a temporary folder; edit no repo files. Then reply with a report for the session, at most 15 lines: what holds, what conflicts and why, each fact a spike proved with the command that reproduces it, and each file you wrote.",
    `Its brief: ${brief}`,
  ].join("\n\n");
}

/** Writes the choices an agent offered as a message of its thread, its prompt as the words. */
function offerMessage(offer: ChoiceOffer): ThreadMessage {
  return { from: "agent", text: offer.prompt, choices: offer.choices, multiple: offer.multiple };
}
