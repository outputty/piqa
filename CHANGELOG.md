# @outputty/piqa

## 0.11.0

### Minor Changes

- Run question and section agents on Neon and round summaries on Hydrogen instead of Claude Sonnet/Haiku.

## 0.10.0

### Minor Changes

- A section's checks and spikes run in a background subagent the user can see, not in the section's hidden agent: `section_work` is removed, and a section's last answer asks the session to start one subagent on a cheaper model.

## 0.9.0

### Minor Changes

- A question's and a section's agent read every question of the session as it stands now, with its answer and discussion, through a `read_questions` tool, so they can infer an answer from a related question.

## 0.8.0

### Minor Changes

- A section's agent does the section's work: at a section's last answer the session hands the checks and spikes to it with the new `section_work` tool, and its report comes back as a message. `ask` and `revise_question` refuse an example that imports a relative path.

## 0.7.0

### Minor Changes

- Answer rounds cost less: an answer that does not finish its section asks the session only for a check, and the work, its spike and the summary run once at the section's last answer. Question and section agents run on the newest Sonnet of the session's provider instead of the session's model.

## 0.6.1

### Patch Changes

- Every example in a question, the question's and each option's, is one file that runs as is in an empty folder: `ask` and `revise_question` tell the session to paste in the definitions it uses rather than import the repo's files.

## 0.6.0

### Minor Changes

- 3ee4a29: The summary page's Discussion list replaces Steering: every round of every discussion in the session, the newest first, each as its question's code (or section, or Summary), its time and its summary. A click opens the question or section with that round unfolded and in view; a steering round unfolds in place.

## 0.5.0

### Minor Changes

- 0ccf6aa: The summary page opens with the reply that closed the session's latest turn, its executive summary and recap included, rendered as markdown with the time it was written, and redraws when the session ends a turn.

## 0.4.1

### Patch Changes

- d57d19d: A session that asks no question loads neither the window (glimpseui) nor its page renderer (highlight.js, marked): both are imported at the session's first question, or when it resumes a stored set, which saves about 90 MB in each idle pi session.

## 0.4.0

### Minor Changes

- Ships the `questions` skill beside the extension, so `pi install npm:@outputty/piqa` also teaches the session how to ask: one `ask` call per question with its own example, sections that unblock work, follow-ups, dropping and recording answers, and the summary page's ticket cards.

## 0.3.1

### Patch Changes

- A code block whose fence names no language, or one highlight.js does not know, is highlighted as the language it detects, so every code block in a question, its options, a discussion or the summary shows highlighted.

## 0.3.0

### Minor Changes

- The summary page lists the tickets the session will file, or has, each as an executive summary: the problem, the solution and the end state, then either an architecture overview or the code before and after, and a filed ticket's link, which opens in the browser. The session rewrites them whenever answers reach it.
- The window's page keeps a maximum width and shrinks with a narrow window, so a long code line scrolls inside its block. Drag the sidebar's edge to resize it (a double click restores it), and its icon button folds it to a rail and back.
- An answered question keeps its wording and still takes new options from its agent, so adding the user's choice and picking it works after a first answer.
- Agents offer clickable choices in the discussion with `offer_choices`: a click sends the pick as your reply, and an offer that takes several collects checks before Send. Folded exchanges read as a table: an `HH:MM:SS` time that never wraps beside the whole summary, one concise line of what the exchange did (decided, questioned, disagreed with), never who asked or answered. An answer whose option label holds "; " now checks and highlights its option.

## 0.2.1

### Patch Changes

- The session answers a question on the user's word with `answer_question`, and closes the questions window with `close_questions`.
- `drop_question` lets the session drop an open question a newer one replaced; a dropped question holds back no answer in its tree, and the tool hands over the answers it released.
- Follow-ups that wait for their parent wait for it alone, so siblings no longer wait for each other and never open; `ask` refuses a question whose waits would loop back to it.
- An example written as plain code shows as a code block with its lines kept, rather than one paragraph; an example that fences its own code renders as written.

## 0.2.0

### Minor Changes

- d6bccb1: A click on an option answers the question, and a new pick replaces the answer. The question's agent answers for you when your message states your choice. An answer reaches the session once its follow-ups are answered, and a section's last answer starts that section's work. Sections and an executive summary open as pages with their own Ask box, earlier exchanges fold to a time and a Haiku summary, and mermaid blocks draw as diagrams.

## 0.1.2

### Patch Changes

- Release through changesets in a single merge: a merge to main publishes to npm, tags v<version> and creates the GitHub Release.
