import { readFileSync } from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Question, Section } from "./board.ts";
import type { QuestionRecord } from "./store.ts";

/** Says which page an agent serves, `question` or `section`, so it gets only that page's tools. */
export const AGENT_SCOPE_ENV = "OUTPUTTY_AGENT_SCOPE";

/** Names the file the asking session saves its questions to, which `read_questions` reads. */
export const QUESTIONS_RECORD_ENV = "OUTPUTTY_QUESTIONS_RECORD";

/**
 * Gives a page's agent its tools: a question's agent `revise_question` and `answer_question`, a section's agent
 * `revise_question` for any of its questions and `revise_section`. The agent's pi loads this file alone with `-e`;
 * the session that started the agent reads each call from the agent's RPC events and changes the page the user reads.
 */
export default function registerRevise(pi: ExtensionAPI): void {
  const isSection = process.env[AGENT_SCOPE_ENV] === "section";
  registerOfferChoices(pi);
  registerReadQuestions(pi);
  pi.registerTool({
    name: "revise_question",
    label: "Revise question",
    description:
      "Rewrites the question you are discussing, as the user sees it: its title, its description, its example, its options, whether several options may be picked, and which options exclude each other. Pass only what changes.",
    promptGuidelines: [
      "Use revise_question when the user's clarifying questions show that the question, its example or its options are unclear, incomplete or wrong; the user sees the revision at once.",
      "Keep question to one short sentence, the page's title; put added context and explanation in description, the lead under the title.",
      "Write every example, the question's and each option's, as one file that runs as is in an empty folder: it imports no relative path such as ./crm.ts, pastes in each definition it uses from the repo's files, imports only installed packages, and shows its real output.",
    ],
    parameters: Type.Object({
      ...(isSection
        ? { code: Type.String({ description: "The code of the section's question to rewrite, such as Q2" }) }
        : {}),
      question: Type.Optional(Type.String({ description: "The question's new title: one short sentence, markdown" })),
      description: Type.Optional(
        Type.String({
          description: "The new lead under the title, markdown: context, explanation and why it is asked",
        }),
      ),
      example: Type.Optional(
        Type.String({
          description:
            "Its new end-to-end example, one file that runs as is in an empty folder, with no relative import, markdown",
        }),
      ),
      options: Type.Optional(
        Type.Array(
          Type.Object({
            label: Type.String(),
            detail: Type.Optional(Type.String({ description: "A few words on what it changes and costs" })),
            context: Type.Optional(
              Type.String({ description: "What exactly it does, as an example that runs as is, and why" }),
            ),
          }),
          { description: "The whole new list of options, which replaces the old one" },
        ),
      ),
      multiple: Type.Optional(Type.Boolean({ description: "Let the user pick several options" })),
      exclusive: Type.Optional(
        Type.Array(Type.Array(Type.String()), {
          description: 'Groups of option letters of which the user may pick at most one, such as [["A", "B"]]',
        }),
      ),
    }),
    execute: async () => ({
      content: [{ type: "text" as const, text: "The question in the user's window now reads as revised." }],
      details: {},
    }),
  });
  if (isSection) return registerReviseSection(pi);
  pi.registerTool({
    name: "answer_question",
    label: "Answer question",
    description:
      "Answers the question you are discussing for the user, with the options they chose or their own words, and the notes they added. The answer reaches the asking session as the user's.",
    promptGuidelines: [
      "Use answer_question only when the user's message states their choice, such as 'B is fine, but compress it' or 'pick it for me' after you recommended one; never on a guess.",
      "When the user's choice matches no option, offer it as a new option and add it with revise_question once they agree, then answer with its letter.",
    ],
    parameters: Type.Object({
      options: Type.Optional(
        Type.Array(Type.String(), { description: 'The letters of the options the user chose, such as ["B"]' }),
      ),
      own: Type.Optional(Type.String({ description: "The user's answer in their own words, when no option fits" })),
      notes: Type.Optional(
        Type.String({
          description:
            "Only what the user added to their choice, in their words, such as 'compress it with zstd'; leave it out when they added nothing",
        }),
      ),
    }),
    execute: async () => ({
      content: [{ type: "text" as const, text: "The answer is recorded in the user's window and sent on." }],
      details: {},
    }),
  });
}

/** Gives a section's agent the tool that rewrites the section's preamble. */
function registerReviseSection(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "revise_section",
    label: "Revise section",
    description:
      "Rewrites the preamble of the section you are discussing: the context a reader needs for its questions, as the user sees it at the top of the section's page.",
    promptGuidelines: [
      "Use revise_section when the user asks to expand, correct or shorten the section's context; keep it to the few plain lines a reader needs.",
    ],
    parameters: Type.Object({ preamble: Type.String({ description: "The section's new preamble, markdown" }) }),
    execute: async () => ({
      content: [{ type: "text" as const, text: "The section's page now shows the new preamble." }],
      details: {},
    }),
  });
}

/** Gives an agent the tool that offers the user clickable choices under its reply, in place of a typed answer. */
function registerOfferChoices(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "offer_choices",
    label: "Offer choices",
    description:
      "Shows the user clickable choices under your reply, such as Yes and No, or a few options; their pick arrives as their next message. Use it in place of asking them to type an answer.",
    promptGuidelines: [
      "Use offer_choices only for a question you put to the user whose reply would be a pick: a yes or no, one of a few, or several of a few, such as 'Add JSON lines as option C and pick it?' with Yes and No.",
      "Answer the user's own questions in words, never with offer_choices.",
    ],
    parameters: Type.Object({
      prompt: Type.String({ description: "The question the choices answer, one short sentence" }),
      choices: Type.Array(Type.String(), { description: 'The choices, a few words each, such as ["Yes", "No"]' }),
      multiple: Type.Optional(Type.Boolean({ description: "Let the user pick several before sending" })),
    }),
    execute: async () => ({
      content: [
        {
          type: "text" as const,
          text: "The choices are under your reply; the user's pick arrives as their next message.",
        },
      ],
      details: {},
    }),
  });
}

/**
 * Gives a page's agent every question of the asking session as it stands now: its section, the question it follows,
 * whether it is answered and with what, its options and its discussion, and each section's preamble and discussion.
 * The agent's brief holds only its own page and is sent once; this reads the record the session saves on every change.
 */
function registerReadQuestions(pi: ExtensionAPI): void {
  const recordFile = process.env[QUESTIONS_RECORD_ENV];
  // An agent started without the session's record has no board to read.
  if (!recordFile) return;
  pi.registerTool({
    name: "read_questions",
    label: "Read questions",
    description:
      "Reads every question the asking session put to the user, as it stands now: section, the question it follows, its answer or that it is open, its options and its discussion; and each section's preamble and discussion. Pass codes to read only some.",
    promptGuidelines: [
      "Use read_questions when the user points at another question or its answer, such as the one they just answered, or when this question depends on others; work from what they say, and never tell the user you cannot see another question.",
    ],
    parameters: Type.Object({
      codes: Type.Optional(Type.Array(Type.String(), { description: 'Only these questions, such as ["Q1", "Q2"]' })),
    }),
    execute: async (_id, params: { codes?: string[] }) => {
      const record = JSON.parse(readFileSync(recordFile, "utf8")) as QuestionRecord;
      const wanted = record.questions.filter((question) => !params.codes || params.codes.includes(question.code));
      const sections = params.codes ? [] : (record.sections ?? []).map(describeSection);
      const text = [...wanted.map(describeQuestion), ...sections].filter(Boolean).join("\n\n");
      return { content: [{ type: "text", text: text || "No questions yet." }], details: {} };
    },
  });
}

/** Writes one question as the user sees it, with its state and discussion. */
function describeQuestion(question: Question): string {
  const notes = question.notes ? " - " + question.notes : "";
  const state = question.status === "final" ? "answered: " + question.answer + notes : "open";
  const where =
    (question.section ? " [" + question.section + "]" : "") +
    (question.parent ? " (follows " + question.parent + ")" : "");
  return [
    question.code + where + ": " + question.question + " - " + state,
    ...(question.description ? ["About it: " + question.description] : []),
    ...question.options.map(
      (option, index) =>
        "Option " +
        String.fromCharCode(65 + index) +
        ": " +
        option.label +
        (option.detail ? " - " + option.detail : ""),
    ),
    ...question.thread.map((message) => message.from + ": " + message.text),
  ].join("\n");
}

/** Writes a section's preamble and discussion, or nothing for a section with neither. */
function describeSection(section: Section): string {
  if (!section.preamble && section.thread.length === 0) return "";
  return [
    "Section " + section.name,
    ...(section.preamble ? ["Preamble: " + section.preamble] : []),
    ...section.thread.map((message) => message.from + ": " + message.text),
  ].join("\n");
}
