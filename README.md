# @outputty/piqa

Non-blocking Q&A extension for [pi](https://pi.dev): gives every session `ask`, `reopen_question`, per-question and per-section agents, an executive summary to steer from, and a native [Glimpse](https://github.com/hazat/glimpse) questions window opened from a status line above the editor. A session keeps working while you answer, and starts on each section as soon as its questions are answered.

![A question's page in the questions window: its diagram, its options, and the sidebar showing Q1 held until its follow-up Q1a is answered](https://raw.githubusercontent.com/outputty/piqa/main/assets/window.png)

## Installation

```bash
pi install npm:@outputty/piqa
```

- The window needs the native Glimpse binary, which `glimpseui`'s install script compiles (Xcode Command Line Tools on macOS). Without it, the status line names the build command, and `@Q1 …` lines still ask and answer.
- A session that asks nothing shows no status line and loads neither the window nor its page renderer; both load at its first question, or when it resumes a stored set.
- `pi update` updates `@outputty/piqa` in place.
- The package also ships the `questions` skill: how a session asks with `ask` (one call per question with its own example, sections that unblock work, follow-ups) and handles the answers: an answer is checked when it arrives, and at its section's last answer the session runs the section's checks and spikes in a background subagent you can watch, and acts on its report. pi lists it with your other skills.

## How it works

A session asks you with `ask` and keeps working. Above pi's editor, one status line counts open and blocking questions and opens the native Glimpse window on a left click; you can also open, discuss, or answer any question directly from the editor:

```text
● Questions (3 open, 1 blocking) · click to open the window · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers

> @Q1a                   opens Q1a's page in the window
> @Q1a and dates?        goes to Q1a's agent, a pi --mode rpc child on the session's model
> @Q1a A but only dates  answers with option A and your notes; once Q1 and its follow-ups are answered, the session gets them all, checks them, goes on or reopens one
> @Q1a = JSON lines      answers in your own words
```

### The window

The window works like Notion, where every question, every section and the summary is a page: the sidebar lists the questions by section as a tree, a follow-up folding under the question it follows, at most two levels below a top question (`Q1` → `Q1a` → `Q1aa`). A click opens a page, which reads like a report at most 84 characters wide and narrows with the window, with the Ask box pinned below it on every page.

- **Sections:** the session names a top question's section in `ask`, such as `Export`, and a follow-up stays in its parent's section; a question asked without one goes to `General`. A new question is appended to its section.
- **A section's page** opens with a click on its name in the sidebar: the preamble the session passed to `ask`, the session's context folded under it, the section's questions, and the discussion with the section's own agent, which expands the preamble with `revise_section` and rewrites the section's open questions with `revise_question`.
- **Summary:** the first line of the sidebar opens the summary page. It opens with the reply that closed the session's latest turn, its executive summary and recap included, with the time it was written, and redraws when the session ends a turn. Below it comes one card per ticket the session will file, or has, each an executive summary rather than its plan. A card holds the problem, the solution and the end state in a sentence or two each, then either a high-level overview of the architecture change, where a mermaid diagram draws, or the code before and after for one specific change; a filed ticket links to it, opening in the browser. The session rewrites the cards with `write_summary` whenever answers reach it, after a section's work or spike, and after filing. Below the cards, **Discussion** lists every round of every discussion in the session, the newest first, as its question's code, or its section, or Summary for steering, with its time and summary; a click opens that question or section with the round unfolded and in view, and a steering round unfolds in place. Its Ask box steers the session itself, which reopens, rewrites or asks questions, corrects its work and rewrites the cards.
- **Sidebar:** drag its right edge to resize it, and double-click the edge to restore its width; the icon beside **Summary** folds it to a narrow rail, and the same icon on the rail brings it back. A click on a question there, in a page's breadcrumbs, or among its follow-ups opens its page, and the open page's question is highlighted. `▾` folds a question's follow-ups. Beside an answered question, `held until Q1a` says its answer waits for its open follow-ups, `sent` that the session has it, and `sent back: …` why the session reopened it. A gray question waits for others and does not open; resting the pointer on it marks the questions it waits for with a light yellow background. **Hide answered**, at the sidebar's foot, hides the answered questions and every section whose questions are all answered, keeping the open page's question until you leave it; an answered question with an open follow-up stays, gray, to keep the follow-up's place.
- **A question's page** reads top to bottom as a document: breadcrumbs back to its top question, the question as its title, its description as the lead under the title and its example, with no heading of their own, then **Options**, **Answer** once answered, **Discussion**, and **Follow-ups**. `ask` and `revise_question` keep the question to one short sentence and put its context in `description`. Each option is a subsection of its own, its details unwrapped in full under its heading.
- **Picking:** a click on an option answers a question that takes one, with what you typed in the Ask box as notes, and a click on another option replaces the answer; the session hears once what changed. A question asked with `multiple: true` takes several picks, and Enter in the Ask box answers with them, recorded as `A. CSV; C. JSON`; options in an `exclusive` group, such as `[["A", "B"]]`, cannot be picked together, and an option another pick excludes shows dimmed with `excluded by A`.
- **Ask** is the one box on every page, with no buttons: Enter sends and Shift+Enter adds a line. On a question's page it asks the question's agent, and a line starting with `=` answers in your own words; on a section's page it talks to the section's agent; on the summary page it steers the session. Drag the line above it to resize it, and double-click that line to shrink it to one line. Each page keeps its own draft while you move between pages and agent replies arrive.
- **Every agent reads the whole board**: a question's or a section's agent reads every question of the session as it stands now, with its answer and discussion, so "look at the question I just answered and infer this one" works.
- **Answer** shows `✓ A. CSV · your notes` with **Undo answer**, which opens the question again with the answered questions that waited for it, and wakes the session with what you undid: it reopens the other answers that relied on it, asks new questions where needed, and corrects the work built on it.
- **Discussion** shows the latest exchange in full, each message titled by who said it and what it was: `You`, `You answered`, `You undid`, `Agent`, `Agent asks`, `Agent revised`, `Agent answered for you`, `Session answered for you`, `Session dropped`, or `Session reopened`. Every earlier exchange folds to a row: its time, `HH:MM:SS`, in a column that never wraps, and beside it the whole summary Hydrogen writes with `pi -p`: one concise line of what the exchange did, such as "Questioned CSV streaming; kept Parquet with zstd", never who asked or answered; a click unfolds it.
- **Choices:** when your reply would be a pick, such as yes or no, the agent offers it with `offer_choices` under its message, titled `Agent asks`. A click on a choice sends it as your reply; when several may be picked, check them and press **Send**. A picked offer locks with your pick highlighted.
- **Per-question agents:** each question's discussion runs in its own `pi --mode rpc` child on the newest Neon of the session's provider, else any Neon, else the session's model. The agent may rewrite an open question while clarifying it with you via `revise_question` (title, description, example, options, `multiple`, and `exclusive`), updating the page immediately. When your message states your choice, such as "B is fine, pick it", it answers for you with `answer_question`; a choice that matches no option it offers to add as a new one first. On an answered question it may add or reorder options, but rewording the question or dropping the picked option waits for **Undo answer**.
- **Answers reach the session** once a question and every follow-up under it are answered, in one message; the answer that empties a section also tells the session to start that section's work, with a spike where one settles a fact, while you answer the rest. A blocking `ask` returns its answer at once.
- **Dependencies:** a question asked with `waitsFor: ["Q1", "Q2"]`, or `waitsFor: "all"` for every other question, waits until those and their follow-ups are answered, except that a follow-up waiting for its own parent waits for the parent alone; `ask` refuses a question whose waits would loop back to it; until then an `@Q3` line is refused with `Q3 waits for Q1, Q2: answer those first`, the line staying in the editor. Reopening a question reopens the answered questions that waited for it.
- **Markdown:** markdown in a question, its details, and its discussion renders in the window with syntax-highlighted code blocks, a block whose fence names no language highlighted as the language it detects; raw HTML stays text and only `http(s)` links stay links. A `mermaid` code block draws as a diagram, in mermaid's sandbox mode: HTML in a label shows, inside a sandboxed frame no script can leave.

![A question's discussion: an earlier exchange folded to its time and one-line summary, then your message and the agent's choices, Yes or No and a set to check before Send](https://raw.githubusercontent.com/outputty/piqa/main/assets/discussion.png)

![A section's page: the preamble the session wrote, the session's context folded under it, the section's questions and the discussion with its agent](https://raw.githubusercontent.com/outputty/piqa/main/assets/section.png)

![The summary page: two tickets, a filed one with its problem, solution, end state and code before and after, and a draft with an architecture diagram, above the Ask box that steers the session](https://raw.githubusercontent.com/outputty/piqa/main/assets/summary.png)

### Tools & commands

- **`ask`**: asks one question and returns its code immediately (`blocking: true` waits for the final answer). Supports `description`, `example`, `options`, `section`, `preamble`, `parent`, `multiple`, `exclusive`, and `waitsFor`. Every example, the question's and each option's, is one file that runs as is in an empty folder, with the repo's definitions it uses pasted in; `ask` refuses one that imports a relative path.
- **`reopen_question`**: sends a final answer back to the user with `why`, reopening the question and any answered questions that depended on it.
- **`answer_question`**: answers a question, or replaces its answer, when you tell the session your answer in the conversation, shown as `Session answered for you`; its result hands over the answers it released.
- **`close_questions`**: closes the questions window; the status line or an `@Q1` line opens it again.
- **`drop_question`**: drops an open question the session no longer needs, such as one a newer question replaced, with `why`. A dropped question shows as `– dropped` and holds back no answer in its tree; the tool's result hands over the answers it released.
- **`write_summary`**: lists the tickets on the summary page, each with `title`, `problem`, `solution`, `endState`, and either `architecture` or `before` and `after` code, plus `url` once filed.
- **`revise_question`**, **`revise_section`**: rewrite an open question or a section's preamble, as the user's steering asks.
- **`/questions [resume|context] [session id]`**: every change is persisted to `~/.pi/agent/questions/<project>/<session id>.json`. In another session of the same project, `/questions` lets you `resume` an earlier set's questions or add them as `context` (pass an id to skip the picker).

## Development

The window page is a Preact app styled with Tailwind in `extensions/window/`, with mermaid bundled in. `pnpm build` bundles both with esbuild and the Tailwind CLI, and runs automatically before `pnpm test` (`pretest`) and before `npm pack` / `npm publish` (`prepack`). The tests open the real window hidden and run real pi on Neon through the Antigravity ACP provider that `pi install npm:@outputty/pi` installs, so they need the Glimpse binary and the provider's login.

```bash
pnpm install
pnpm test
pnpm format:check
npm pack --dry-run
```

To release, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
