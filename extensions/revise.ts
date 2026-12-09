import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Gives a question's agent the `revise_question` tool. The agent's pi loads this file alone with `-e`; the session
 * that started the agent reads each call from the agent's RPC events and rewrites the question the user is reading.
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
}
