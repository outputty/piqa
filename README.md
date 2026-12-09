# @outputty/piqa

Non-blocking Q&A extension for [pi](https://pi.dev): gives every session `ask`, `reopen_question`, per-question discussion agents, and a native [Glimpse](https://github.com/hazat/glimpse) questions window opened from a status line above the editor.

## Installation

```bash
pi install npm:@outputty/piqa
```

- The window needs the native Glimpse binary, which `glimpseui`'s install script compiles (Xcode Command Line Tools on macOS). Without it, the status line names the build command, and `@Q1 …` lines still ask and answer.
- `pi update` updates `@outputty/piqa` in place.

## How it works

A session asks you with `ask` and keeps working. Its questions live in a native Glimpse window; above the editor, one status line counts them and opens the window on a click. The window works like Notion, where every question is a page: the sidebar lists them by section as a tree, a follow-up folding under the question it follows, at most two levels below a top question (`Q1` → `Q1a` → `Q1aa`). A click on a question opens its page, which reads like a report at most 84 characters wide, with the Ask box pinned below it.

````text
● Questions (3 open, 1 blocking) · click to open the window · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers

┌ sidebar ──────────────┬───────────────────────────────────────────────────────┐
│ EXPORT                │  Export / Q1 Which export format? / Q1a               │
│ ▾ ○ Q1 Which export…  │                                                       │
│   ▾ ○ Q1a Keep colu…  │  Keep column types for created_at?          (h1)      │
│       ○ Q1aa Which d… │                                                       │
│ PERMISSIONS           │  Why it matters: typed columns keep charts… (lead)    │
│   ● Q2 Who can expo…  │  ```ts export(rows) ```  (highlighted)                │
│   ◌ Q3 Should expor…  │  Options                                    (h2)      │
│ PROCESS               │  Pick any options; A and B exclude each other         │
│   ◌ Q4 Ready to fil…  │  ☑ A. Yes                                   (h3)      │
│                       │    Writes created_at as a timestamp column. …         │
│                       │  ☐ B. No   excluded by A                    (h3, dim) │
│                       │  Discussion                                 (h2)      │
│                       │  ▾ YOU    and dates?                                  │
│                       │  ▾ AGENT  Dates stay a timestamp column.              │
│                       │  Follow-ups                                 (h2)      │
│                       │  ○ Q1aa Which date format?  open                      │
│                       ├──────── drag this line to resize · double-click: shrink ┤
│ ☐ Hide answered       │  [ but only dates                                   ]  │
└───────────────────────┴───────────────────────────────────────────────────────┘
  ○ open  ● blocking  ◌ waits for others (gray; hover marks what it waits for in yellow)  ✓ answered

> @Q1a                   opens Q1a's page in the window
> @Q1a and dates?        goes to Q1a's agent, a pi --mode rpc child on the session's model
> @Q1a A but only dates  answers with option A and your notes; the session gets both, checks them, goes on or reopens it
> @Q1a = JSON lines      answers in your own words
````

- **Sections:** the session names a top question's section in `ask`, such as `Export`, and a follow-up stays in its parent's section; a question asked without one goes to `General`. A new question is appended to its section.
- **Sidebar:** a click on a question there, in a page's breadcrumbs or among its follow-ups opens its page, and the open page's question is highlighted. `▾` folds a question's follow-ups. A gray question waits for others and does not open; resting the pointer on it marks the questions it waits for with a light yellow background. **Hide answered**, at the sidebar's foot, hides the answered questions and every section whose questions are all answered; an answered question with an open follow-up stays, gray, to keep the follow-up's place.
- **A question's page** reads top to bottom as a document: breadcrumbs back to its top question, the question as its title, its description as the lead under the title and its example, with no heading of their own, then **Options**, **Answer** once answered, **Discussion** and **Follow-ups**. `ask` and `revise_question` keep the question to one short sentence and put its context in `description`. Each option is a subsection of its own, its details unwrapped in full under its heading.
- **Picking:** an open question puts a pick box in each option's heading. A question asked with `multiple: true` takes several picks; options in an `exclusive` group, such as `[["A", "B"]]`, cannot be picked together, and an option another pick excludes shows dimmed with `excluded by A`. With options checked, Enter in the Ask box answers with them and sends what you typed as notes, recorded as `A. CSV; C. JSON`.
- **Ask** is the one box for a question, with no buttons: Enter sends and Shift+Enter adds a line. Without a pick it asks the question's agent, and a line starting with `=` answers in your own words. Drag the line above it to resize it, and double-click that line to shrink it to one line. Each question keeps its own draft while you move between pages and agent replies arrive.
- **Answer** shows `✓ A. CSV · your notes` with **Undo answer**, which opens the question again with the answered questions that waited for it, and wakes the session with what you undid: it reopens the other answers that relied on it, asks new questions where needed and corrects the work built on it.
- **Discussion** lists every message of the question in full, each titled by who said it and what it was: `You`, `You answered`, `You undid`, `Agent`, `Agent revised` or `Session reopened`. A click on a title folds the entry to that line, and another unfolds it.
- **The question's agent** may rewrite the question while it clarifies it with you, with its `revise_question` tool: the title, the description, the example, the options, `multiple` and `exclusive`; context you ask for goes into the description. The page shows the revision at once.
- **Dependencies:** a question asked with `waitsFor: ["Q1", "Q2"]`, or `waitsFor: "all"` for every other question, waits until those and their follow-ups are answered; until then an `@Q3` line is refused with `Q3 waits for Q1, Q2: answer those first`, the line staying in the editor. Reopening a question reopens the answered questions that waited for it.
- **Markdown:** markdown in a question, its details and its discussion renders in the window, headings bigger than the text and code blocks highlighted; raw HTML in it shows as text, and only `http(s)` links stay links.
- **Non-blocking by default:** `ask` returns at once; `blocking: true` makes it wait for the final answer, while you can still talk to every question.
- **Reopening:** the session sends an answer back with `reopen_question` and why; the question shows as open again.
- **Persistence & `/questions`:** every change is also written to `~/.pi/agent/questions/<project>/<session id>.json`, with the session file `pi --session <file>` resumes. In another session of the project, `/questions` lists those sets: `resume` continues one's questions there, and `context` adds its questions and answers to that session's context. `/questions resume <id>` and `/questions context <id>` skip the lists.

## Development

The window page is a Preact app styled with Tailwind in `extensions/window/`. `pnpm build` bundles both with esbuild and the Tailwind CLI, and runs automatically before `pnpm test` (`pretest`) and before `npm pack` / `npm publish` (`prepack`).

```bash
pnpm install
pnpm test
pnpm format:check
npm pack --dry-run
```
