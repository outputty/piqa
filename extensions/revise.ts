import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Gives a question's agent its `revise_question` and `answer_question` tools. The agent's pi loads this file alone
 * with `-e`; the session that started the agent reads each call from the agent's RPC events and rewrites or answers
 * the question the user is reading.
 */
export default function registerRevise(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "revise_question",
    label: "Revise question",
    description:
      "Rewrites the question you are discussing, as the user sees it: its title, its description, its example, its options, whether several options may be picked, and which options exclude each other. Pass only what changes.",
    promptGuidelines: [
      "Use revise_question when the user's clarifying questions show that the question, its example or its options are unclear, incomplete or wrong; the user sees the revision at once.",
      "Keep question to one short sentence, the page's title; put added context and explanation in description, the lead under the title.",
    ],
    parameters: Type.Object({
      question: Type.Optional(Type.String({ description: "The question's new title: one short sentence, markdown" })),
      description: Type.Optional(
        Type.String({
          description: "The new lead under the title, markdown: context, explanation and why it is asked",
        }),
      ),
      example: Type.Optional(Type.String({ description: "Its new end-to-end example, markdown" })),
      options: Type.Optional(
        Type.Array(
          Type.Object({
            label: Type.String(),
            detail: Type.Optional(Type.String({ description: "A few words on what it changes and costs" })),
            context: Type.Optional(Type.String({ description: "What exactly it does, as an example, and why" })),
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
      notes: Type.Optional(Type.String({ description: "What the user added to their choice" })),
    }),
    execute: async () => ({
      content: [{ type: "text" as const, text: "The answer is recorded in the user's window and sent on." }],
      details: {},
    }),
  });
}
