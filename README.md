# @outputty/piqa

Non-blocking Q&A extension for [pi](https://pi.dev): gives every session `ask`, `reopen_question`, per-question discussion agents, and a native [Glimpse](https://github.com/hazat/glimpse) questions window opened from a status line above the editor.

![@outputty/piqa questions window](https://raw.githubusercontent.com/outputty/piqa/main/assets/window.png)

## Installation

```bash
pi install npm:@outputty/piqa
```

- The window needs the native Glimpse binary, which `glimpseui`'s install script compiles (Xcode Command Line Tools on macOS). Without it, the status line names the build command, and `@Q1 …` lines still ask and answer.
- `pi update` updates `@outputty/piqa` in place.

## How it works

A session asks you with `ask` and keeps working. Above pi's editor, one status line counts open and blocking questions and opens the native Glimpse window on a left click; you can also open, discuss, or answer any question directly from the editor:

```text
● Questions (3 open, 1 blocking) · click to open the window · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers

> @Q1a                   opens Q1a's page in the window
> @Q1a and dates?        goes to Q1a's agent, a pi --mode rpc child on the session's model
> @Q1a A but only dates  answers with option A and your notes; the session gets both, checks them, goes on or reopens it
> @Q1a = JSON lines      answers in your own words
```

### The window

The window works like Notion, where every question is a page: the sidebar lists them by section as a tree, a follow-up folding under the question it follows, at most two levels below a top question (`Q1` → `Q1a` → `Q1aa`). A click on a question opens its page, which reads like a report at most 84 characters wide, with the Ask box pinned below it.

- **Sections:** the session names a top question's section in `ask`, such as `Export`, and a follow-up stays in its parent's section; a question asked without one goes to `General`. A new question is appended to its section.
- **Sidebar:** a click on a question there, in a page's breadcrumbs, or among its follow-ups opens its page, and the open page's question is highlighted. `▾` folds a question's follow-ups. A gray question waits for others and does not open; resting the pointer on it marks the questions it waits for with a light yellow background. **Hide answered**, at the sidebar's foot, hides the answered questions and every section whose questions are all answered; an answered question with an open follow-up stays, gray, to keep the follow-up's place.
- **A question's page** reads top to bottom as a document: breadcrumbs back to its top question, the question as its title, its description as the lead under the title and its example, with no heading of their own, then **Options**, **Answer** once answered, **Discussion**, and **Follow-ups**. `ask` and `revise_question` keep the question to one short sentence and put its context in `description`. Each option is a subsection of its own, its details unwrapped in full under its heading.
- **Picking:** an open question puts a pick box in each option's heading. A question asked with `multiple: true` takes several picks; options in an `exclusive` group, such as `[["A", "B"]]`, cannot be picked together, and an option another pick excludes shows dimmed with `excluded by A`. With options checked, Enter in the Ask box answers with them and sends what you typed as notes, recorded as `A. CSV; C. JSON`.
- **Ask** is the one box for a question, with no buttons: Enter sends and Shift+Enter adds a line. Without a pick it asks the question's agent, and a line starting with `=` answers in your own words. Drag the line above it to resize it, and double-click that line to shrink it to one line. Each question keeps its own draft while you move between pages and agent replies arrive.
- **Answer** shows `✓ A. CSV · your notes` with **Undo answer**, which opens the question again with the answered questions that waited for it, and wakes the session with what you undid: it reopens the other answers that relied on it, asks new questions where needed, and corrects the work built on it.
- **Discussion** lists every message of the question in full, each titled by who said it and what it was: `You`, `You answered`, `You undid`, `Agent`, `Agent revised`, or `Session reopened`. A click on a title folds the entry to that line, and another unfolds it.
- **Per-question agents:** each question's discussion runs in its own `pi --mode rpc` child on the asking session's model. The agent may rewrite an open question while clarifying it with you via `revise_question` (title, description, example, options, `multiple`, and `exclusive`), updating the page immediately.
- **Dependencies:** a question asked with `waitsFor: ["Q1", "Q2"]`, or `waitsFor: "all"` for every other question, waits until those and their follow-ups are answered; until then an `@Q3` line is refused with `Q3 waits for Q1, Q2: answer those first`, the line staying in the editor. Reopening a question reopens the answered questions that waited for it.
- **Markdown:** markdown in a question, its details, and its discussion renders in the window with syntax-highlighted code blocks; raw HTML stays text and only `http(s)` links stay links.

### Tools & commands

- **`ask`**: asks one question and returns its code immediately (`blocking: true` waits for the final answer). Supports `description`, `example`, `options`, `section`, `parent`, `multiple`, `exclusive`, and `waitsFor`.
- **`reopen_question`**: sends a final answer back to the user with `why`, reopening the question and any answered questions that depended on it.
- **`/questions [resume|context] [session id]`**: every change is persisted to `~/.pi/agent/questions/<project>/<session id>.json`. In another session of the same project, `/questions` lets you `resume` an earlier set's questions or add them as `context` (pass an id to skip the picker).

## Development

The window page is a Preact app styled with Tailwind in `extensions/window/`. `pnpm build` bundles both with esbuild and the Tailwind CLI, and runs automatically before `pnpm test` (`pretest`) and before `npm pack` / `npm publish` (`prepack`).

```bash
pnpm install
pnpm test
pnpm format:check
npm pack --dry-run
```

To release, run `pnpm changeset` (patch for a fix, minor for new behaviour), then `pnpm changeset version` in the same PR; merging to `main` publishes to npm, tags `v<version>` and creates the GitHub Release through `.github/workflows/release.yml`.
