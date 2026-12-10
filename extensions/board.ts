/** Marks a section's key among question codes, in the agents at work: `§Export` is the Export section's agent. */
export const SECTION_KEY = "§";

/** Marks a summary written as one line of actions, so one in an older shape is written again. */
export const SUMMARY_SHAPE = "actions";

/** Whether a question still waits for the user's final answer, has one, or was dropped by the session that asked it. */
export type QuestionStatus = "open" | "final" | "dropped";

/** One line of a question's thread: the user, the question's agent, or the session that asked it. */
export interface ThreadMessage {
  from: "user" | "agent" | "session";
  text: string;
  /** When it was said, as an ISO time; a set stored before times were kept has none. */
  at?: string;
  /** On the message that opens a round: what the round did, in one line, once it is written. */
  summary?: string;
  /** The shape the summary was written in; a summary in an older shape is written again. */
  summaryShape?: string;
  /** Choices the agent offered under this message, which the user clicks in place of typing. */
  choices?: string[];
  /** Whether the user may pick several of the choices. */
  multiple?: boolean;
  /** The choices the user picked, once they did; the choices lock then. */
  picked?: string[];
}

/** One choice the asking session offers, shown in the window as it was asked. */
export interface QuestionOption {
  label: string;
  detail?: string;
  /** What exactly the option does, as an example, and why it is suggested or not; opens under the option. */
  context?: string;
}

/** A question the session asked, with its place in the tree and its thread. */
export interface Question {
  code: string;
  parent?: string;
  question: string;
  /** The lead under the question: what it is about and why it is asked, as markdown. */
  description?: string;
  example?: string;
  options: QuestionOption[];
  blocking: boolean;
  /** The section the window lists it under, such as `Export`; a follow-up is always in its parent's section. */
  section?: string;
  /** The questions that must be answered first, or `all` for every other question, such as for "Ready to file?". */
  waitsFor?: WaitsFor;
  /** Lets the user pick several options rather than one. */
  multiple?: boolean;
  /** Groups of option letters of which the user may pick at most one, such as `[["A", "B"]]`. */
  exclusive?: string[][];
  status: QuestionStatus;
  /**
   * Whether the session has the answer: `held` while a question in its tree is still open, `sent` once the whole
   * tree is answered and the session was told. A set stored before answers were held has none, and counts as sent.
   */
  delivery?: "held" | "sent";
  answer?: string;
  /** What the user added to a picked option, such as "but keep the old CSV too". */
  notes?: string;
  thread: ThreadMessage[];
}

/** A section's own page: the preamble the session wrote for it and the user's discussion with its agent. */
export interface Section {
  name: string;
  /** The context a reader needs for the section's questions, as markdown. */
  preamble?: string;
  thread: ThreadMessage[];
}

/** The executive summary the session keeps of the whole solution, and what the user said to steer it. */
/**
 * One ticket on the summary page, as an executive summary rather than its plan: the problem, the solution and the end
 * state, then either a high-level architecture overview or the code before and after.
 */
export interface TicketSummary {
  title: string;
  /** The filed ticket's link; a ticket without one is a draft. */
  url?: string;
  problem: string;
  solution: string;
  endState?: string;
  /** A high-level overview of the architecture change, as markdown; a mermaid diagram draws. */
  architecture?: string;
  /** The code as it is today, for a ticket that is one specific change. */
  before?: string;
  /** The code once the ticket is built. */
  after?: string;
  /** The language of the before and after code, such as `ts`. */
  language?: string;
}

export interface Summary {
  /** The tickets that will be filed, or are, each as an executive summary. */
  tickets?: TicketSummary[];
  /** A summary written as one markdown page, before the page listed tickets. */
  text?: string;
  /** When the session last wrote it, as an ISO time. */
  at?: string;
  /** The section whose finished work it was last written after. */
  after?: string;
  thread: ThreadMessage[];
}

/** What the ask tool passes in; the board assigns the code. */
export interface AskInput {
  question: string;
  /** The context of the question's section, which replaces the section's preamble; a follow-up's is ignored. */
  preamble?: string;
  description?: string;
  example?: string;
  options?: QuestionOption[];
  parent?: string;
  blocking?: boolean;
  section?: string;
  waitsFor?: WaitsFor;
  multiple?: boolean;
  exclusive?: string[][];
}

/** What a question's agent may rewrite while it clarifies the question with the user. */
export interface Revision {
  question?: string;
  description?: string;
  example?: string;
  options?: QuestionOption[];
  multiple?: boolean;
  exclusive?: string[][];
}

/** Who gave an answer: the user, or the question's agent or the asking session on the user's word. */
export type AnswerBy = "user" | "agent" | "session";

/** The questions one question waits for: their codes, or `all` for every other question on the board. */
export type WaitsFor = string[] | "all";

/** A question and its depth in the tree, in the order the panel lists them. */
export interface TreeRow {
  question: Question;
  depth: number;
}

/** One message from the user or the session, and every agent reply up to the next one. */
export interface Round {
  number: number;
  messages: ThreadMessage[];
}

const FIRST_CHILD_LETTER = "a".charCodeAt(0);
/** The section of a question asked without one. */
export const DEFAULT_SECTION = "General";
/** How far a follow-up may hang below a top question: `Q1` → `Q1a` → `Q1aa`. */
export const MAX_DEPTH = 2;

/**
 * Holds the questions one session asked, as a tree: a follow-up hangs under the question it follows, so questions
 * branch the way a plan's decisions do.
 *
 * Examples:
 *   const board = new QuestionBoard();
 *   board.ask({ question: "Where does the rebuild run?" }).code;          // "Q1"
 *   board.ask({ question: "When does the backup run?", parent: "Q1" }).code; // "Q1a"
 */
export class QuestionBoard {
  private readonly questions = new Map<string, Question>();
  private readonly sections = new Map<string, Section>();
  private summary: Summary;

  /**
   * Restores a board from the questions, sections and summary a session stored; a set stored before sections and the
   * summary had pages has neither.
   */
  constructor(snapshot: Question[] = [], sections: Section[] = [], summary: Summary = { thread: [] }) {
    for (const question of snapshot) this.questions.set(question.code, question);
    for (const section of sections) this.sections.set(section.name, section);
    this.summary = summary;
  }

  /** Returns the executive summary and the user's steering. */
  getSummary(): Summary {
    return this.summary;
  }

  /** Replaces the executive summary with the session's new one, written after a section's work when one is named. */
  writeSummary(tickets: TicketSummary[], after?: string): void {
    this.summary.tickets = tickets;
    this.summary.text = undefined;
    this.summary.at = new Date().toISOString();
    this.summary.after = after;
    this.summary.thread.push({
      from: "session",
      text: `rewrote the summary${after ? ` after ${after}` : ""}`,
      at: this.summary.at,
    });
  }

  /** Adds what the user said to steer the whole solution, stamped with the time it was said. */
  addSteer(text: string): void {
    this.summary.thread.push({ from: "user", text, at: new Date().toISOString() });
  }

  /** Records the short summary of one round of the user's steering. */
  summarizeSteer(round: number, summary: string): void {
    const opening = this.summaryRounds()[round - 1]?.messages[0];
    // A round can vanish when the user resumes another set while its summary is written.
    if (!opening) return;
    opening.summary = summary;
    opening.summaryShape = SUMMARY_SHAPE;
  }

  /** Splits the summary's steering into rounds, as a question's discussion is split. */
  summaryRounds(): Round[] {
    return splitRounds(this.summary.thread);
  }

  /** Returns the summary, for the session to store. */
  summarySnapshot(): Summary {
    return structuredClone(this.summary);
  }

  /**
   * Adds a question, coded `Q<n>` at the top level and `<parent><letter>` under a parent.
   *
   * Raises:
   *   Error: when the parent code names no question on the board.
   */
  ask(input: AskInput): Question {
    // A follow-up must hang under a question that exists, or the tree loses it.
    if (input.parent !== undefined) this.get(input.parent);
    // A deeper tree stops being readable in the panel, so a follow-up goes at most two levels below the top.
    if (input.parent !== undefined && this.depthOf(input.parent) >= MAX_DEPTH) {
      throw new Error(
        `${input.parent} is already ${MAX_DEPTH} levels below the top; ask a follow-up of its parent, or a new top question`,
      );
    }
    // A question can only wait for questions the board holds, or it would never become answerable.
    if (Array.isArray(input.waitsFor)) for (const code of input.waitsFor) this.get(code);
    requireLetters(input.options ?? [], input.exclusive);
    const question: Question = {
      code: this.nextCode(input.parent),
      parent: input.parent,
      question: input.question,
      description: input.description,
      example: input.example,
      options: input.options ?? [],
      blocking: input.blocking ?? false,
      // A follow-up stays with its parent, or the section would split the tree it hangs in.
      section: input.parent !== undefined ? this.get(input.parent).section : input.section?.trim() || DEFAULT_SECTION,
      waitsFor: input.waitsFor,
      multiple: input.multiple ?? false,
      exclusive: input.exclusive ?? [],
      status: "open",
      thread: [],
    };
    this.questions.set(question.code, question);
    try {
      this.requireNoLoop(question);
    } catch (error) {
      // A refused question leaves the board as it was, so its code is free for the next ask.
      this.questions.delete(question.code);
      throw error;
    }
    // Only a top question names its section, so only its preamble describes it.
    if (input.preamble && input.parent === undefined) this.sectionOf(question.section!).preamble = input.preamble;
    return question;
  }

  /**
   * Returns a section's page: its preamble and discussion.
   *
   * Raises:
   *   Error: when no question is in the section, since a section exists only through its questions.
   */
  sectionOf(name: string): Section {
    // A name no question carries is a typo or a section of another session.
    if (![...this.questions.values()].some((question) => question.section === name))
      throw new Error(`no section ${name}; the board holds ${this.sectionNames().join(", ") || "none"}`);
    if (!this.sections.has(name)) this.sections.set(name, { name, thread: [] });
    return this.sections.get(name)!;
  }

  /** Lists the questions of a section, each follow-up under its parent, in the order they were asked. */
  questionsIn(name: string): TreeRow[] {
    return this.tree().filter((row) => row.question.section === name);
  }

  /** Adds a line to a section's discussion, stamped with the time it was said. */
  addSectionMessage(name: string, message: ThreadMessage): void {
    this.sectionOf(name).thread.push({ ...message, at: message.at ?? new Date().toISOString() });
  }

  /** Rewrites a section's preamble as its agent clarified it with the user, and notes it in the discussion. */
  revisePreamble(name: string, preamble: string): void {
    this.sectionOf(name).preamble = preamble;
    this.addSectionMessage(name, { from: "agent", text: "revised: the preamble" });
  }

  /** Splits a section's discussion into rounds, as a question's is split. */
  sectionRounds(name: string): Round[] {
    return splitRounds(this.sectionOf(name).thread);
  }

  /** Records the short summary of one round of a section's discussion. */
  summarizeSection(name: string, round: number, summary: string): void {
    const opening = this.sectionRounds(name)[round - 1]?.messages[0];
    // A round can vanish when the user resumes another set while its summary is written.
    if (!opening) return;
    opening.summary = summary;
    opening.summaryShape = SUMMARY_SHAPE;
  }

  /**
   * Checks that a question is in a section, before the section's agent changes it.
   *
   * Raises:
   *   Error: when the question is in another section, which the agent was not asked about.
   */
  requireInSection(name: string, code: string): void {
    // A section's agent works on its own section; another section's questions are someone else's discussion.
    if (this.get(code).section !== name) throw new Error(`${code} is not in section ${name}`);
  }

  /** Returns every section with a page, for the session to store. */
  sectionSnapshot(): Section[] {
    return structuredClone([...this.sections.values()]);
  }

  /** Lists the sections in the order their first question was asked. */
  private sectionNames(): string[] {
    return [...new Set([...this.questions.values()].map((question) => question.section ?? DEFAULT_SECTION))];
  }

  /**
   * Returns the question with this code.
   *
   * Raises:
   *   Error: when no question has the code.
   */
  get(code: string): Question {
    const question = this.questions.get(code);
    // A code the board never gave out is a typo or a question from another session.
    if (!question)
      throw new Error(`no question ${code}; the board holds ${[...this.questions.keys()].join(", ") || "none"}`);
    return question;
  }

  /** Lists the questions parent first, each child under its parent, in the order they were asked. */
  tree(): TreeRow[] {
    return this.childrenOf(undefined).flatMap((question) => this.branch(question, 0));
  }

  /** Returns how many levels a question sits below the top. */
  depthOf(code: string): number {
    const parent = this.get(code).parent;
    return parent === undefined ? 0 : this.depthOf(parent) + 1;
  }

  /** Returns the top question a question hangs under, or the question itself at the top. */
  rootOf(code: string): string {
    const parent = this.get(code).parent;
    return parent === undefined ? code : this.rootOf(parent);
  }

  /** Splits a question's thread into rounds: each message from the user or the session starts one. */
  roundsOf(code: string): Round[] {
    return splitRounds(this.get(code).thread);
  }

  /** Adds a line to a question's thread, stamped with the time it was said. */
  addMessage(code: string, message: ThreadMessage): void {
    this.get(code).thread.push({ ...message, at: message.at ?? new Date().toISOString() });
  }

  /**
   * Records the user's pick among the choices an agent offered in a thread, so they lock and the pick can go on as the
   * user's reply.
   *
   * Raises:
   *   Error: when the message offers no choices, they are already picked, or a pick is not among them.
   */
  pickChoice(thread: ThreadMessage[], index: number, picks: string[]): void {
    const offer = thread[index];
    // A pick names an offer the window drew; anything else is a stale page.
    if (!offer?.choices) throw new Error("that message offers no choices");
    // An offer takes one pick; a change of mind is a new message to the agent.
    if (offer.picked) throw new Error(`already picked: ${offer.picked.join(", ")}`);
    // A pick outside the offer would send the agent something it never offered.
    if (picks.length === 0 || picks.some((pick) => !offer.choices!.includes(pick)))
      throw new Error(`pick one of: ${offer.choices.join(", ")}`);
    // One-pick offers take a single choice.
    if (picks.length > 1 && !offer.multiple) throw new Error("this offer takes one choice");
    offer.picked = picks;
  }

  /** Records the short summary of one round, on the message that opens it. */
  summarize(code: string, round: number, summary: string): void {
    const opening = this.roundsOf(code)[round - 1]?.messages[0];
    // A round can vanish when the user resumes another set while its summary is written.
    if (!opening) return;
    opening.summary = summary;
    opening.summaryShape = SUMMARY_SHAPE;
  }

  /**
   * Finds the option a lone letter names, such as `b` for the second option.
   *
   * Returns:
   *   The option's index, or -1 when the text is not a lone letter of one of the question's options.
   */
  optionIndex(code: string, text: string): number {
    const options = this.get(code).options;
    const letter = text.trim();
    // Only a single letter can name an option; anything longer is the user's own words.
    if (!/^[a-z]$/i.test(letter)) return -1;
    const index = letter.toUpperCase().charCodeAt(0) - 65;
    return index < options.length ? index : -1;
  }

  /** Reads an answer given by an option's letter as that option, `B. Parquet`; other text stays as written. */
  resolveAnswer(code: string, answer: string): string {
    const index = this.optionIndex(code, answer);
    if (index < 0) return answer;
    return `${String.fromCharCode(65 + index)}. ${this.get(code).options[index].label}`;
  }

  /**
   * Records the user's final answer, with the notes they added to it.
   *
   * Raises:
   *   Error: when the question is already final, since a second answer would hide which one the session acted on.
   */
  finalize(code: string, answer: string, notes?: string, by: AnswerBy = "user"): void {
    const question = this.get(code);
    // The session acts on one final answer; reopening is how a question takes another.
    if (question.status === "final") throw new Error(`${code} is already answered: ${question.answer}`);
    this.requireAnswerable(code);
    const resolved = this.resolveAnswer(code, answer);
    question.status = "final";
    question.delivery = "held";
    question.answer = resolved;
    question.notes = notes || undefined;
    this.addMessage(code, answerMessage(resolved, notes, by));
  }

  /**
   * Replaces the answer of an answered question with the user's new one, which its thread records as an answer.
   *
   * Raises:
   *   Error: when the question is still open, since there is no answer to replace.
   */
  replace(code: string, answer: string, notes?: string, by: AnswerBy = "user"): void {
    const question = this.get(code);
    // An open question takes its first answer through finalize.
    if (question.status === "open") throw new Error(`${code} has no answer to replace`);
    const resolved = this.resolveAnswer(code, answer);
    question.answer = resolved;
    question.notes = notes || undefined;
    this.addMessage(code, answerMessage(resolved, notes, by));
  }

  /**
   * Opens a final question again, with the asking session's reason in its thread.
   *
   * Raises:
   *   Error: when the question is still open.
   */
  reopen(code: string, why: string): void {
    const question = this.get(code);
    // Only an answer the session has seen can be sent back.
    if (question.status === "open") throw new Error(`${code} is still open`);
    question.status = "open";
    question.delivery = undefined;
    question.answer = undefined;
    question.notes = undefined;
    this.addMessage(code, { from: "session", text: `reopened: ${why}` });
  }

  /** Lists the unanswered questions a question still waits for. */
  waitingOn(code: string): string[] {
    const waiter = this.get(code);
    return [...this.questions.values()]
      .filter((other) => other.status === "open" && this.awaits(waiter, other))
      .map((other) => other.code);
  }

  /**
   * Tells whether one question waits for another. A named question counts with its follow-ups, which refine it,
   * except where the waiter is one of those follow-ups: it then waits for the named question alone, or siblings that
   * wait for their parent would wait for each other. `all` covers every other question except those that also wait
   * for all, which would wait for each other.
   */
  private awaits(waiter: Question, other: Question): boolean {
    const waitsFor = waiter.waitsFor;
    if (!waitsFor || other.code === waiter.code) return false;
    if (waitsFor === "all") return other.waitsFor !== "all";
    return waitsFor.some(
      (named) => this.rootsAt(other.code, named) && (other.code === named || !this.rootsAt(waiter.code, named)),
    );
  }

  /**
   * Checks that a question's waits close no loop, where it would wait, through others, for itself.
   *
   * Raises:
   *   Error: naming the loop, since none of its questions could ever be answered.
   */
  private requireNoLoop(start: Question): void {
    const path: Question[] = [];
    const visit = (question: Question): Question[] | undefined => {
      if (path.includes(question)) return [...path.slice(path.indexOf(question)), question];
      path.push(question);
      for (const other of this.questions.values()) {
        if (!this.awaits(question, other)) continue;
        const loop = visit(other);
        if (loop) return loop;
      }
      path.pop();
      return undefined;
    };
    const loop = visit(start);
    // A loop of waits never opens: each of its questions waits for the next.
    if (loop)
      throw new Error(
        `${start.code} would wait for itself: ${loop.map((question) => question.code).join(" waits for ")}`,
      );
  }

  /**
   * Checks that a question waits for no unanswered question.
   *
   * Raises:
   *   Error: naming the questions to answer first, since an answer that depends on them only means something once they
   *   are settled.
   */
  requireAnswerable(code: string): void {
    const waiting = this.waitingOn(code);
    if (waiting.length) throw new Error(`${code} waits for ${waiting.join(", ")}: answer those first`);
  }

  /** Lists the answered questions that wait for this one, so reopening it can reopen them too. */
  dependentsOf(code: string): string[] {
    const awaited = this.get(code);
    return [...this.questions.values()]
      .filter((question) => question.status === "final" && this.awaits(question, awaited))
      .map((question) => question.code);
  }

  /**
   * Rewrites an open question as its agent clarified it with the user, and notes what changed in its thread.
   *
   * Raises:
   *   Error: when the question is answered, since its answer was given to the words it had, or when an exclusive
   *   group names a letter past the options.
   */
  revise(code: string, revision: Revision): void {
    const question = this.get(code);
    const options = revision.options ?? question.options;
    requireLetters(options, revision.exclusive ?? question.exclusive);
    const asked = Object.keys(revision).filter((key) => revision[key as keyof Revision] !== undefined);
    // The answer was given to the question as worded, so an answered question keeps its words and takes the rest.
    const kept = question.status === "final" ? asked.filter((key) => REWORDING.includes(key)) : [];
    const changed = asked.filter((key) => !kept.includes(key));
    if (question.status === "final") this.requireAnswerKept(question, options);
    const picked = this.pickedOptions(code).map((index) => question.options[index].label);
    Object.assign(question, Object.fromEntries(changed.map((key) => [key, revision[key as keyof Revision]])));
    // A kept pick may move to another letter, so the answer names it by its new one.
    if (picked.length) question.answer = picked.map((label) => `${letterOf(options, label)}. ${label}`).join("; ");
    const keptNote = kept.length ? ` (kept its ${kept.join(", ")}: it is answered)` : "";
    this.addMessage(code, { from: "agent", text: `revised: the ${changed.join(", ") || "nothing"}${keptNote}` });
  }

  /**
   * Reads the options an answer picked from its letters, `A. CSV; C. JSON`.
   *
   * Returns:
   *   Their indexes, or none for an open question or an answer in the user's own words.
   */
  pickedOptions(code: string): number[] {
    const question = this.get(code);
    if (question.status !== "final" || !question.answer) return [];
    return readPicks(question.answer, question.options) ?? [];
  }

  /**
   * Checks that a revision of an answered question keeps its answer true: the words it was answered to stay, and
   * every option it picked is still offered.
   *
   * Raises:
   *   Error: naming what the user must undo first.
   */
  private requireAnswerKept(question: Question, options: QuestionOption[]): void {
    const dropped = this.pickedOptions(question.code)
      .map((index) => question.options[index].label)
      .filter((label) => !options.some((option) => option.label === label));
    // An answer that picks an option no longer offered would name nothing.
    if (dropped.length)
      throw new Error(`${question.code} is answered with ${dropped.join(", ")}; undo the answer before dropping it`);
  }

  /**
   * Turns the options the user picked into the answer the session reads, such as `A. CSV; C. JSON`.
   *
   * Raises:
   *   Error: when no option is picked, several are picked for a question that takes one, or two picks exclude each
   *   other.
   */
  choiceAnswer(code: string, picks: number[]): string {
    const question = this.get(code);
    // An answer by option needs at least one option.
    if (picks.length === 0) throw new Error(`pick an option of ${code} first`);
    // A question that takes one option would otherwise record several.
    if (picks.length > 1 && !question.multiple) throw new Error(`${code} takes one option`);
    const letters = picks.map((pick) => String.fromCharCode(65 + pick));
    for (const pick of picks) {
      // A pick past the options names nothing the session asked.
      if (!question.options[pick]) throw new Error(`${code} has no option ${String.fromCharCode(65 + pick)}`);
    }
    const clash = (question.exclusive ?? []).find(
      (group) => group.filter((letter) => letters.includes(letter)).length > 1,
    );
    // Options in one exclusive group cannot both hold.
    if (clash)
      throw new Error(`${clash.filter((letter) => letters.includes(letter)).join(" and ")} exclude each other`);
    return picks.map((pick) => `${String.fromCharCode(65 + pick)}. ${question.options[pick].label}`).join("; ");
  }

  /**
   * Takes back the user's answer, with what it was in the thread, and opens the question again.
   *
   * Raises:
   *   Error: when the question has no answer to take back.
   */
  withdraw(code: string): void {
    const question = this.get(code);
    // Only an answer can be taken back.
    if (question.status === "open") throw new Error(`${code} has no answer to undo`);
    this.addMessage(code, {
      from: "user",
      text: `withdrew: ${question.answer}${question.notes ? ` - ${question.notes}` : ""}`,
    });
    question.status = "open";
    question.delivery = undefined;
    question.answer = undefined;
    question.notes = undefined;
  }

  /**
   * Drops an open question the session no longer needs, such as one a newer question replaced, so it holds back no
   * answer in its tree; its thread says why.
   *
   * Raises:
   *   Error: when the question is not open, since only an unanswered question can be dropped.
   */
  drop(code: string, why: string): void {
    const question = this.get(code);
    // An answered question is the user's decision; the session sends it back with reopen_question instead.
    if (question.status !== "open") throw new Error(`${code} is not open; only an open question can be dropped`);
    question.status = "dropped";
    this.addMessage(code, { from: "session", text: `dropped: ${why}` });
  }

  /** Lists the open questions in the tree of a question's top question, which hold its answer back from the session. */
  heldUntil(code: string): string[] {
    return this.branch(this.get(this.rootOf(code)), 0)
      .map((row) => row.question)
      .filter((question) => question.status === "open")
      .map((question) => question.code);
  }

  /**
   * Lists the held answers in a question's tree that the session may now have: all of them once nothing in the tree
   * is open, else none.
   */
  readyToSend(code: string): Question[] {
    // An answer means little while the follow-ups that refine it are open, so the tree goes to the session whole.
    if (this.heldUntil(code).length) return [];
    return this.branch(this.get(this.rootOf(code)), 0)
      .map((row) => row.question)
      .filter((question) => question.delivery === "held");
  }

  /** Marks answers as told to the session. */
  markSent(codes: string[]): void {
    for (const code of codes) this.get(code).delivery = "sent";
  }

  /** Lists the open questions of a section, which keep its work from starting. */
  openInSection(section: string): string[] {
    return [...this.questions.values()]
      .filter((question) => question.section === section && question.status === "open")
      .map((question) => question.code);
  }

  /** Counts the open questions and the open ones a session waits on. */
  countOpen(): { open: number; blocking: number } {
    const open = [...this.questions.values()].filter((question) => question.status === "open");
    return { open: open.length, blocking: open.filter((question) => question.blocking).length };
  }

  /** Returns every question, for the session to store. */
  snapshot(): Question[] {
    return structuredClone([...this.questions.values()]);
  }

  /** Tells whether a question is the given one or hangs somewhere under it. */
  private rootsAt(code: string, ancestor: string): boolean {
    if (code === ancestor) return true;
    const parent = this.get(code).parent;
    return parent !== undefined && this.rootsAt(parent, ancestor);
  }

  /** Lists the questions directly under a parent, or the top level for none. */
  private childrenOf(parent: string | undefined): Question[] {
    return [...this.questions.values()].filter((question) => question.parent === parent);
  }

  /** Lists a question and every question under it, with their depths. */
  private branch(question: Question, depth: number): TreeRow[] {
    return [{ question, depth }, ...this.childrenOf(question.code).flatMap((child) => this.branch(child, depth + 1))];
  }

  /** Returns the next free code at the top level or under a parent. */
  private nextCode(parent: string | undefined): string {
    const siblings = this.childrenOf(parent).length;
    if (parent === undefined) return `Q${siblings + 1}`;
    return parent + String.fromCharCode(FIRST_CHILD_LETTER + siblings);
  }
}

/** Splits a thread into rounds: each message from the user or the session starts one. */
function splitRounds(thread: ThreadMessage[]): Round[] {
  return thread.reduce<Round[]>((rounds, message) => {
    const startsRound = message.from !== "agent" || rounds.length === 0;
    if (startsRound) return [...rounds, { number: rounds.length + 1, messages: [message] }];
    rounds[rounds.length - 1].messages.push(message);
    return rounds;
  }, []);
}

/**
 * Reads an answer written as options, `A. CSV; C. JSON`, one option at a time, so a label that holds "; " itself still
 * reads as one option.
 *
 * Returns:
 *   The picked indexes, or undefined when the answer is in the user's own words.
 */
function readPicks(answer: string, options: QuestionOption[]): number[] | undefined {
  const picks: number[] = [];
  let at = 0;
  while (at < answer.length) {
    const index = answer.charCodeAt(at) - 65;
    const written = `${String.fromCharCode(65 + index)}. ${options[index]?.label}`;
    // Text that is not the next option, letter and label, makes the whole answer the user's own words.
    if (!options[index] || !answer.startsWith(written, at)) return undefined;
    picks.push(index);
    at += written.length;
    if (at === answer.length) return picks;
    if (!answer.startsWith("; ", at)) return undefined;
    at += 2;
  }
  return undefined;
}

/** The parts of a question its answer was given to, which an answered question keeps. */
const REWORDING = ["question", "description", "example"];

/** Names the letter an option has in a list, by its label. */
function letterOf(options: QuestionOption[], label: string): string {
  return String.fromCharCode(65 + options.findIndex((option) => option.label === label));
}

/** Writes an answer into a question's thread, as the user's or as the agent's on the user's word. */
function answerMessage(answer: string, notes: string | undefined, by: AnswerBy): ThreadMessage {
  const text = answer + (notes ? ` - ${notes}` : "");
  if (by === "agent") return { from: "agent", text: `answered for you: ${text}` };
  if (by === "session") return { from: "session", text: `relayed: ${text}` };
  return { from: "user", text: `answer: ${text}` };
}

/**
 * Checks that every letter of the exclusive groups names one of the options.
 *
 * Raises:
 *   Error: naming the first letter past the options, since a group with it could never be enforced.
 */
function requireLetters(options: QuestionOption[], exclusive: string[][] | undefined): void {
  const letters = options.map((_option, index) => String.fromCharCode(65 + index));
  const unknown = (exclusive ?? []).flat().find((letter) => !letters.includes(letter));
  // A group naming an option that does not exist would never take effect.
  if (unknown)
    throw new Error(`exclusive names option ${unknown}, but the options are ${letters.join(", ") || "none"}`);
}
