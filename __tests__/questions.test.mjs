import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { QuestionBoard } from "../extensions/board.ts";
import { agentModel, QuestionAgent } from "../extensions/agent.ts";
import { summaryModel } from "../extensions/summary.ts";
import { statusLine } from "../extensions/panel.ts";
import { pageState, renderMarkdown } from "../extensions/page.ts";
import { open } from "glimpseui";
import { pageHtml } from "../extensions/window.ts";
import { QuestionStore } from "../extensions/store.ts";
import { latestReply } from "../extensions/reply.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(ROOT, "extensions/index.ts");
// The end-to-end cases run real pi on Neon through Antigravity ACP, as installed by `pi install npm:@outputty/pi`.
const ANTIGRAVITY = join(homedir(), ".pi/agent/npm/node_modules/pi-antigravity-acp-provider");
const BRIDGE = join(homedir(), ".pi/agent/npm/node_modules/pi-claude-bridge");
// The session's background subagents, as @outputty/pi installs them beside this package.
const SUBAGENTS = join(homedir(), ".pi/agent/npm/node_modules/pi-subagents/bundle/index.js");
const MODEL = "antigravity-acp/gemini-4-neon";
const started = [];
// A failed assertion leaves its pi running; ending every child here keeps one failure from hanging the whole run.
after(() => started.forEach((child) => child.kill()));

/**
 * Makes an agent folder that holds the provider logins and loads the Antigravity provider (plus Claude bridge when
 * needed), so a test's question files and question agents never touch the user's own `~/.pi/agent`.
 */
function sandboxAgentDir({ includeBridge = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "questions-agent-"));
  const auth = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"));
  const scopedAuth = {
    "antigravity-acp": auth["antigravity-acp"],
    ...(includeBridge && auth["claude-bridge"] ? { "claude-bridge": auth["claude-bridge"] } : {}),
  };
  writeFileSync(join(dir, "auth.json"), JSON.stringify(scopedAuth), { mode: 0o600 });
  const providerSource = join(homedir(), ".pi/agent/antigravity-acp-provider");
  const providerTarget = join(dir, "antigravity-acp-provider");
  mkdirSync(providerTarget, { recursive: true, mode: 0o700 });
  const geminiSource = join(providerSource, "gemini");
  if (existsSync(geminiSource)) symlinkSync(geminiSource, join(providerTarget, "gemini"));
  const configSource = join(providerSource, "config.json");
  if (existsSync(configSource)) copyFileSync(configSource, join(providerTarget, "config.json"));
  const extensions = includeBridge ? [ANTIGRAVITY, BRIDGE] : [ANTIGRAVITY];
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ extensions }));
  return dir;
}

/** Starts pi in RPC mode with the provider and the questions extension, and records every protocol record. */
function startPi({
  cwd = mkdtempSync(join(tmpdir(), "questions-")),
  agentDir = sandboxAgentDir(),
  env = {},
  model = MODEL,
  extensions = [],
} = {}) {
  const child = spawn(
    "pi",
    [
      "--mode",
      "rpc",
      "--no-session",
      "--no-extensions",
      "-e",
      ANTIGRAVITY,
      "-e",
      EXTENSION,
      ...extensions.flatMap((path) => ["-e", path]),
      "--model",
      model,
    ],
    {
      cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, OUTPUTTY_QUESTIONS_WINDOW: "hidden", ...env },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  started.push(child);
  const records = [];
  const waiting = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const record = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      records.push(record);
      for (const wait of [...waiting])
        if (wait.match(record)) waiting.splice(waiting.indexOf(wait), 1) && wait.resolve(record);
    }
  });
  return {
    cwd,
    agentDir,
    records,
    prompt: (message) => child.stdin.write(JSON.stringify({ type: "prompt", message }) + "\n"),
    raw: (command) => child.stdin.write(JSON.stringify(command) + "\n"),
    next: (match) => new Promise((resolve) => waiting.push({ match, resolve })),
    stop: () => child.stdin.end(),
    /** Polls the stored board until a question's thread has a message that matches. */
    async waitForThread(code, match) {
      for (let attempt = 0; attempt < 90; attempt++) {
        const id = "entries-" + attempt;
        const response = new Promise((resolve) => waiting.push({ match: (record) => record.id === id, resolve }));
        child.stdin.write(JSON.stringify({ id, type: "get_entries" }) + "\n");
        const { data } = await response;
        const board = data.entries
          .filter((entry) => entry.type === "custom" && entry.customType === "questions")
          .at(-1);
        const thread = board?.data.questions.find((question) => question.code === code)?.thread ?? [];
        if (thread.some(match)) return thread;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw new Error(`no matching message in ${code}'s thread`);
    },
  };
}

const settled = (record) => record.type === "agent_settled";
const toolEnd = (name) => (record) => record.type === "tool_execution_end" && record.toolName === name;
const textOf = (result) => (result?.content ?? []).map((block) => block.text ?? "").join("");

describe("the question board", () => {
  test("follow-ups hang under the question they follow, and the tree lists each parent before its children", () => {
    const board = new QuestionBoard();
    board.ask({ question: "Where does the rebuild run?" });
    board.ask({ question: "Which name?" });
    board.ask({ question: "When does the backup run?", parent: "Q1" });
    board.ask({ question: "On the files engine?", parent: "Q1a" });

    const rows = board.tree().map((row) => `${"  ".repeat(row.depth)}${row.question.code}`);

    assert.deepEqual(rows, ["Q1", "  Q1a", "    Q1aa", "Q2"]);
  });

  test("a final answer closes a question once, reopening takes it back, and the board survives a snapshot", () => {
    const board = new QuestionBoard();
    board.ask({ question: "Which format?", blocking: true });
    board.finalize("Q1", "CSV");

    assert.throws(() => board.finalize("Q1", "Parquet"), /Q1 is already answered: CSV/);
    board.reopen("Q1", "principles.md asks for typed columns");
    const restored = new QuestionBoard(board.snapshot());

    assert.equal(restored.get("Q1").status, "open");
    assert.deepEqual(restored.countOpen(), { open: 1, blocking: 1 });
    assert.equal(restored.get("Q1").thread.at(-1).text, "reopened: principles.md asks for typed columns");
    assert.throws(() => restored.ask({ question: "x", parent: "Q9" }), /no question Q9; the board holds Q1/);
  });
});

const plain = { fg: (_color, text) => text, bold: (text) => text };
const view = (overrides = {}) => ({ thinking: new Set(), hideAnswered: false, ...overrides });

test("the Questions tab groups questions by section in the order asked, and a question's tab carries its options, details and whole history", () => {
  const board = new QuestionBoard();
  board.ask({
    question: "Which export format?",
    section: "Export",
    options: [{ label: "CSV", detail: "opens in Excel", context: "Writes `a,b` rows." }, { label: "Parquet" }],
  });
  board.ask({ question: "Keep column types?", parent: "Q1", section: "Ignored" });
  board.ask({ question: "Who can export?", section: "Permissions", blocking: true });
  board.ask({ question: "Which delimiter?", section: "Export" });
  board.ask({ question: "Anything else?" });
  board.addMessage("Q1", { from: "user", text: "and dates?" });
  board.addMessage("Q1", { from: "agent", text: "Dates stay ISO strings." });
  board.addMessage("Q1", { from: "user", text: "and times?" });
  board.addMessage("Q1", { from: "agent", text: "Times too." });

  const state = pageState(board, view({ active: "Q1", thinking: new Set(["Q2"]) }));

  assert.deepEqual(
    state.sections.map((section) => [
      section.name,
      section.rows.map((row) => [row.code, row.depth, row.badge, row.rounds, row.thinking]),
    ]),
    [
      [
        "Export",
        [
          ["Q1", 0, "open", 2, false],
          ["Q1a", 1, "open", 0, false],
          ["Q3", 0, "open", 0, false],
        ],
      ],
      ["Permissions", [["Q2", 0, "BLOCKING", 0, true]]],
      ["General", [["Q4", 0, "open", 0, false]]],
    ],
  );
  assert.deepEqual([state.open, state.blocking, state.active], [5, 1, "Q1"]);
  const tab = state.page;
  assert.equal(tab.questionHtml, "Which export format?");
  assert.deepEqual(
    tab.options.map((option) => [option.letter, option.label, option.detail, option.detailsHtml]),
    [
      ["A", "CSV", "opens in Excel", "<p>Writes <code>a,b</code> rows.</p>\n"],
      ["B", "Parquet", undefined, undefined],
    ],
  );
  assert.deepEqual(
    tab.exchanges.map((exchange) => exchange.entries.map((entry) => [entry.from, entry.title, entry.html])),
    [
      [
        ["user", "You", "<p>and dates?</p>\n"],
        ["agent", "Agent", "<p>Dates stay ISO strings.</p>\n"],
      ],
      [
        ["user", "You", "<p>and times?</p>\n"],
        ["agent", "Agent", "<p>Times too.</p>\n"],
      ],
    ],
  );
});

test("undoing an answer opens the question again, and its history names each answer, undo and reopening", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", options: [{ label: "CSV" }, { label: "Parquet" }] });
  board.ask({ question: "Ready to file?", waitsFor: ["Q1"] });
  board.finalize("Q1", "b", "keep the old CSV too");
  board.finalize("Q2", "yes");
  assert.deepEqual(board.dependentsOf("Q1"), ["Q2"]);

  board.withdraw("Q1");
  board.reopen("Q2", "waits for Q1, which was reopened");

  assert.deepEqual(
    [board.get("Q1").status, board.get("Q1").answer, board.get("Q2").status],
    ["open", undefined, "open"],
  );
  assert.throws(() => board.withdraw("Q1"), /Q1 has no answer to undo/);
  const history = ["Q1", "Q2"].map((code) =>
    pageState(board, view({ active: code }))
      .page.exchanges.flatMap((exchange) => exchange.entries)
      .map((entry) => [entry.title, entry.html]),
  );
  assert.deepEqual(history, [
    [
      ["You answered", "<p>B. Parquet - keep the old CSV too</p>\n"],
      ["You undid", "<p>B. Parquet - keep the old CSV too</p>\n"],
    ],
    [
      ["You answered", "<p>yes</p>\n"],
      ["Session reopened", "<p>waits for Q1, which was reopened</p>\n"],
    ],
  ]);
});

test("an answer the question's agent gives on the user's word is titled as the agent's", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", options: [{ label: "CSV" }, { label: "Parquet" }] });
  board.addMessage("Q1", { from: "user", text: "B is fine, pick it" });
  board.finalize("Q1", "b", "compress with zstd", "agent");

  const [exchange] = pageState(board, view({ active: "Q1" })).page.exchanges;
  assert.deepEqual(
    exchange.entries.map((entry) => [entry.from, entry.title, entry.html]),
    [
      ["user", "You", "<p>B is fine, pick it</p>\n"],
      ["agent", "Agent answered for you", "<p>B. Parquet - compress with zstd</p>\n"],
    ],
  );
});

test("an answer is held until every question in its tree is answered, then sent with the tree, and a sent-back answer says why", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", section: "Export" });
  board.ask({ question: "Which compression?", parent: "Q1" });
  board.ask({ question: "Where do files land?", section: "Export" });
  const notes = () => pageState(board, view()).sections[0].rows.map((row) => [row.code, row.delivery ?? "open"]);

  board.finalize("Q1", "Parquet");
  const held = notes();
  const heldReady = board.readyToSend("Q1").map((question) => question.code);
  board.finalize("Q1a", "zstd");
  const ready = board.readyToSend("Q1a").map((question) => question.code);
  board.markSent(ready);
  const sent = notes();
  board.reopen("Q1a", "zstd is not in principles.md");

  assert.deepEqual(held, [
    ["Q1", "held until Q1a"],
    ["Q1a", "open"],
    ["Q2", "open"],
  ]);
  assert.deepEqual(heldReady, []);
  assert.deepEqual(ready, ["Q1", "Q1a"]);
  assert.deepEqual(sent, [
    ["Q1", "sent"],
    ["Q1a", "sent"],
    ["Q2", "open"],
  ]);
  assert.deepEqual(board.openInSection("Export"), ["Q1a", "Q2"]);
  assert.deepEqual(notes()[1], ["Q1a", "sent back: zstd is not in principles.md"]);
});

test("a section takes its preamble from its first question's ask, lists its questions on its own page, and its agent changes only its own questions", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", section: "Export", preamble: "We add a Parquet export to the bronze layer." });
  board.ask({ question: "Which compression?", parent: "Q1", preamble: "ignored: a follow-up names no section" });
  board.ask({ question: "Who can export?", section: "Permissions" });
  board.addSectionMessage("Export", { from: "user", text: "why bronze?" });
  board.revisePreamble("Export", "We add a Parquet export to the bronze layer, where tenants are split.");

  const state = pageState(board, view({ activeSection: "Export", sessionContext: "user: add an export" }));
  assert.deepEqual(
    [state.section.name, state.section.preambleHtml, state.section.contextHtml],
    [
      "Export",
      "<p>We add a Parquet export to the bronze layer, where tenants are split.</p>\n",
      "<p>user: add an export</p>\n",
    ],
  );
  assert.deepEqual(
    state.section.rows.map((row) => [row.code, row.depth]),
    [
      ["Q1", 0],
      ["Q1a", 1],
    ],
  );
  assert.deepEqual(
    state.section.exchanges[0].entries.map((entry) => entry.title),
    ["You", "Agent revised"],
  );
  assert.throws(() => board.requireInSection("Export", "Q2"), /Q2 is not in section Export/);
  assert.throws(() => board.sectionOf("Imports"), /no section Imports; the board holds Export, Permissions/);
  assert.deepEqual(
    new QuestionBoard(board.snapshot(), board.sectionSnapshot()).sectionOf("Export").preamble,
    "We add a Parquet export to the bronze layer, where tenants are split.",
  );
});

test("the summary page lists each ticket as an executive summary, with its code before and after or its architecture, and a filed ticket's link, and every discussion round, the newest first", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", section: "Export" });
  board.addMessage("Q1", { from: "user", text: "which is smaller?", at: "2026-12-10T09:05:00.000Z" });
  board.addMessage("Q1", { from: "agent", text: "Parquet, by 4x.", at: "2026-12-10T09:05:00.000Z" });
  board.summarize("Q1", 1, "Asked which is smaller; Parquet, by 4x.");
  board.addSectionMessage("Export", { from: "user", text: "why bronze?", at: "2026-12-10T09:10:00.000Z" });
  const ticket = {
    title: "Export the reports table",
    problem: "Users cannot export the table they see.",
    solution: "An export writes it as Parquet with zstd.",
    before: "export(rows)",
    after: 'export(rows, { format: "parquet" })',
    language: "ts",
  };
  board.writeSummary([ticket], "Export");
  board.addSteer("use snappy everywhere");
  board.writeSummary([
    { ...ticket, url: "https://github.com/outputty/laygo/issues/1783" },
    {
      title: "Split readers by partition",
      problem: "A reader reads the unfilled name.",
      solution: "Read every value-layer.",
      architecture: "Readers fan out per partition.",
    },
  ]);

  const { summary, isSummaryOpen } = pageState(board, view({ isSummaryOpen: true }));
  assert.equal(isSummaryOpen, true);
  assert.deepEqual(
    summary.tickets.map((shown) => [
      shown.title,
      shown.url,
      shown.label,
      shown.problemHtml,
      !!shown.beforeHtml,
      !!shown.afterHtml,
      shown.architectureHtml,
    ]),
    [
      [
        "Export the reports table",
        "https://github.com/outputty/laygo/issues/1783",
        "#1783",
        "<p>Users cannot export the table they see.</p>\n",
        true,
        true,
        undefined,
      ],
      [
        "Split readers by partition",
        undefined,
        undefined,
        "<p>A reader reads the unfilled name.</p>\n",
        false,
        false,
        "<p>Readers fan out per partition.</p>\n",
      ],
    ],
  );
  assert.match(summary.tickets[0].beforeHtml, /^<pre><code class="hljs">/);
  assert.equal(summary.after, undefined);
  assert.deepEqual(
    summary.discussions.map(({ label, index, place, exchange }) => [
      label,
      index,
      place,
      exchange.summary,
      exchange.entries.map((entry) => [entry.title, entry.html]),
    ]),
    [
      ["Summary", 2, { summary: true }, undefined, [["Session", "<p>rewrote the summary</p>\n"]]],
      ["Summary", 1, { summary: true }, undefined, [["You", "<p>use snappy everywhere</p>\n"]]],
      ["Summary", 0, { summary: true }, undefined, [["Session", "<p>rewrote the summary after Export</p>\n"]]],
      ["Export", 0, { section: "Export" }, undefined, [["You", "<p>why bronze?</p>\n"]]],
      [
        "Q1",
        0,
        { code: "Q1" },
        "Asked which is smaller; Parquet, by 4x.",
        [
          ["You", "<p>which is smaller?</p>\n"],
          ["Agent", "<p>Parquet, by 4x.</p>\n"],
        ],
      ],
    ],
  );
  const restored = new QuestionBoard(board.snapshot(), board.sectionSnapshot(), board.summarySnapshot());
  assert.equal(restored.getSummary().tickets[1].title, "Split readers by partition");
});

test("several options can be picked when the question allows it, options in an exclusive group cannot be picked together, and the agent's revision rewrites an open question", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", options: [{ label: "CSV" }, { label: "Parquet" }] });
  board.ask({
    question: "Which outputs?",
    options: [{ label: "CSV" }, { label: "Parquet" }, { label: "JSON" }],
    multiple: true,
    exclusive: [["A", "B"]],
  });

  assert.throws(() => board.choiceAnswer("Q1", [0, 1]), /Q1 takes one option/);
  assert.throws(() => board.choiceAnswer("Q2", [0, 1]), /A and B exclude each other/);
  assert.throws(() => board.choiceAnswer("Q2", []), /pick an option of Q2 first/);
  assert.equal(board.choiceAnswer("Q2", [0, 2]), "A. CSV; C. JSON");
  assert.throws(
    () => board.ask({ question: "x", options: [{ label: "A" }], exclusive: [["A", "C"]] }),
    /exclusive names option C, but the options are A/,
  );

  board.revise("Q1", { question: "Which export file format?", options: [{ label: "CSV" }, { label: "JSON lines" }] });
  assert.deepEqual(
    [
      board.get("Q1").question,
      board.get("Q1").options.map((option) => option.label),
      board.get("Q1").thread.at(-1).text,
    ],
    ["Which export file format?", ["CSV", "JSON lines"], "revised: the question, options"],
  );
  assert.equal(
    pageState(board, view({ active: "Q1" }))
      .page.exchanges.at(-1)
      .entries.at(-1).title,
    "Agent revised",
  );
  board.finalize("Q1", board.choiceAnswer("Q1", [1]));
  assert.equal(board.get("Q1").answer, "B. JSON lines");
  assert.throws(
    () => board.revise("Q1", { options: [{ label: "CSV" }] }),
    /Q1 is answered with JSON lines; undo the answer before dropping it/,
  );
  // An answered question keeps the words it was answered to, and takes the new options beside them.
  board.revise("Q1", { question: "x", options: [{ label: "Avro" }, { label: "CSV" }, { label: "JSON lines" }] });
  assert.deepEqual(
    [board.get("Q1").question, board.get("Q1").answer, board.get("Q1").thread.at(-1).text],
    ["Which export file format?", "C. JSON lines", "revised: the options (kept its question: it is answered)"],
  );
});

test("hiding answered questions hides a section whose questions are all answered, and keeps an answered parent above an open follow-up", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", section: "Export" });
  board.ask({ question: "Keep column types?", parent: "Q1" });
  board.ask({ question: "Who can export?", section: "Permissions" });
  board.finalize("Q1", "CSV");
  board.finalize("Q2", "admins only");

  const shown = pageState(board, view());
  const hidden = pageState(board, view({ hideAnswered: true }));

  assert.deepEqual(
    shown.sections.map((section) => [section.name, section.rows.map((row) => row.code)]),
    [
      ["Export", ["Q1", "Q1a"]],
      ["Permissions", ["Q2"]],
    ],
  );
  assert.deepEqual(
    hidden.sections.map((section) => [section.name, section.rows.map((row) => [row.code, row.isContext])]),
    [
      [
        "Export",
        [
          ["Q1", true],
          ["Q1a", false],
        ],
      ],
    ],
  );
  assert.equal(hidden.hideAnswered, true);
});

test("an example written as plain code keeps its lines as a code block, and one with its own fence renders as written", () => {
  const board = new QuestionBoard();
  board.ask({
    question: "Which layers does the read cover?",
    example:
      'const silver = engine.layer("silver")\n  .model("orders", Order);\nawait runner.run(gold); // today: throws  ←',
  });
  board.ask({ question: "And this?", example: "Before:\n\n```ts\nrun(a)\n```" });

  const [plain, fenced] = ["Q1", "Q2"].map((code) => pageState(board, view({ active: code })).page.exampleHtml);
  assert.equal(
    plain,
    '<pre><code class="hljs"><span class="hljs-keyword">const</span> silver = engine.layer(<span class="hljs-string">&quot;silver&quot;</span>)\n  .model(<span class="hljs-string">&quot;orders&quot;</span>, Order);\n<span class="hljs-keyword">await</span> runner.run(gold); <span class="hljs-comment">// today: throws  ←</span></code></pre>',
  );
  assert.match(
    fenced,
    /^<p>Before:<\/p>\n<pre><code class="hljs"><span class="hljs-title function_">run<\/span>\(a\)<\/code><\/pre>/,
  );
});

test("markdown in a question renders its code blocks highlighted, and raw HTML, images and script links in it stay inert", () => {
  assert.equal(
    renderMarkdown("```ts\nconst row = 1;\n```"),
    '<pre><code class="hljs"><span class="hljs-keyword">const</span> row = <span class="hljs-number">1</span>;</code></pre>',
  );
  // A fence that names no language, or one highlight.js does not know, is highlighted as the language it detects.
  for (const fence of ["```", "```laygo"])
    assert.match(
      renderMarkdown(fence + "\nexport async function load(rows: string[]) {\n  return await db.insert(rows);\n}\n```"),
      /<span class="hljs-keyword">export<\/span>/,
      fence,
    );
  assert.equal(
    renderMarkdown('<img src=x onerror="glimpse.send({action:1})">'),
    "&#60;img src=x onerror=&#34;glimpse.send({action:1})&#34;&#62;",
  );
  assert.equal(
    renderMarkdown("[run](javascript:alert(1)) [docs](https://pi.dev)"),
    '<p>run <a href="https://pi.dev">docs</a></p>\n',
  );
  assert.equal(renderMarkdown("![tracker](https://example.com/x.png)"), "<p>tracker</p>\n");
});

test("the status line counts the questions and says how to open the window, or how to build it", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?" });
  board.ask({ question: "Who can export?", blocking: true });

  assert.equal(
    statusLine(board, "closed", plain),
    "● Questions (2 open, 1 blocking) · click to open the window · @Q1 … asks its agent · @Q1 B notes or @Q1 = … answers",
  );
  assert.match(statusLine(board, "open", plain), /· window open ·/);
  assert.match(
    statusLine(board, { missing: "Run 'npm run build:macos'" }, plain),
    /no questions window: Run 'npm run build:macos'/,
  );
});

test("the package ships the questions skill beside its extension, naming the tools the session asks and answers with", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.pi.skills, ["./skills"]);
  assert.ok(manifest.files.includes("skills"));
  const skill = readFileSync(new URL("../skills/questions/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /^---\nname: questions\ndescription: .{20,1024}\n---/);
  for (const tool of ["ask", "reopen_question", "drop_question", "answer_question", "write_summary", "close_questions"])
    assert.ok(skill.includes("`" + tool + "`"), tool);
});

test("the window page opens a question from the sidebar, marks what a waiting question waits for, and its Ask box answers with a chosen option, in your own words after =, or asks the agent", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", options: [{ label: "CSV" }, { label: "Parquet" }], section: "Export" });
  board.ask({ question: "Ready to file?", waitsFor: ["Q1"], section: "Process" });
  // Hidden, so the real WebView runs the page without a window on the screen.
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  const page = (overrides) => `render(${JSON.stringify(pageState(board, view(overrides)))})`;
  // A page that throws never answers, so each step fails after a few seconds instead of hanging the run.
  // Preact redraws on the next tick after a click, so a step awaits tick() before it reads the page.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(page());
  const list = await run(
    `glimpse.send({ sections: [...document.querySelectorAll(".sidebar .section")].map((h) => h.textContent), rows: [...document.querySelectorAll(".row")].map((row) => row.dataset.status) })`,
  );
  const opened = await run(`document.querySelector('.row[data-code="Q1"]').click()`);
  const blocked = await run(`document.querySelector('.row[data-code="Q2"]').click(); glimpse.send({ none: true })`);
  const filter = await run(`document.getElementById("hide-answered").click()`);
  win.send(page({ active: "Q1" }));
  win.send(
    `const ask = document.querySelector(".bottom textarea"); ask.value = "keep the old CSV too"; ask.dispatchEvent(new Event("input"));`,
  );
  win.send(page({ active: "Q1" }));
  const drawn = await run(
    `glimpse.send({ ask: document.querySelector(".bottom textarea").value, options: [...document.querySelectorAll(".option h3")].map((heading) => heading.textContent), other: document.querySelector("main").textContent.includes("Other"), buttons: [...document.querySelectorAll("button")].map((button) => button.textContent).filter((text) => /ask|answer/i.test(text)) })`,
  );
  const hovered = await run(`{
    document.querySelector('.sidebar .row[data-code="Q2"]').dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    const marked = [...document.querySelectorAll(".row.awaited")].map((row) => row.dataset.code);
    document.querySelector('.sidebar .row[data-code="Q2"]').dispatchEvent(new MouseEvent("mouseleave"));
    await tick();
    glimpse.send({ marked, after: document.querySelectorAll(".row.awaited").length });
  }`);
  const answer = await run(`document.querySelector('[data-option="1"] h3').click()`);
  const own = await run(
    `const box = document.querySelector(".bottom textarea"); box.value = "= JSON lines"; box.dispatchEvent(new Event("input")); box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`,
  );
  const chat = await run(
    `const line = document.querySelector(".bottom textarea"); line.value = "and dates?"; line.dispatchEvent(new Event("input")); line.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`,
  );
  board.finalize("Q1", "a");
  board.addMessage("Q1", { from: "agent", text: "CSV it is." });
  win.send(page({ active: "Q1" }));
  const undo = await run(`document.querySelector('[data-undo="Q1"]').click()`);
  const folded = await run(
    `document.querySelector('[data-entry="0.0"] .entry-head').click(); await tick(); glimpse.send({ entries: [...document.querySelectorAll(".entry")].map((entry) => [entry.classList.contains("collapsed"), entry.textContent]) })`,
  );
  const resized = await run(`{
    const split = document.querySelector(".splitter");
    const ask = document.querySelector(".bottom textarea");
    const before = ask.offsetHeight;
    split.dispatchEvent(new MouseEvent("mousedown", { clientY: 500, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientY: 400 }));
    document.dispatchEvent(new MouseEvent("mouseup", {}));
    await tick();
    const dragged = ask.offsetHeight;
    split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await tick();
    glimpse.send({ grew: dragged - before, shrunk: ask.offsetHeight, header: document.querySelector("header") === null });
  }`);
  win.close();

  assert.deepEqual(list, { sections: ["Export", "Process"], rows: ["open", "waits"] });
  assert.deepEqual(opened, { action: "open", code: "Q1" });
  assert.deepEqual(blocked, { none: true });
  assert.deepEqual(filter, { action: "hideAnswered", hide: true });
  assert.deepEqual(drawn, {
    ask: "keep the old CSV too",
    options: ["A. CSV", "B. Parquet"],
    other: false,
    buttons: [],
  });
  assert.deepEqual(hovered, { marked: ["Q1"], after: 0 });
  assert.deepEqual(answer, { action: "answer", code: "Q1", options: [1], notes: "keep the old CSV too" });
  assert.deepEqual(own, { action: "answer", code: "Q1", own: "JSON lines" });
  assert.deepEqual(chat, { action: "chat", code: "Q1", text: "and dates?" });
  assert.deepEqual(undo, { action: "undo", code: "Q1" });
  assert.deepEqual(folded, {
    entries: [
      [true, "▸You answered"],
      [false, "▾AgentCSV it is.\n"],
    ],
  });
  assert.deepEqual(resized, { grew: 100, shrunk: 38, header: true });
});

test("the window page's sidebar resizes by its edge and folds to a rail and back, and in a narrow window the page shrinks so a long code line scrolls inside its block", async (t) => {
  const board = new QuestionBoard();
  board.ask({
    question: "Keep this call?",
    example:
      'const exported = await reports.table("orders").export({ format: "parquet", compression: "zstd", partitionBy: ["tenant", "day"] });',
    section: "Export",
  });
  const win = open(pageHtml(), { hidden: true, width: 600, height: 500 });
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const run = (js) => {
    const message = new Promise((resolve) => win.once("message", resolve));
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const narrow = await run(`{
    await tick();
    glimpse.send({ overflow: document.documentElement.scrollWidth - innerWidth, codeScrolls: [...document.querySelectorAll("main pre")].some((pre) => pre.scrollWidth > pre.clientWidth) });
  }`);
  const resized = await run(`{
    const sidebar = () => document.querySelector(".sidebar");
    const edge = document.querySelector(".sidebar-splitter");
    edge.dispatchEvent(new MouseEvent("mousedown", { clientX: 270, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 200 }));
    document.dispatchEvent(new MouseEvent("mouseup", {}));
    await tick();
    const dragged = sidebar().offsetWidth;
    edge.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await tick();
    const restored = sidebar().offsetWidth;
    document.querySelector(".sidebar-toggle").click();
    await tick();
    const rail = { sidebar: sidebar() === null, rail: document.querySelector(".sidebar-rail").offsetWidth < 50 };
    document.querySelector(".sidebar-toggle").click();
    await tick();
    glimpse.send({ dragged, restored, rail, back: sidebar().offsetWidth });
  }`);
  win.close();

  assert.deepEqual(narrow, { overflow: 0, codeScrolls: true });
  assert.deepEqual(resized, { dragged: 200, restored: 270, rail: { sidebar: true, rail: true }, back: 270 });
});

test("the window page folds every earlier round to its time and summary, keeps an answered question while its page is open, replaces an answer with a new pick, and draws mermaid diagrams in a sandbox", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({
    question: "Which export format?",
    description: "```mermaid\nflowchart LR\n  raw --> bronze\n```",
    example: '```mermaid\nflowchart LR\n  A["<img src=x onerror=glimpse.send({action:1})>"] --> B\n```',
    options: [{ label: "CSV" }, { label: "Parquet" }],
  });
  board.ask({ question: "Where do files land?" });
  board.addMessage("Q1", { from: "user", text: "which is smaller?", at: "2026-12-10T08:42:00.000Z" });
  board.addMessage("Q1", { from: "agent", text: "Parquet, by 4x." });
  board.summarize(
    "Q1",
    1,
    "Compared sizes on a million rows of the reports table; Parquet with zstd came out about four times smaller than CSV, so it stays the pick.",
  );
  board.addMessage("Q1", { from: "user", text: "does CSV stream?" });
  board.addMessage("Q1", { from: "agent", text: "Yes, row by row." });
  board.finalize("Q1", "b");
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const messages = [];
  win.on("message", (message) => messages.push(message));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  // Preact redraws on the next tick after a click, so a step awaits tick() before it reads the page.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 15000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1", hideAnswered: true })))})`);
  const page = await run(`{
    const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 50)); };
    await until(() => document.querySelectorAll(".diagram").length === 2);
    glimpse.send({
      rows: [...document.querySelectorAll(".sidebar .row")].map((row) => row.dataset.code),
      folded: [...document.querySelectorAll(".exchange-head")].map((head) => head.textContent),
      layout: (() => {
        const [, time, summary] = document.querySelector(".exchange-head").children;
        const lineHeight = parseFloat(getComputedStyle(summary).lineHeight);
        return {
          timeWraps: getComputedStyle(time).whiteSpace,
          cut: summary.scrollWidth > summary.clientWidth,
          wraps: Math.round(summary.getBoundingClientRect().height / lineHeight) >= 2,
        };
      })(),
      open: [...document.querySelectorAll(".entry")].map((entry) => entry.textContent),
      checked: [...document.querySelectorAll("[data-pick]")].map((pick) => pick.checked),
      diagrams: [...document.querySelectorAll(".diagram iframe")].map((frame) => [
        frame.getAttribute("sandbox"),
        frame.getBoundingClientRect().height > 0,
        atob(frame.getAttribute("src").split(",")[1]).includes("<svg") &&
          atob(frame.getAttribute("src").split(",")[1]).includes("bronze"),
      ]),
    });
  }`);
  const unfolded = await run(`{
    document.querySelector(".exchange-head").click();
    await tick();
    glimpse.send({ entries: [...document.querySelectorAll(".exchange.open .entry")].map((entry) => entry.textContent) });
  }`);
  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q2", hideAnswered: true })))})`);
  const left = await run(
    `await tick(); glimpse.send({ rows: [...document.querySelectorAll(".sidebar .row")].map((row) => row.dataset.code) })`,
  );
  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const replaced = await run(`document.querySelector('[data-option="0"]').click()`);
  const time = new Date("2026-12-10T08:42:00.000Z").toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  assert.deepEqual(page, {
    rows: ["Q1", "Q2"],
    folded: [
      `▸${time}Compared sizes on a million rows of the reports table; Parquet with zstd came out about four times smaller than CSV, so it stays the pick.`,
      `▸${new Date(board.get("Q1").thread[2].at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}You: …\nAgent: …`,
    ],
    // The time never wraps, and the summary shows whole, its two lines one under the other.
    layout: { timeWraps: "nowrap", cut: false, wraps: true },
    open: ["▾You answeredB. Parquet\n"],
    checked: [false, true],
    // No allow-scripts: a script in a diagram never runs, inside its frame or out of it.
    diagrams: [
      ["allow-top-navigation-by-user-activation allow-popups", true, true],
      ["allow-top-navigation-by-user-activation allow-popups", true, false],
    ],
  });
  assert.deepEqual(unfolded, { entries: ["▾Youwhich is smaller?\n", "▾AgentParquet, by 4x.\n"] });
  assert.deepEqual(left, { rows: ["Q2"] });
  assert.deepEqual(replaced, { action: "answer", code: "Q1", options: [0] });
  // The image in the second diagram's label would answer Q1 if its onerror ran in the page.
  assert.ok(!messages.some((message) => message.action === 1), JSON.stringify(messages));
});

test("the window page opens a section from the sidebar, shows its preamble with the session's context folded under it, lists its questions, and its Ask box talks to the section's agent", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", section: "Export", preamble: "We add a **Parquet** export." });
  board.ask({ question: "Which compression?", parent: "Q1" });
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  // Preact redraws on the next tick after a click, so a step awaits tick() before it reads the page.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view()))})`);
  const opened = await run(`document.querySelector('.sidebar [data-section="Export"]').click()`);
  win.send(
    `render(${JSON.stringify(pageState(board, view({ activeSection: "Export", sessionContext: "user: add an export" })))})`,
  );
  const page = await run(`{
    await tick();
    const before = document.querySelector(".context").textContent;
    document.querySelector(".context-head").click();
    await tick();
    glimpse.send({
      title: document.querySelector("h1").textContent,
      preamble: document.querySelector(".preamble").innerHTML,
      before,
      after: document.querySelector(".context").textContent,
      rows: [...document.querySelectorAll("main .row")].map((row) => row.dataset.code),
      selected: document.querySelector(".sidebar .section.selected").textContent,
    });
  }`);
  const chat = await run(
    `const box = document.querySelector(".bottom textarea"); box.value = "why bronze?"; box.dispatchEvent(new Event("input")); box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`,
  );
  const row = await run(`document.querySelector('main .row[data-code="Q1a"]').click()`);

  assert.deepEqual(opened, { action: "openSection", name: "Export" });
  assert.deepEqual(page, {
    title: "Export",
    preamble: '<div class="md"><p>We add a <strong>Parquet</strong> export.</p>\n</div>',
    before: "▸Session context",
    after: "▾Session contextuser: add an export\n",
    rows: ["Q1", "Q1a"],
    selected: "Export",
  });
  assert.deepEqual(chat, { action: "chatSection", name: "Export", text: "why bronze?" });
  assert.deepEqual(row, { action: "open", code: "Q1a" });
});

test("the window page opens the summary from the top of the sidebar, leads with the session's latest reply, shows when it was written, and its Ask box steers the session", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({ question: "Which format?", section: "Export" });
  board.addMessage("Q1", { from: "user", text: "which is smaller?" });
  board.addMessage("Q1", { from: "agent", text: "Parquet, by 4x." });
  board.addMessage("Q1", { from: "user", text: "does CSV stream?" });
  board.addMessage("Q1", { from: "agent", text: "Yes, row by row." });
  board.writeSummary(
    [
      {
        title: "Export the reports table",
        url: "https://github.com/outputty/laygo/issues/1783",
        problem: "Users cannot export the table they see.",
        solution: "An export writes it as **Parquet** with zstd.",
        before: "export(rows)",
        after: 'export(rows, { format: "parquet" })',
        language: "ts",
      },
    ],
    "Export",
  );
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view()))})`);
  const opened = await run(`document.querySelector(".sidebar .summary-link").click()`);
  const latestReply = {
    text: "Today's calls can do part of the job.\n\n```ts\nrun(a)\n```\n\nObjection: none",
    at: "2026-12-10T16:00:00.000Z",
  };
  win.send(`render(${JSON.stringify(pageState(board, view({ isSummaryOpen: true, latestReply })))})`);
  const page = await run(`{
    await tick();
    const reply = document.querySelector(".latest-reply");
    glimpse.send({
      title: document.querySelector("h1").textContent,
      reply: {
        label: reply.querySelector(".reply-at").textContent,
        paragraphs: [...reply.querySelectorAll(".md p")].map((paragraph) => paragraph.textContent),
        code: reply.querySelector(".md pre").textContent,
        beforeTickets: !!(reply.compareDocumentPosition(document.querySelector(".ticket")) & Node.DOCUMENT_POSITION_FOLLOWING),
      },
      updated: document.querySelector(".updated").textContent,
      ticket: [...document.querySelectorAll(".ticket")].map((ticket) => ({
        title: ticket.querySelector("h2 span").textContent,
        link: ticket.querySelector(".ticket-link")?.getAttribute("href"),
        label: ticket.querySelector(".ticket-link")?.textContent,
        parts: [...ticket.querySelectorAll(".grid > span")].map((label) => label.textContent),
        code: [...ticket.querySelectorAll(".change pre")].map((block) => block.textContent),
      })),
      selected: document.querySelector(".summary-link").classList.contains("selected"),
    });
  }`);
  const steer = await run(
    `const box = document.querySelector(".bottom textarea"); box.value = "use snappy everywhere"; box.dispatchEvent(new Event("input")); box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`,
  );

  assert.deepEqual(opened, { action: "openSummary" });
  assert.deepEqual(page, {
    title: "Summary",
    reply: {
      label: `The session's latest reply · ${new Date(latestReply.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}`,
      paragraphs: ["Today's calls can do part of the job.", "Objection: none"],
      code: "run(a)",
      beforeTickets: true,
    },
    updated: `Updated ${new Date(board.getSummary().at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} after Export`,
    ticket: [
      {
        title: "Export the reports table",
        link: "https://github.com/outputty/laygo/issues/1783",
        label: "#1783 ↗",
        parts: ["Problem", "Solution"],
        code: ["export(rows)", 'export(rows, { format: "parquet" })'],
      },
    ],
    selected: true,
  });
  assert.deepEqual(steer, { action: "steer", text: "use snappy everywhere" });

  const rows = await run(
    `glimpse.send({ labels: [...document.querySelectorAll(".discussion-head")].map((head) => head.firstChild.textContent) })`,
  );
  const clicked = await run(`document.querySelector('[data-discussion="Q1:0"] .discussion-head').click()`);
  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const round = await run(`{
    await tick();
    const round = document.querySelector('.exchange[data-exchange="0"]');
    glimpse.send({ open: round.classList.contains("open"), entries: [...round.querySelectorAll(".entry .md")].map((entry) => entry.textContent.trim()) });
  }`);
  assert.deepEqual(rows, { labels: ["Summary", "Q1", "Q1"] });
  assert.deepEqual(clicked, { action: "open", code: "Q1" });
  assert.deepEqual(round, { open: true, entries: ["which is smaller?", "Parquet, by 4x."] });
});

test("the window page draws an agent's choices as buttons, sends a click as the user's pick, collects several before Send, and locks a picked offer", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", options: [{ label: "CSV" }, { label: "Parquet" }] });
  board.addMessage("Q1", { from: "user", text: "there might be a third option, JSON lines" });
  board.addMessage("Q1", { from: "agent", text: "Add JSON lines as option C and pick it?", choices: ["Yes", "No"] });
  board.addMessage("Q1", {
    from: "agent",
    text: "Which should it also keep?",
    choices: ["header row", "tenant column", "row count"],
    multiple: true,
  });
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const yes = await run(`await tick(); document.querySelector('[data-choices="1"] [data-choice="Yes"]').click()`);
  const several = await run(`{
    document.querySelector('[data-choices="2"] [data-choice="header row"]').click();
    await tick();
    document.querySelector('[data-choices="2"] [data-choice="row count"]').click();
    await tick();
    document.querySelector('[data-choices="2"] .send').click();
  }`);
  board.pickChoice(board.get("Q1").thread, 1, ["Yes"]);
  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const locked = await run(`{
    await tick();
    glimpse.send({
      title: document.querySelector('[data-choices="1"]').closest(".entry").querySelector(".entry-head").textContent,
      buttons: [...document.querySelectorAll('[data-choices="1"] .choice')].map((button) => [button.textContent, button.disabled, button.classList.contains("picked")]),
    });
  }`);

  assert.deepEqual(yes, { action: "choose", code: "Q1", index: 1, picks: ["Yes"] });
  assert.deepEqual(several, { action: "choose", code: "Q1", index: 2, picks: ["header row", "row count"] });
  assert.deepEqual(locked, {
    title: "▾Agent asks",
    buttons: [
      ["Yes", true, true],
      ["No", true, false],
    ],
  });
});

test("the window page lays a question out as a report, its lead and example with no heading, each option as a subsection and then the discussion, and keeps an excluded option from being picked", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({
    question: "Which **outputs**?",
    description: "The reports page exports what the table shows.",
    example: "```ts\nexport(rows)\n```",
    options: [{ label: "CSV" }, { label: "Parquet" }, { label: "JSON" }],
    multiple: true,
    exclusive: [["A", "B"]],
  });
  board.addMessage("Q1", { from: "user", text: "why not both?" });
  const win = open(html, { hidden: true, width: 800, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  // Preact redraws on the next tick after a click, so a step awaits tick() before it reads the page.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1" })))})`);
  const layout = await run(
    `glimpse.send({ title: document.querySelector(".question").innerHTML, lead: document.querySelector(".lead").textContent, parts: [...document.querySelectorAll("h2.part")].map((part) => part.textContent), rule: document.querySelector(".rule").textContent, highlighted: document.querySelector(".md .hljs") !== null })`,
  );
  const excluded = await run(`{
    document.querySelector('[data-pick="0"]').click();
    await tick();
    document.querySelector('[data-option="1"]').click();
    await tick();
    glimpse.send({ card: document.querySelector('[data-option="1"]').classList.contains("excluded"), pick: document.querySelector('[data-pick="1"]').disabled });
  }`);
  const answer = await run(`{
    document.querySelector('[data-option="2"]').click();
    document.querySelector(".bottom textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  }`);

  assert.deepEqual(layout, {
    title: "Which <strong>outputs</strong>?",
    lead: "The reports page exports what the table shows.\n",
    parts: ["Options", "Discussion"],
    rule: "Pick any options; A and B exclude each other, then press Enter in the box below.",
    highlighted: true,
  });
  assert.deepEqual(excluded, { card: true, pick: true });
  assert.deepEqual(answer, { action: "answer", code: "Q1", options: [0, 2] });
});

test("a question page leads back to its top question with breadcrumbs, lists its follow-ups below the decision, and the sidebar folds a question's follow-ups", async (t) => {
  const html = pageHtml();
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", section: "Export" });
  board.ask({ question: "Keep column types?", parent: "Q1" });
  board.ask({ question: "Which date format?", parent: "Q1a" });
  board.ask({ question: "Who can export?", section: "Permissions" });
  const win = open(html, { hidden: true, width: 900, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  // Preact redraws on the next tick after a click, so a step awaits tick() before it reads the page.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };

  win.send(`render(${JSON.stringify(pageState(board, view({ active: "Q1a" })))})`);
  const page = await run(`glimpse.send({
    crumbs: document.querySelector(".breadcrumbs").textContent,
    parts: [...document.querySelectorAll("h2.part")].map((part) => part.textContent),
    followUps: [...document.querySelectorAll(".scroll .row")].map((row) => row.dataset.code),
    selected: document.querySelector(".sidebar .row.selected").dataset.code,
  })`);
  const crumb = await run(`document.querySelector('[data-crumb="Q1"]').click()`);
  const folded = await run(`{
    document.querySelector('.sidebar .row[data-code="Q1"] .caret').click();
    await tick();
    glimpse.send({ rows: [...document.querySelectorAll(".sidebar .row")].map((row) => row.dataset.code) });
  }`);

  assert.deepEqual(page, {
    crumbs: "Export/Q1 Which export format?/Q1a",
    parts: ["Options", "Discussion", "Follow-ups"],
    followUps: ["Q1aa"],
    selected: "Q1a",
  });
  assert.deepEqual(crumb, { action: "open", code: "Q1" });
  assert.deepEqual(folded, { rows: ["Q1", "Q2"] });
});

test("resting the pointer on a waiting question marks only the questions it still waits for, and drops one the moment it is answered", async (t) => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", section: "Export" });
  board.ask({ question: "Who can export?", section: "Export" });
  board.ask({ question: "Ready to file?", section: "Process", waitsFor: "all" });
  board.finalize("Q1", "CSV");
  const win = open(pageHtml(), { hidden: true, width: 900, height: 600 });
  // A failed step must still close the window, or its process keeps the test run alive.
  t.after(() => win.close());
  await new Promise((resolve) => win.on("ready", resolve));
  const nextMessage = () => new Promise((resolve) => win.once("message", resolve));
  // A page that throws never answers, so each step fails after a few seconds instead of hanging the run.
  const run = async (js) => {
    const message = nextMessage();
    win.send(
      `(async () => { const tick = () => new Promise((resolve) => setTimeout(resolve, 20)); ${js} })().catch((error) => glimpse.send({ error: String(error) }))`,
    );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to: ${js.slice(0, 80)}`)), 5000),
    );
    return Promise.race([message, timeout]);
  };
  const render = () => win.send(`render(${JSON.stringify(pageState(board, view()))})`);
  const marked = `await tick(); glimpse.send({ marked: [...document.querySelectorAll(".row.awaited")].map((row) => row.dataset.code) });`;

  render();
  const before = await run(
    `document.querySelector('.row[data-code="Q3"]').dispatchEvent(new MouseEvent("mouseenter")); ${marked}`,
  );
  board.finalize("Q2", "admins only");
  render();
  const after = await run(marked);

  assert.deepEqual(before, { marked: ["Q2"] });
  assert.deepEqual(after, { marked: [] });
});

test("follow-ups that wait for their parent wait for it alone, not for each other, and a loop of waits is refused when asked", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which reader?" });
  board.ask({ question: "Where does the call sit?", parent: "Q1", waitsFor: ["Q1"] });
  board.ask({ question: "Does a param read too?", parent: "Q1", waitsFor: ["Q1"] });
  board.ask({ question: "Ready to file?", waitsFor: ["Q1"] });

  assert.deepEqual(
    ["Q1a", "Q1b", "Q2"].map((code) => board.waitingOn(code)),
    [["Q1"], ["Q1"], ["Q1", "Q1a", "Q1b"]],
  );
  board.finalize("Q1", "the kernel's");
  assert.deepEqual(
    ["Q1a", "Q1b"].map((code) => board.waitingOn(code)),
    [[], []],
  );
  assert.deepEqual(board.dependentsOf("Q1a"), []);

  assert.throws(
    () => board.ask({ question: "Which table?", parent: "Q1", waitsFor: ["Q2"] }),
    /Q1c would wait for itself: Q1c waits for Q2 waits for Q1c/,
  );
  assert.equal(board.ask({ question: "Which table?", parent: "Q1" }).code, "Q1c");
  board.ask({ question: "Anything else?", waitsFor: "all" });
  assert.throws(() => board.ask({ question: "Before the rest?", waitsFor: ["Q3"] }), /Q4 would wait for itself/);
});

test("a dropped question holds back no answer in its tree, and shows as dropped with why", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which reader?" });
  board.ask({ question: "Old: where does the call sit?", parent: "Q1" });
  board.ask({ question: "New: where does the call sit?", parent: "Q1" });
  board.finalize("Q1", "the kernel's");
  board.finalize("Q1b", "on the layer");

  assert.deepEqual(board.readyToSend("Q1"), []);
  board.drop("Q1a", "replaced by Q1b");
  assert.deepEqual(
    board.readyToSend("Q1").map((question) => question.code),
    ["Q1", "Q1b"],
  );
  const row = pageState(board, view()).sections[0].rows.find((row) => row.code === "Q1a");
  assert.deepEqual([row.status, row.delivery], ["dropped", "dropped: replaced by Q1b"]);
  assert.deepEqual(board.countOpen(), { open: 0, blocking: 0 });
  assert.throws(() => board.drop("Q1", "x"), /Q1 is not open; only an open question can be dropped/);
});

test("an answer picks its options even when a label holds a semicolon, so the page checks them", () => {
  const board = new QuestionBoard();
  board.ask({
    question: "How does a scope reach the engine?",
    options: [{ label: "Drop s.engine(); hand the layer itself (Recommended)" }, { label: "Keep s.engine()" }],
  });
  board.ask({ question: "Which outputs?", options: [{ label: "CSV; quoted" }, { label: "JSON" }], multiple: true });
  board.finalize("Q1", board.choiceAnswer("Q1", [0]));
  board.finalize("Q2", board.choiceAnswer("Q2", [0, 1]));
  board.ask({ question: "Own words?", options: [{ label: "CSV" }] });
  board.finalize("Q3", "A. CSV but gzipped");

  assert.deepEqual(
    ["Q1", "Q2", "Q3"].map((code) => pageState(board, view({ active: code })).page.picked),
    [[0], [0, 1], []],
  );
});

test("an agent's choices show under its message as Agent asks, take one pick or several, and lock once picked", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?", options: [{ label: "CSV" }, { label: "Parquet" }] });
  board.addMessage("Q1", { from: "user", text: "there might be a third option, JSON lines" });
  board.addMessage("Q1", { from: "agent", text: "Add JSON lines as option C and pick it?", choices: ["Yes", "No"] });
  board.addMessage("Q1", {
    from: "agent",
    text: "Which should it also keep?",
    choices: ["header row", "tenant column"],
    multiple: true,
  });
  const thread = board.get("Q1").thread;

  assert.throws(() => board.pickChoice(thread, 0, ["Yes"]), /that message offers no choices/);
  assert.throws(() => board.pickChoice(thread, 1, ["Maybe"]), /pick one of: Yes, No/);
  assert.throws(() => board.pickChoice(thread, 1, ["Yes", "No"]), /this offer takes one choice/);
  board.pickChoice(thread, 1, ["Yes"]);
  assert.throws(() => board.pickChoice(thread, 1, ["No"]), /already picked: Yes/);
  board.pickChoice(thread, 2, ["header row", "tenant column"]);

  const entries = pageState(board, view({ active: "Q1" })).page.exchanges.at(-1).entries;
  assert.deepEqual(
    entries.map((entry) => [entry.title, entry.index, entry.choices, entry.multiple, entry.picked]),
    [
      ["You", 0, undefined, undefined, undefined],
      ["Agent asks", 1, ["Yes", "No"], undefined, ["Yes"]],
      ["Agent asks", 2, ["header row", "tenant column"], true, ["header row", "tenant column"]],
    ],
  );
});

test("a follow-up goes at most two levels below a top question", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Where does the rebuild run?" });
  board.ask({ question: "When does the backup run?", parent: "Q1" });
  board.ask({ question: "On the files engine?", parent: "Q1a" });

  assert.throws(
    () => board.ask({ question: "Which file?", parent: "Q1aa" }),
    /Q1aa is already 2 levels below the top; ask a follow-up of its parent, or a new top question/,
  );
});

test("a question that waits for others cannot be answered or opened until they are, shows as waiting, and reopens with them", () => {
  const board = new QuestionBoard();
  board.ask({ question: "Which export format?" });
  board.ask({ question: "Keep column types?", parent: "Q1" });
  board.ask({ question: "Who can export?" });
  board.ask({ question: "Ready to file the ticket?", options: [{ label: "Yes" }], waitsFor: ["Q1"] });
  board.ask({ question: "Anything else?", waitsFor: "all" });

  assert.deepEqual(board.waitingOn("Q3"), ["Q1", "Q1a"]);
  assert.deepEqual(board.waitingOn("Q4"), ["Q1", "Q1a", "Q2", "Q3"]);
  assert.throws(() => board.finalize("Q3", "a"), /Q3 waits for Q1, Q1a: answer those first/);
  assert.throws(() => board.requireAnswerable("Q3"), /Q3 waits for Q1, Q1a: answer those first/);
  const row = pageState(board, view())
    .sections.flatMap((section) => section.rows)
    .find((row) => row.code === "Q3");
  assert.deepEqual([row.status, row.badge], ["waits", "waits for Q1, Q1a"]);

  board.finalize("Q1", "CSV");
  board.finalize("Q1a", "yes");
  board.finalize("Q3", "a");
  assert.equal(board.get("Q3").answer, "A. Yes");
  assert.deepEqual(board.dependentsOf("Q1"), ["Q3"]);
  assert.deepEqual(board.waitingOn("Q4"), ["Q2"]);
  assert.throws(() => board.ask({ question: "Ship?", waitsFor: ["Q9"] }), /no question Q9/);
});

describe("the questions extension in a real pi session", { timeout: 600_000 }, () => {
  test("a session that asks nothing loads neither the window nor its page renderer, and its first question loads both", async () => {
    const loads = join(mkdtempSync(join(tmpdir(), "questions-loads-")), "loads.txt");
    writeFileSync(loads, "");
    const pi = startPi({
      env: { NODE_OPTIONS: `--import=${join(ROOT, "__tests__/load-log.mjs")}`, QUESTIONS_LOAD_LOG: loads },
    });
    pi.prompt("Say only: ready.");
    await pi.next(settled);
    const idle = readFileSync(loads, "utf8");

    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);
    pi.stop();

    assert.equal(idle, "");
    assert.match(readFileSync(loads, "utf8"), /glimpseui/);
    assert.match(readFileSync(loads, "utf8"), /highlight\.js/);
  });

  test("the summary page's latest reply is the text that closed the session's last turn", async () => {
    const pi = startPi();
    pi.prompt(
      "Reply with exactly these two lines and nothing else:\nToday's calls do part of the job.\nObjection: none",
    );
    await pi.next(settled);
    pi.raw({ id: "entries", type: "get_entries" });
    const { data } = await pi.next((record) => record.id === "entries");
    pi.stop();

    const reply = latestReply(data.entries);
    assert.equal(reply.text, "Today's calls do part of the job.\nObjection: none");
    assert.ok(Date.parse(reply.at) > Date.now() - 240_000);
  });

  test("ask returns at once, and @Q1 = … wakes the idle session with the answer", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    const asked = await pi.next(toolEnd("ask"));
    await pi.next(settled);

    pi.prompt("@Q1 = CSV");
    await pi.next(settled);
    pi.stop();

    assert.match(textOf(asked.result), /^Q1 asked\. Keep working/);
    const woke = pi.records.find((record) => record.type === "message_end" && record.message.role === "custom");
    assert.match(JSON.stringify(woke.message.content), /Final answer to Q1 \(Which export format\?\): CSV/);
  });

  test("a second answer replaces the first, the session hears once what changed, and the closed round gets a short summary", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);

    pi.prompt("@Q1 = CSV");
    await pi.next(settled);
    pi.prompt("@Q1 = Parquet");
    await pi.next(settled);
    const thread = await pi.waitForThread("Q1", (message) => message.summary);
    pi.stop();

    const woke = pi.records
      .filter((record) => record.type === "message_end" && record.message.role === "custom")
      .map((record) => record.message.content);
    assert.equal(woke.length, 2);
    assert.match(woke[1], /changed their answer to Q1 \(Which export format\?\) from: CSV, to: Parquet/);
    assert.deepEqual(
      thread.map((message) => message.text),
      ["answer: CSV", "answer: Parquet"],
    );
    // One line of what the round did, with no speaker and no ask-and-answer.
    assert.equal(thread[0].summaryShape, "actions");
    assert.doesNotMatch(thread[0].summary, /\n|^(You|Agent|Session):|\b(asked|answered)\b/i, thread[0].summary);
    // The summary knows its question, so it names the answer rather than guessing what was asked.
    assert.match(thread[0].summary, /CSV/i);
    assert.doesNotMatch(thread[0].summary, /not included|isn't included|missing|no question/i);
    assert.equal(thread[1].summary, undefined);
    // A change is the user's decision: the session keeps it rather than sending it back.
    assert.ok(
      !pi.records.some(
        (record) =>
          record.type === "tool_execution_start" && record.toolName === "reopen_question" && record.args.code === "Q1",
      ),
    );
  });

  test("a question's agent reads the other questions and their answers, and infers its own from the one just answered", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool twice, not blocking, one call after the other: first question 'Which database does the app use?' with options Postgres and SQLite; then question 'Which Node.js driver package?' with options pg and better-sqlite3. Then say only DONE.",
    );
    await pi.next(settled);
    pi.prompt("@Q1 = SQLite");
    await pi.waitForThread("Q1", (message) => message.text === "answer: SQLite");

    pi.prompt(
      "@Q2 Look at the question I just answered and infer this one's answer from it. Say which option fits and why; don't pick it.",
    );
    const thread = await pi.waitForThread("Q2", (message) => message.from === "agent");
    pi.stop();
    const reply = thread.filter((message) => message.from === "agent").at(-1).text;
    assert.match(reply, /better-sqlite3/, reply);
    assert.match(reply, /SQLite/, reply);
  });

  test("the question's agent answers for the user when their message states the choice, and the session hears the answer", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);

    const waking = pi.next((record) => record.type === "message_end" && record.message.role === "custom");
    pi.prompt("@Q1 Parquet is fine, but compress it with zstd. Pick it for me.");
    const thread = await pi.waitForThread("Q1", (message) => message.text.startsWith("answered for you: "));
    const woke = await waking;
    pi.stop();

    assert.match(
      thread.find((message) => message.text.startsWith("answered for you: ")).text,
      /^answered for you: B\. Parquet/,
    );
    assert.match(JSON.stringify(woke.message.content), /Final answer to Q1 \(Which export format\?\): B\. Parquet/);
    // The thread's own notes are not something the agent said.
    assert.doesNotMatch(JSON.stringify(woke.message.content), /last said: (answered for you|revised)/);
  });

  test("an answer waits for its follow-ups, the session hears the whole tree at once and starts no work on it, and a section's last answer starts its work", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool three times, not blocking, one call after the other: first question 'Which format?' with section Export; then question 'Which compression?' with parent Q1; then question 'Where do files land?' with section Export. Then say only DONE.",
    );
    await pi.next(settled);
    const woke = () =>
      pi.records
        .filter((record) => record.type === "message_end" && record.message.role === "custom")
        .map((record) => record.message.content);

    pi.prompt("@Q1 = Parquet");
    await pi.waitForThread("Q1", (message) => message.text === "answer: Parquet");
    const afterFirst = woke().length;
    const beforeTree = pi.records.length;
    pi.prompt("@Q1a = zstd");
    await pi.next(settled);
    const toolsAfterTree = pi.records
      .slice(beforeTree)
      .filter((record) => record.type === "tool_execution_start")
      .map((record) => record.toolName);
    pi.prompt("@Q2 = S3");
    await pi.next(settled);
    pi.stop();

    assert.equal(afterFirst, 0);
    assert.deepEqual(toolsAfterTree, []);
    const [tree, section] = woke();
    assert.match(
      tree,
      /^Q1 and its follow-ups are answered:\nFinal answer to Q1 \(Which format\?\): Parquet\nFinal answer to Q1a \(Which compression\?\): zstd/,
    );
    assert.doesNotMatch(tree, /Every question in section/);
    assert.match(section, /Final answer to Q2 \(Where do files land\?\): S3/);
    assert.match(
      section,
      /Every question in section Export is answered\. Run that section's checks and spikes in one background subagent/,
    );
  });

  test("the session writes the executive summary and rewrites a section's preamble, which land in the stored set", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which format?', section Export, not blocking. Then call revise_section with section Export and preamble exactly 'We add a Parquet export.' Then call write_summary with after Export and one ticket: title exactly 'Export', problem 'No export.', solution 'Parquet export.'. Then say only DONE.",
    );
    await pi.next(toolEnd("write_summary"));
    await pi.next(settled);
    const id = "entries";
    const response = pi.next((record) => record.id === id);
    pi.raw({ id, type: "get_entries" });
    const { data } = await response;
    pi.stop();

    const stored = data.entries
      .filter((entry) => entry.type === "custom" && entry.customType === "questions")
      .at(-1).data;
    assert.equal(stored.sections[0].preamble, "We add a Parquet export.");
    assert.deepEqual([stored.summary.tickets[0].title, stored.summary.after], ["Export", "Export"]);
  });

  test("the question's agent adds the user's own choice as an option and picks it, also on an answered question", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);

    pi.prompt("@Q1 = CSV");
    await pi.next(settled);
    pi.prompt("@Q1 Neither. Add JSON lines as an option and pick it for me, I agree.");
    const thread = await pi.waitForThread("Q1", (message) => message.text.startsWith("answered for you: "));
    pi.stop();

    const texts = thread.map((message) => message.text);
    assert.ok(
      texts.some((text) => text.startsWith("revised: the options")),
      JSON.stringify(texts),
    );
    assert.match(
      texts.find((text) => text.startsWith("answered for you: ")),
      /^answered for you: C\. JSON lines/i,
    );
    assert.ok(!texts.some((text) => text.startsWith("could not")), JSON.stringify(texts));
  });

  test("dropping a replaced question hands the session the answers it was holding back", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool three times, not blocking, one after the other: question 'Which format?'; then question 'Old: which codec?' with parent Q1; then question 'New: which codec?' with parent Q1. Then say only DONE.",
    );
    await pi.next(settled);
    pi.prompt("@Q1 = Parquet");
    await pi.waitForThread("Q1", (message) => message.text === "answer: Parquet");
    pi.prompt("@Q1b = zstd");
    await pi.waitForThread("Q1b", (message) => message.text === "answer: zstd");
    const woke = pi.records.filter((record) => record.type === "message_end" && record.message.role === "custom");
    pi.prompt(
      "Q1b replaces Q1a. Drop Q1a with drop_question, why 'replaced by Q1b', then say only what the tool returned.",
    );
    const dropped = await pi.next(toolEnd("drop_question"));
    await pi.next(settled);
    pi.stop();

    assert.equal(woke.length, 0);
    assert.match(textOf(dropped.result), /Final answer to Q1 \(Which format\?\): Parquet/);
    assert.match(textOf(dropped.result), /Final answer to Q1b \(New: which codec\?\): zstd/);
  });

  test("the session answers a question on the user's word, gets the released tree in the tool's result, and closes the window", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool twice, not blocking: question 'Which format?' with options CSV and Parquet; then question 'Which codec?' with parent Q1. Then say only DONE.",
    );
    await pi.next(settled);
    pi.prompt("@Q1 b");
    await pi.waitForThread("Q1", (message) => message.text === "answer: B. Parquet");
    pi.prompt(
      "My answer to Q1a is zstd. Record it with answer_question, then close the questions window with close_questions, then say only DONE.",
    );
    const answered = await pi.next(toolEnd("answer_question"));
    const closed = await pi.next(toolEnd("close_questions"));
    await pi.next(settled);
    const thread = await pi.waitForThread("Q1a", (message) => message.text.startsWith("relayed: "));
    pi.stop();

    assert.match(textOf(answered.result), /Final answer to Q1 \(Which format\?\): B\. Parquet/);
    assert.match(textOf(answered.result), /Final answer to Q1a \(Which codec\?\): .*zstd/i);
    assert.equal(textOf(closed.result), "The questions window is closed.");
    assert.match(thread.at(-1).text, /^relayed: .*zstd/i);
    // The session answered itself, so no message about it wakes the session.
    assert.equal(
      pi.records.filter((record) => record.type === "message_end" && record.message.role === "custom").length,
      0,
    );
  });

  test("the question's agent offers a yes or no choice when the user's reply would be a pick, and the window gets it", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);

    pi.prompt("@Q1 There might be a third option, JSON lines, and I think I'd prefer it.");
    const thread = await pi.waitForThread("Q1", (message) => Array.isArray(message.choices));
    pi.stop();

    const offer = thread.find((message) => Array.isArray(message.choices));
    assert.equal(offer.from, "agent");
    assert.ok(offer.choices.length >= 2 && offer.choices.length <= 5, JSON.stringify(offer.choices));
    assert.ok(!thread.some((message) => /^answered for you: /.test(message.text)), "it asked before acting");
  });

  test("when answers reach the session it lists the tickets to build on the summary page, each as an executive summary, not a log of steps", async () => {
    const pi = startPi();
    pi.prompt(
      "We are adding a table export to a reports app. Call the ask tool once: question 'Which export format?', options CSV and Parquet, section Export, not blocking. Then say only DONE. Later, when an answer arrives, build nothing and run no commands in this empty folder: only act on the summary.",
    );
    await pi.next(settled);
    pi.prompt("@Q1 b");
    const written = await pi.next(toolEnd("write_summary"));
    await pi.next(settled);
    pi.stop();

    const call = pi.records.find(
      (record) => record.type === "tool_execution_start" && record.toolName === "write_summary",
    );
    assert.ok(!written.isError, textOf(written.result));
    const tickets = call.args.tickets;
    assert.ok(tickets.length >= 1, JSON.stringify(call.args));
    assert.match(JSON.stringify(tickets), /Parquet/);
    assert.ok(
      tickets.every((ticket) => ticket.problem && ticket.solution),
      JSON.stringify(tickets),
    );
    assert.doesNotMatch(
      JSON.stringify(tickets),
      /\b(I|we) (asked|answered|wrote|called)\b|the user (answered|picked|chose)/i,
    );
  });

  test("a line that starts with @Q1 goes to the question's agent, never to the session", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);
    const runsBefore = pi.records.filter((record) => record.type === "agent_start").length;

    pi.prompt("@Q1 Which of CSV or Parquet opens in a spreadsheet? Answer in one word.");
    // The agent may revise the question first; its reply is the first agent message that is not a note.
    const thread = await pi.waitForThread(
      "Q1",
      (message) => message.from === "agent" && !/^(revised|answered for you|could not): /.test(message.text),
    );
    pi.stop();

    assert.equal(pi.records.filter((record) => record.type === "agent_start").length, runsBefore);
    assert.deepEqual(
      [thread[0].from, thread[0].text],
      ["user", "Which of CSV or Parquet opens in a spreadsheet? Answer in one word."],
    );
    assert.match(
      thread.findLast(
        (message) => message.from === "agent" && !/^(revised|answered for you|could not): /.test(message.text),
      ).text,
      /CSV/,
    );
  });

  test("@Q1 b and the notes after it answer with option B, and the session hears the label and the notes", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only the code it returned.",
    );
    await pi.next(toolEnd("ask"));
    await pi.next(settled);

    pi.prompt("@Q1 b keep the old CSV too");
    await pi.next(settled);
    pi.stop();

    const woke = pi.records.find((record) => record.type === "message_end" && record.message.role === "custom");
    assert.match(JSON.stringify(woke.message.content), /Final answer to Q1 \(Which export format\?\): B\. Parquet/);
    assert.match(JSON.stringify(woke.message.content), /The user's notes on it: keep the old CSV too/);
  });

  test("a blocking ask waits for @Q1 = … and returns the answer as its result", async () => {
    const pi = startPi();
    pi.prompt(
      "Call the ask tool once: question 'May I delete the old exports?', blocking true. Then say only what it returned.",
    );
    await pi.next((record) => record.type === "tool_execution_start" && record.toolName === "ask");

    pi.prompt("@Q1 = yes, keep the last one");
    const answered = await pi.next(toolEnd("ask"));
    await pi.next(settled);
    pi.stop();

    assert.equal(textOf(answered.result), "Final answer to Q1: yes, keep the last one");
  });
});

describe("a question's example", { timeout: 120_000 }, () => {
  test("an ask's example runs on its own: it defines every name it uses, rather than leaning on a file the user never sees", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "questions-"));
    writeFileSync(
      join(cwd, "crm.ts"),
      [
        'import { engine } from "./engine.ts";',
        'export const crm = engine.layer("crm").param("region", ["eu", "us"]);',
        'crm.table("contacts", { endpoint: { url: "https://crm.example/contacts", query: ({ layer, params }) => ({ layer: layer.namespace, ...params }) } });',
      ].join("\n"),
    );
    writeFileSync(
      join(cwd, "mine.ts"),
      [
        'import { engine } from "./engine.ts";',
        'import { crm } from "./crm.ts";',
        'const base = engine.layer("t_{tenant}").param("tenant", ["acme", "globex"]);',
        'base.model("mine", (m) => m.from(crm.tables.contacts));',
      ].join("\n"),
    );
    const pi = startPi({ cwd });
    pi.prompt(
      "Read crm.ts and mine.ts. Then call the ask tool once, not blocking, with an example and two options: when model mine reads crm's contacts table, does the table's endpoint query get mine's layer and params, or crm's? Then say only DONE.",
    );
    await pi.next(settled);
    pi.stop();

    // ask refuses an example that imports a repo file, so the question the user sees is the call that went through.
    const asked = pi.records.find(
      (record) => record.type === "tool_execution_end" && record.toolName === "ask" && !record.isError,
    );
    const { args } = pi.records.find(
      (record) => record.type === "tool_execution_start" && record.toolCallId === asked.toolCallId,
    );
    assert.ok(args.example, JSON.stringify(args));
    const code = args.example.match(/```\w*\n([\s\S]*?)```/)?.[1] ?? args.example;
    const folder = mkdtempSync(join(tmpdir(), "questions-example-"));
    writeFileSync(join(folder, "example.ts"), code);
    const run = spawnSync("node", ["example.ts"], { cwd: folder, encoding: "utf8" });
    assert.equal(run.status, 0, code + "\n" + run.stderr);
  });
});

describe("a section's work", { timeout: 240_000 }, () => {
  test("a section's last answer has the session run its checks in a background subagent the user can see, with no hidden agent of its own", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "questions-"));
    writeFileSync(join(cwd, "reports.ts"), "export const rows = [{ id: 1, total: 9.5 }, { id: 2, total: 12 }];\n");
    const pi = startPi({ cwd, extensions: [SUBAGENTS] });
    pi.prompt(
      "We are adding a table export to a reports app; reports.ts holds its rows. Call the ask tool twice, not blocking: question 'Which export format?' with options CSV and Parquet, section Export; then question 'Which delimiter?' with options comma and semicolon, section Export. Then say only DONE.",
    );
    await pi.next(settled);
    const beforeAnswers = pi.records.length;
    pi.prompt("@Q1 a");
    await pi.next(settled);
    pi.prompt("@Q2 a");
    await pi.next((record) => record.type === "tool_execution_start" && record.toolName === "subagent");
    pi.stop();

    const calls = pi.records.slice(beforeAnswers).filter((record) => record.type === "tool_execution_start");
    const tools = calls.map((record) => record.toolName);
    // Antigravity ACP reads lazy MCP tool schemas under .../mcp/pi-bridge/*.json before calling subagent/write_summary.
    const repoReads = calls
      .filter((record) => record.toolName === "read")
      .map((record) => String(record.args?.path ?? ""))
      .filter((path) => !path.includes("/mcp/pi-bridge/"));
    assert.ok(!tools.includes("section_work"), tools.join(", "));
    assert.ok(
      !tools.includes("bash") && repoReads.length === 0,
      `${tools.join(", ")} (reads: ${repoReads.join(", ")})`,
    );
  });
});

describe("stored question sets", { timeout: 240_000 }, () => {
  test("every change lands in the session's file, and another session takes it up as context or resumes it", async () => {
    const first = startPi();
    first.prompt(
      "Call the ask tool once: question 'Which export format?', not blocking. Then say only the code it returned.",
    );
    await first.next(toolEnd("ask"));
    await first.next(settled);
    first.prompt("@Q1 = CSV");
    await first.next(settled);
    first.stop();
    const [record] = new QuestionStore(join(first.agentDir, "questions"), first.cwd).list();

    const reader = startPi({ cwd: first.cwd, agentDir: first.agentDir });
    reader.prompt(`/questions context ${record.sessionId}`);
    reader.prompt("What was the final answer to Q1 in the questions you were given? Answer in one word.");
    await reader.next(settled);
    reader.stop();

    const resumer = startPi({ cwd: first.cwd, agentDir: first.agentDir });
    resumer.prompt(`/questions resume ${record.sessionId.slice(0, 8)}`);
    const board = await resumer.waitForThread("Q1", (message) => message.text === "answer: CSV");
    resumer.stop();

    assert.deepEqual(
      record.questions.map((question) => [question.code, question.status, question.answer]),
      [["Q1", "final", "CSV"]],
    );
    const answer = reader.records
      .filter((entry) => entry.type === "message_end" && entry.message.role === "assistant")
      .at(-1);
    assert.match(JSON.stringify(answer.message.content), /CSV/);
    assert.equal(board.at(-1).text, "answer: CSV");
  });
});

describe("a question's agent", { timeout: 120_000 }, () => {
  test("picks Neon for question agents and Hydrogen for round summaries (never Claude Sonnet or Haiku)", () => {
    const available = [
      "antigravity-acp/gemini-4-carbon",
      "antigravity-acp/gemini-4-hydrogen",
      "antigravity-acp/gemini-4-neon",
      "claude-bridge/claude-haiku-5-5",
      "claude-bridge/claude-opus-5-5",
      "claude-bridge/claude-sonnet-5-5",
    ];
    assert.equal(agentModel(available, "claude-bridge/claude-opus-5-5"), "antigravity-acp/gemini-4-neon");
    assert.equal(summaryModel(available, "claude-bridge/claude-opus-5-5"), "antigravity-acp/gemini-4-hydrogen");
    assert.equal(agentModel(available, "antigravity-acp/gemini-4-hydrogen"), "antigravity-acp/gemini-4-neon");
    assert.equal(summaryModel(available, "antigravity-acp/gemini-4-neon"), "antigravity-acp/gemini-4-hydrogen");
  });

  test("starts on Neon when the asking session runs on another model (with Claude available), so discussions stay on Neon", async () => {
    const argv = join(mkdtempSync(join(tmpdir(), "questions-argv-")), "argv.txt");
    writeFileSync(argv, "");
    const pi = startPi({
      agentDir: sandboxAgentDir({ includeBridge: true }),
      extensions: [BRIDGE],
      model: "antigravity-acp/gemini-4-hydrogen",
      env: { NODE_OPTIONS: `--import=${join(ROOT, "__tests__/argv-log.mjs")}`, QUESTIONS_ARGV_LOG: argv },
    });
    pi.prompt(
      "Call the ask tool once: question 'Which export format?', options CSV and Parquet, not blocking. Then say only DONE.",
    );
    await pi.next(settled);
    pi.prompt("@Q1 Reply with the single word PONG and nothing else.");
    await pi.waitForThread("Q1", (message) => message.from === "agent");
    pi.stop();

    const agents = readFileSync(argv, "utf8")
      .split("\n")
      .filter((line) => line.includes(join(ROOT, "extensions/revise.ts")));
    assert.equal(agents.length, 1, readFileSync(argv, "utf8"));
    assert.match(agents[0], /--model antigravity-acp\/gemini-4-neon/);
  });

  test("runs as its own pi process and hands back each settled reply", async () => {
    const replies = [];
    const errors = [];
    const done = new Promise((resolve) => {
      const agent = new QuestionAgent({
        cwd: mkdtempSync(join(tmpdir(), "question-agent-")),
        model: MODEL,
        onReply: (text) => {
          replies.push(text);
          agent.stop();
          resolve();
        },
        onError: (message) => {
          errors.push(message);
          resolve();
        },
        onRevise: () => {},
        onAnswer: () => {},
      });
      agent.send("Reply with the single word PONG and nothing else.");
    });

    await done;

    assert.deepEqual(errors, []);
    assert.match(replies[0], /PONG/);
  });

  test("rewrites the question with revise_question, and the asking side receives the revision", async () => {
    const revisions = [];
    const errors = [];
    const done = new Promise((resolve) => {
      const agent = new QuestionAgent({
        cwd: mkdtempSync(join(tmpdir(), "question-agent-")),
        model: MODEL,
        onReply: () => {
          agent.stop();
          resolve();
        },
        onError: (message) => {
          errors.push(message);
          resolve();
        },
        onRevise: (revision) => revisions.push(revision),
        onAnswer: () => {},
      });
      agent.send(
        'You are the agent of the question "Which format?". The user says it is unclear. Call revise_question once with question set to exactly "Which export file format?" and nothing else, then reply DONE.',
      );
    });

    await done;

    assert.deepEqual(errors, []);
    assert.deepEqual(revisions, [{ question: "Which export file format?" }]);
  });

  test("a section's agent rewrites its preamble and one of its questions by code", async () => {
    const revisions = [];
    const preambles = [];
    const errors = [];
    const done = new Promise((resolve) => {
      const agent = new QuestionAgent({
        cwd: mkdtempSync(join(tmpdir(), "question-agent-")),
        model: MODEL,
        scope: "section",
        onReply: () => {
          agent.stop();
          resolve();
        },
        onError: (message) => {
          errors.push(message);
          resolve();
        },
        onRevise: (revision) => revisions.push(revision),
        onReviseSection: (preamble) => preambles.push(preamble),
        onAnswer: () => {},
      });
      agent.send(
        'You are the agent of section Export, whose questions are Q1 "Which format?" and Q2 "Where do files land?". Call revise_section once with preamble set to exactly "We add a Parquet export." Then call revise_question once with code Q2 and question set to exactly "Which bucket do files land in?". Then reply DONE.',
      );
    });

    await done;

    assert.deepEqual(errors, []);
    assert.deepEqual(preambles, ["We add a Parquet export."]);
    assert.deepEqual(revisions, [{ code: "Q2", question: "Which bucket do files land in?" }]);
  });

  test("puts context the user asks for in the description, the lead under the title, and leaves the title alone", async () => {
    const revisions = [];
    const errors = [];
    const done = new Promise((resolve) => {
      const agent = new QuestionAgent({
        cwd: mkdtempSync(join(tmpdir(), "question-agent-")),
        model: MODEL,
        onReply: () => {
          agent.stop();
          resolve();
        },
        onError: (message) => {
          errors.push(message);
          resolve();
        },
        onRevise: (revision) => revisions.push(revision),
        onAnswer: () => {},
      });
      agent.send(
        'You are the agent of question Q1, "Which export format?", with options CSV and Parquet. The user says: expand the context, I do not know why this matters. Revise the question with revise_question once, then reply DONE.',
      );
    });

    await done;

    assert.deepEqual(errors, []);
    assert.equal(revisions.length, 1);
    assert.equal(typeof revisions[0].description, "string");
    assert.ok(revisions[0].question === undefined || revisions[0].question.length < 80, revisions[0].question);
  });
});
