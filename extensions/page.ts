import hljs from "highlight.js/lib/common";
import { Marked, type Tokens } from "marked";
import {
  DEFAULT_SECTION,
  SECTION_KEY,
  type Question,
  type QuestionBoard,
  type ThreadMessage,
  type TicketSummary,
  type TreeRow,
} from "./board.ts";
import type { SessionReply } from "./reply.ts";

/** What the window shows besides the board: the open question, the agents at work and the filter. */
export interface PageView {
  /** The question whose page is open; none shows the sidebar alone. */
  active?: string;
  /** The section whose page is open, in place of a question's. */
  activeSection?: string;
  /** Whether the executive summary's page is open, in place of a question's or a section's. */
  isSummaryOpen?: boolean;
  /** What the asking session was doing, which a section's page shows folded under its preamble. */
  sessionContext?: string;
  /** The reply that closed the session's latest turn, which the summary page opens with. */
  latestReply?: SessionReply;
  thinking: ReadonlySet<string>;
  hideAnswered: boolean;
  /** The last refusal, such as an answer to a question that waits for others, shown until the next change. */
  error?: string;
}

/** One question's row in a section of the Questions tab. */
export interface PageRow {
  code: string;
  depth: number;
  question: string;
  status: "open" | "answered" | "blocking" | "waits" | "dropped";
  /** The answer and notes, or the questions it waits for. */
  badge: string;
  /** What the session has of it: `held until Q1a`, `sent`, or `sent back: why`; none for an open question. */
  delivery?: string;
  /** An answered parent kept only so an open follow-up keeps its place while answered questions are hidden. */
  isContext: boolean;
  thinking: boolean;
  rounds: number;
  /** Whether follow-ups hang under it, so the sidebar can fold them away. */
  hasChildren: boolean;
  /** The unanswered questions it waits for, which the sidebar marks while the pointer rests on it. */
  waitingOn: string[];
}

/** One step of the path from a question's section down to the question, as its page heads it. */
export interface Breadcrumb {
  code: string;
  question: string;
}

/** One section of the Questions tab and its questions, in the order they were asked. */
export interface PageSection {
  name: string;
  rows: PageRow[];
}

/** One option of a question, with its details as HTML. */
export interface PageOption {
  letter: string;
  label: string;
  detail?: string;
  detailsHtml?: string;
}

/** A question's page: its example, its options or answer, and its whole history. */
export interface PageQuestion {
  code: string;
  question: string;
  section: string;
  /** The questions above it, top question first, for the breadcrumbs that lead back to it. */
  breadcrumbs: Breadcrumb[];
  /** Its follow-ups, listed below its decision. */
  children: PageRow[];
  /** The question rendered as markdown, for the page's title. */
  questionHtml: string;
  /** The lead under the title, rendered as markdown. */
  descriptionHtml?: string;
  status: PageRow["status"];
  exampleHtml?: string;
  options: PageOption[];
  /** Whether several options may be picked. */
  multiple: boolean;
  /** Groups of option indexes of which at most one may be picked. */
  exclusive: number[][];
  answer?: string;
  notes?: string;
  /** The options the answer picked, so the page shows them checked and a new pick replaces them. */
  picked: number[];
  thinking: boolean;
  exchanges: PageExchange[];
}

/**
 * One round of a question's discussion: a message from the user or the session and the agent's replies to it. Every
 * round but the latest folds to one line, its time and summary.
 */
export interface PageExchange {
  /** When the round opened, as an ISO time. */
  at?: string;
  /** The round in at most 15 words, once it is written. */
  summary?: string;
  entries: PageMessageEntry[];
}

/** One entry of a question's history, labelled by who said it and what it was. */
export interface PageMessageEntry {
  /** Where the message sits in its thread, so a pick among its choices names it. */
  index: number;
  /** Choices the agent offered under it, drawn as buttons, or checkboxes when several may be picked. */
  choices?: string[];
  multiple?: boolean;
  /** The choices the user picked, which lock the offer. */
  picked?: string[];
  from: "user" | "agent" | "session";
  /** `You`, `You answered`, `You undid`, `Agent` or `Session reopened`. */
  title: string;
  html: string;
}

/** A section's page: the session's preamble, its context folded under it, the section's questions and its discussion. */
export interface PageSectionPage {
  name: string;
  preambleHtml?: string;
  contextHtml?: string;
  rows: PageRow[];
  thinking: boolean;
  exchanges: PageExchange[];
}

/** One ticket on the summary page, its parts rendered to safe HTML. */
export interface PageTicket {
  title: string;
  /** The filed ticket's link, and its short label, such as `#1783`; a draft has neither. */
  url?: string;
  label?: string;
  problemHtml: string;
  solutionHtml: string;
  endStateHtml?: string;
  architectureHtml?: string;
  beforeHtml?: string;
  afterHtml?: string;
}

/** The executive summary's page: the tickets the session will file, or has, and the user's steering. */
/**
 * One round of any discussion in the session, as the summary page lists it: a question's, a section's, or the summary's
 * own steering.
 */
export interface PageDiscussion {
  /** Where the round was held, which a click on its row opens. */
  place: { code: string } | { section: string } | { summary: true };
  /** The question's code, the section's name, or `Summary`, which the row starts with. */
  label: string;
  /** The round's place among its owner's rounds, from 0, so a click unfolds that round. */
  index: number;
  exchange: PageExchange;
}

export interface PageSummaryPage {
  /** The reply that closed the session's latest turn, rendered to safe HTML, and when it was written. */
  reply?: { html: string; at: string };
  tickets: PageTicket[];
  /** A summary written as one page, before the page listed tickets. */
  html?: string;
  at?: string;
  after?: string;
  /** Every round of every discussion in the session, the newest first. */
  discussions: PageDiscussion[];
}

/** Everything the window draws, as the JSON its `render` function takes. */
export interface PageState {
  open: number;
  blocking: number;
  hideAnswered: boolean;
  sections: PageSection[];
  /** The open question's page. */
  page?: PageQuestion;
  active?: string;
  /** The open section's page. */
  section?: PageSectionPage;
  activeSection?: string;
  /** The executive summary's page, while it is open. */
  summary?: PageSummaryPage;
  isSummaryOpen: boolean;
  error?: string;
}

/** A message the window sends back when the user acts in it. */
export type PageMessage =
  | { action: "open"; code: string }
  | { action: "hideAnswered"; hide: boolean }
  | { action: "answer"; code: string; options?: number[]; own?: string; notes?: string }
  | { action: "undo"; code: string }
  | { action: "chat"; code: string; text: string }
  | { action: "openSection"; name: string }
  | { action: "chatSection"; name: string; text: string }
  | { action: "choose"; code?: string; section?: string; index: number; picks: string[] }
  | { action: "openSummary" }
  | { action: "steer"; text: string };

/**
 * Describes the board as the window draws it: the Questions tab's sections, answered questions left out when the user
 * hides them, and the open question's page with its markdown rendered to safe HTML.
 *
 * Examples:
 *   pageState(board, { active: "Q1", thinking: new Set(), hideAnswered: false }).page?.code; // "Q1"
 */
export function pageState(board: QuestionBoard, view: PageView): PageState {
  const { open, blocking } = board.countOpen();
  return {
    open,
    blocking,
    hideAnswered: view.hideAnswered,
    sections: sectionsOf(board, view),
    page: view.active ? pageQuestion(board, board.get(view.active), view) : undefined,
    active: view.active,
    section: view.activeSection ? sectionPage(board, view.activeSection, view) : undefined,
    activeSection: view.activeSection,
    summary: view.isSummaryOpen ? summaryPage(board, view.latestReply) : undefined,
    isSummaryOpen: view.isSummaryOpen ?? false,
    error: view.error,
  };
}

/** Groups the shown rows by section, each section where its first question was asked, and drops an empty one. */
function sectionsOf(board: QuestionBoard, view: PageView): PageSection[] {
  const rows = shownRows(board, board.tree(), view);
  const sections = new Map<string, PageRow[]>();
  for (const row of rows) {
    const name = row.question.section ?? DEFAULT_SECTION;
    sections.set(name, [...(sections.get(name) ?? []), pageRow(board, row, view)]);
  }
  return [...sections].map(([name, sectionRows]) => ({ name, rows: sectionRows }));
}

/**
 * Keeps every row, or, with answered ones hidden, the open ones, the open page's question until the user leaves it,
 * and the parents above them for their place.
 */
function shownRows(board: QuestionBoard, rows: TreeRow[], view: PageView): TreeRow[] {
  if (!view.hideAnswered) return rows;
  const kept = new Set<string>();
  for (const row of rows.filter((row) => row.question.status === "open" || row.question.code === view.active)) {
    for (let code: string | undefined = row.question.code; code !== undefined; code = board.get(code).parent)
      kept.add(code);
  }
  return rows.filter((row) => kept.has(row.question.code));
}

/** Describes one row of a section. */
function pageRow(board: QuestionBoard, row: TreeRow, view: PageView): PageRow {
  const question = row.question;
  const waiting = board.waitingOn(question.code);
  return {
    code: question.code,
    depth: row.depth,
    question: question.question,
    status: rowStatus(question, waiting),
    badge: rowBadge(question, waiting),
    delivery: deliveryNote(board, question),
    isContext: view.hideAnswered && question.status === "final",
    thinking: view.thinking.has(question.code),
    rounds: board.roundsOf(question.code).length,
    hasChildren: board.tree().some((other) => other.question.parent === question.code),
    waitingOn: waiting,
  };
}

/** Names a row's state: answered, waiting for others, blocking the session, or open. */
function rowStatus(question: Question, waiting: string[]): PageRow["status"] {
  if (question.status === "final") return "answered";
  if (question.status === "dropped") return "dropped";
  if (waiting.length) return "waits";
  return question.blocking ? "blocking" : "open";
}

/** Says what the session has of a question's answer: held back by its open follow-ups, sent, or sent back with why. */
function deliveryNote(board: QuestionBoard, question: Question): string | undefined {
  const last = question.thread.at(-1);
  if (question.status === "open")
    return last?.from === "session" && last.text.startsWith("reopened: ")
      ? "sent back: " + last.text.slice("reopened: ".length)
      : undefined;
  if (question.status === "dropped") return "dropped: " + (last?.text.replace(/^dropped: /, "") ?? "");
  if (question.delivery !== "held") return "sent";
  return "held until " + board.heldUntil(question.code).join(", ");
}

/** Writes a row's badge: the answer with its notes, the questions it waits for, or its state. */
function rowBadge(question: Question, waiting: string[]): string {
  if (question.status === "dropped") return "dropped";
  if (question.status === "final") return "✓ " + question.answer + (question.notes ? " · " + question.notes : "");
  if (waiting.length) return "waits for " + waiting.join(", ");
  return question.blocking ? "BLOCKING" : "open";
}

/** Describes a question's page, every message of its thread rendered to safe HTML. */
function pageQuestion(board: QuestionBoard, question: Question, view: PageView): PageQuestion {
  return {
    code: question.code,
    question: question.question,
    section: question.section ?? DEFAULT_SECTION,
    breadcrumbs: ancestorsOf(board, question).map((ancestor) => ({ code: ancestor.code, question: ancestor.question })),
    children: board
      .tree()
      .filter((row) => row.question.parent === question.code)
      .map((row) => pageRow(board, row, view)),
    questionHtml: markdown.parseInline(question.question, { async: false }) as string,
    status: rowStatus(question, board.waitingOn(question.code)),
    descriptionHtml: question.description ? renderMarkdown(question.description) : undefined,
    exampleHtml: question.example ? renderMarkdown(fencedExample(question.example)) : undefined,
    options: question.options.map((option, index) => ({
      letter: String.fromCharCode(65 + index),
      label: option.label,
      detail: option.detail,
      detailsHtml: option.context ? renderMarkdown(option.context) : undefined,
    })),
    multiple: question.multiple ?? false,
    exclusive: (question.exclusive ?? []).map((group) => group.map((letter) => letter.charCodeAt(0) - 65)),
    answer: question.answer,
    notes: question.notes,
    picked: board.pickedOptions(question.code),
    thinking: view.thinking.has(question.code),
    exchanges: board.roundsOf(question.code).map((round) => ({
      at: round.messages[0].at,
      summary: round.messages[0].summary,
      entries: round.messages.map((message) => historyEntry(message, question.thread)),
    })),
  };
}

/** Describes a section's page, its preamble, context and discussion rendered to safe HTML. */
function sectionPage(board: QuestionBoard, name: string, view: PageView): PageSectionPage {
  const section = board.sectionOf(name);
  return {
    name,
    preambleHtml: section.preamble ? renderMarkdown(section.preamble) : undefined,
    contextHtml: view.sessionContext ? renderMarkdown(view.sessionContext) : undefined,
    rows: board.questionsIn(name).map((row) => pageRow(board, row, view)),
    thinking: view.thinking.has(SECTION_KEY + name),
    exchanges: board.sectionRounds(name).map((round) => ({
      at: round.messages[0].at,
      summary: round.messages[0].summary,
      entries: round.messages.map((message) => historyEntry(message, section.thread)),
    })),
  };
}

/** Describes the executive summary's page, the summary rendered to safe HTML. */
function summaryPage(board: QuestionBoard, reply: SessionReply | undefined): PageSummaryPage {
  const summary = board.getSummary();
  return {
    reply: reply ? { html: renderMarkdown(reply.text), at: reply.at } : undefined,
    tickets: (summary.tickets ?? []).map(pageTicket),
    html: summary.text ? renderMarkdown(summary.text) : undefined,
    at: summary.at,
    after: summary.after,
    discussions: discussionsOf(board),
  };
}

/**
 * Lists every round of every discussion, the questions', the sections' and the summary's steering, the newest first;
 * rounds opened at the same moment keep the later one first.
 */
function discussionsOf(board: QuestionBoard): PageDiscussion[] {
  const summary = board.getSummary();
  const held = [
    ...board.tree().map(({ question }) => ({
      place: { code: question.code },
      label: question.code,
      rounds: board.roundsOf(question.code),
      thread: question.thread,
    })),
    ...board.sectionSnapshot().map((section) => ({
      place: { section: section.name },
      label: section.name,
      rounds: board.sectionRounds(section.name),
      thread: section.thread,
    })),
    { place: { summary: true as const }, label: "Summary", rounds: board.summaryRounds(), thread: summary.thread },
  ];
  return held
    .flatMap(({ place, label, rounds, thread }) =>
      rounds.map((round, index) => ({
        place,
        label,
        index,
        exchange: {
          at: round.messages[0].at,
          summary: round.messages[0].summary,
          entries: round.messages.map((message) => historyEntry(message, thread)),
        },
      })),
    )
    .map((discussion, position) => ({ discussion, position }))
    .sort(
      (a, b) =>
        (b.discussion.exchange.at ?? "").localeCompare(a.discussion.exchange.at ?? "") || b.position - a.position,
    )
    .map(({ discussion }) => discussion);
}

/**
 * Keeps an example's code as code: an example with no fence is wrapped in one, since markdown would join its lines
 * into one paragraph; an example that fences its own code renders as written.
 */
function fencedExample(example: string): string {
  if (/^\s*(```|~~~)/m.test(example)) return example;
  return "```\n" + example.replace(/\n+$/, "") + "\n```";
}

/** Describes one ticket of the summary page: its parts as safe HTML, its code before and after as code blocks. */
function pageTicket(ticket: TicketSummary): PageTicket {
  const code = (text: string | undefined) =>
    text ? renderMarkdown("```" + (ticket.language ?? "") + "\n" + text.replace(/\n+$/, "") + "\n```") : undefined;
  // Only a web link opens, as in the rest of the page.
  const url = ticket.url && /^https?:\/\//i.test(ticket.url) ? ticket.url : undefined;
  const number = url && /\/(?:issues|pull)\/(\d+)/.exec(url)?.[1];
  return {
    title: ticket.title,
    url,
    label: url ? (number ? "#" + number : "open") : undefined,
    problemHtml: renderMarkdown(ticket.problem),
    solutionHtml: renderMarkdown(ticket.solution),
    endStateHtml: ticket.endState ? renderMarkdown(ticket.endState) : undefined,
    architectureHtml: ticket.architecture ? renderMarkdown(ticket.architecture) : undefined,
    beforeHtml: code(ticket.before),
    afterHtml: code(ticket.after),
  };
}

/** Lists the questions above one, top question first. */
function ancestorsOf(board: QuestionBoard, question: Question): Question[] {
  if (question.parent === undefined) return [];
  const parent = board.get(question.parent);
  return [...ancestorsOf(board, parent), parent];
}

/** The prefixes the board writes before an answer, an undone answer and a reopening, and the title each gets. */
const ENTRY_KINDS = [
  { prefix: "answer: ", title: "You answered" },
  { prefix: "withdrew: ", title: "You undid" },
  { prefix: "reopened: ", title: "Session reopened" },
  { prefix: "dropped: ", title: "Session dropped" },
  { prefix: "relayed: ", title: "Session answered for you" },
  { prefix: "revised: ", title: "Agent revised" },
  { prefix: "answered for you: ", title: "Agent answered for you" },
];

/** Labels one message of a thread by who said it and what it was, its words rendered to safe HTML. */
function historyEntry(message: ThreadMessage, thread: ThreadMessage[]): PageMessageEntry {
  const kind = ENTRY_KINDS.find((entry) => message.text.startsWith(entry.prefix));
  const text = kind ? message.text.slice(kind.prefix.length) : message.text;
  const title = message.choices
    ? "Agent asks"
    : (kind?.title ?? { user: "You", agent: "Agent", session: "Session" }[message.from]);
  return {
    from: message.from,
    title,
    html: renderMarkdown(text),
    index: thread.indexOf(message),
    choices: message.choices,
    multiple: message.multiple,
    picked: message.picked,
  };
}

const markdown = new Marked({
  renderer: {
    // Question text comes from a model; raw HTML in it could run script that answers questions in the user's name.
    html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
    code: ({ text, lang }: Tokens.Code) => {
      // The window draws a mermaid block as a diagram from its source.
      if (lang === "mermaid") return `<pre class="mermaid">${escapeHtml(text)}</pre>`;
      // A model often fences code without naming its language, so such a block's language is detected instead.
      const body =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(text, { language: lang }).value
          : hljs.highlightAuto(text).value;
      return `<pre><code class="hljs">${body}</code></pre>`;
    },
    link({ href, tokens }: Tokens.Link) {
      const text = this.parser.parseInline(tokens);
      // Only a web link opens; any other scheme, such as javascript:, stays plain text.
      if (!/^https?:\/\//i.test(href)) return text;
      return `<a href="${escapeHtml(href)}">${text}</a>`;
    },
    image: ({ text }: Tokens.Image) => escapeHtml(text),
  },
});

/**
 * Renders markdown to HTML the window can show: code blocks highlighted, raw HTML escaped and only web links kept.
 *
 * Examples:
 *   renderMarkdown("```ts\nconst a = 1;\n```"); // '<pre><code class="hljs"><span class="hljs-keyword">const</span> a = …'
 */
export function renderMarkdown(text: string): string {
  return markdown.parse(text, { async: false }) as string;
}

/** Escapes the characters HTML reads as markup. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
