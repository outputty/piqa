import mermaid from "mermaid";
import { render, type ComponentChildren } from "preact";
import { useEffect, useReducer, useRef } from "preact/hooks";
import type {
  Breadcrumb,
  PageDiscussion,
  PageExchange,
  PageMessage,
  PageMessageEntry,
  PageQuestion,
  PageRow,
  PageSectionPage,
  PageState,
  PageSummaryPage,
  PageTicket,
} from "../page.ts";

declare global {
  interface Window {
    glimpse: { send(message: PageMessage): void };
    render(state: PageState): void;
  }
}

/** One question's work in progress on the page: the options checked and the text in the Ask box. */
interface Draft {
  picks: Set<number>;
  text: string;
}

// What the page itself remembers between pushes from pi: each question's draft, folded rows and history entries, the
// earlier rounds the user unfolded, the waiting question the pointer rests on, and the Ask box's height. Drafts
// survive every update, so a reply landing mid-sentence loses nothing typed.
const ui = {
  drafts: new Map<string, Draft>(),
  folded: new Set<string>(),
  collapsed: new Set<string>(),
  unfoldedRounds: new Set<string>(),
  /** The round a click on the summary's discussion list opened, by its owner and index, scrolled into view once drawn. */
  roundToShow: undefined as string | undefined,
  /** The choices checked so far in an offer that takes several, by its owner and thread index. */
  choicePicks: new Map<string, Set<string>>(),
  /** The waiting question the pointer rests on, whose unanswered questions are marked. */
  hovered: undefined as string | undefined,
  askHeight: 60,
  sidebarWidth: 270,
  isSidebarOpen: true,
};
const SMALLEST_ASK = 38;
const SIDEBAR_WIDTH = 270;
const SMALLEST_SIDEBAR = 180;
// The page keeps at least this much room, so a wide sidebar never squeezes it shut.
const SMALLEST_PAGE = 320;
const STATUS_MARK = { open: "○", blocking: "●", waits: "◌", answered: "✓", dropped: "–" };
const STATUS_TEXT = {
  open: "",
  blocking: "text-warn",
  waits: "text-muted",
  answered: "text-ok",
  dropped: "text-muted",
};
const FROM_BORDER = { user: "border-accent", agent: "border-ok", session: "border-warn" };
const FROM_TEXT = { user: "text-accent", agent: "text-ok", session: "text-warn" };
let refresh = () => {};
let diagrams = 0;

// Sandbox draws each diagram in a sandboxed frame, so HTML in a model-written label shows but no script in it reaches
// the page, where it could answer questions in the user's name.
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "sandbox",
  theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default",
});

const send = (message: PageMessage) => window.glimpse.send(message);
const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");
const stopping = (handler: () => void) => (event: Event) => {
  event.stopPropagation();
  handler();
};

function draftOf(code: string): Draft {
  if (!ui.drafts.has(code)) ui.drafts.set(code, { picks: new Set(), text: "" });
  return ui.drafts.get(code)!;
}

/** Adds a key to a set or takes it out, and redraws: every fold and pick goes through here. */
function toggle<Key>(set: Set<Key>, key: Key): void {
  if (set.has(key)) set.delete(key);
  else set.add(key);
  refresh();
}

// Pi pushes the whole state on every change; Preact turns it into the smallest change to the page.
window.render = (state) => render(<App state={state} />, document.body);

function App({ state }: { state: PageState }) {
  const [, bump] = useReducer((count: number) => count + 1, 0);
  refresh = () => bump(undefined);
  return (
    <>
      {state.error && <div class="mx-3.5 my-2 rounded-md border border-err px-2.5 py-1.5 text-err">{state.error}</div>}
      <div class="flex min-h-0 flex-1">
        {ui.isSidebarOpen ? (
          <aside
            class="sidebar relative flex min-h-0 shrink-0 flex-col border-r border-line bg-panel text-sm"
            // The page keeps SMALLEST_PAGE when the window shrinks after a drag, as it does during one.
            style={{ width: ui.sidebarWidth + "px", maxWidth: `calc(100vw - ${SMALLEST_PAGE}px)` }}
          >
            <Sidebar state={state} />
            <SidebarSplitter />
          </aside>
        ) : (
          <aside class="sidebar-rail flex shrink-0 flex-col items-center border-r border-line bg-panel px-1.5 py-2.5">
            <SidebarToggle />
          </aside>
        )}
        {/* min-w-0 lets the page shrink below its widest line, so a long code line scrolls in its block. */}
        <main class="flex min-w-0 min-h-0 flex-1 flex-col">
          {state.page ? (
            <Page key={state.page.code} question={state.page} />
          ) : state.section ? (
            <SectionPage key={"§" + state.section.name} section={state.section} />
          ) : state.summary ? (
            <SummaryPage summary={state.summary} />
          ) : (
            <div class="scroll flex-1 overflow-auto">
              <p class="measure pt-10 text-muted">Open a question from the sidebar.</p>
            </div>
          )}
        </main>
      </div>
    </>
  );
}

/** Shows HTML that renderMarkdown escaped and filtered on the pi side; no other HTML reaches here. */
function Markdown({ html }: { html: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    for (const block of box.current?.querySelectorAll<HTMLElement>("pre.mermaid:not([data-drawn])") ?? [])
      drawDiagram(block);
  }, [html]);
  return <div ref={box} class="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Replaces a mermaid block's source with its diagram; a source mermaid cannot read stays, with the error under it. */
async function drawDiagram(block: HTMLElement): Promise<void> {
  const source = block.textContent ?? "";
  block.dataset.drawn = "";
  try {
    const { svg } = await mermaid.render("diagram-" + diagrams++, source);
    block.outerHTML = `<div class="diagram">${svg}</div>`;
  } catch (error) {
    block.insertAdjacentHTML("afterend", `<p class="diagram-error text-err text-sm"></p>`);
    block.nextElementSibling!.textContent = "Diagram error: " + (error as Error).message;
  }
}
const Part = ({ title, children }: { title: string; children: ComponentChildren }) => (
  <>
    <h2 class="part mt-9 mb-2.5 border-b border-line pb-1.5 text-2xl font-semibold">{title}</h2>
    {children}
  </>
);
const Caret = ({ open, blank, onClick }: { open: boolean; blank?: boolean; onClick?: (event: Event) => void }) => (
  <span class="caret w-3 shrink-0 cursor-pointer text-muted" onClick={onClick}>
    {blank ? "" : open ? "▾" : "▸"}
  </span>
);

// The sidebar holds every question as a page in a tree under its section, as Notion's does; a follow-up folds under
// its parent, and Hide answered sits at its foot.
function Sidebar({ state }: { state: PageState }) {
  // The rows below a folded question, those deeper than it, stay out of sight until it unfolds.
  const visible = (rows: PageRow[]) => {
    let foldedAt: number | undefined;
    return rows.filter((item) => {
      if (foldedAt !== undefined && item.depth > foldedAt) return false;
      foldedAt = ui.folded.has(item.code) ? item.depth : undefined;
      return true;
    });
  };
  // The questions to mark come from the latest state, so one answered while the pointer rests stops being marked.
  const hovered = state.sections.flatMap((section) => section.rows).find((item) => item.code === ui.hovered);
  const awaited = new Set(hovered?.waitingOn ?? []);
  return (
    <>
      <div class="flex-1 overflow-auto px-2 py-2.5">
        <div class="mb-2 flex items-center gap-1">
          <div
            class={cx(
              "summary-link flex flex-1 cursor-pointer items-baseline gap-1.5 rounded-md px-2 py-0.5 font-semibold hover:bg-line",
              state.isSummaryOpen && "selected bg-line",
            )}
            onClick={() => send({ action: "openSummary" })}
          >
            <span class="w-3 shrink-0 text-accent">★</span>
            <span>Summary</span>
          </div>
          <SidebarToggle />
        </div>
        {state.sections.length === 0 && (
          <p class="text-muted">{state.hideAnswered ? "Every question is answered." : "No questions yet."}</p>
        )}
        {state.sections.map((section) => (
          <>
            <div
              class={cx(
                "section mx-0 mt-3.5 mb-1 cursor-pointer rounded-md px-1.5 text-xs font-semibold tracking-wider text-muted uppercase first:mt-0.5 hover:bg-line hover:text-fg",
                state.activeSection === section.name && "selected bg-line text-fg",
              )}
              data-section={section.name}
              onClick={() => send({ action: "openSection", name: section.name })}
            >
              {section.name}
            </div>
            {visible(section.rows).map((item) => (
              <Row
                key={item.code}
                item={item}
                depth={item.depth}
                active={state.active}
                isAwaited={awaited.has(item.code)}
              />
            ))}
          </>
        ))}
      </div>
      <label class="flex cursor-pointer items-center gap-1.5 border-t border-line px-3.5 py-2 text-[13px] text-muted">
        <input
          type="checkbox"
          id="hide-answered"
          checked={state.hideAnswered}
          onChange={(event) => send({ action: "hideAnswered", hide: event.currentTarget.checked })}
        />
        Hide answered
      </label>
    </>
  );
}

// One question as a line: in the sidebar's tree at its depth, with a caret that folds its follow-ups; on a page,
// among the follow-ups, with its badge. Resting the pointer on one that waits marks the questions it waits for.
function Row({
  item,
  depth,
  active,
  isAwaited,
}: {
  item: PageRow;
  depth?: number;
  active?: string;
  isAwaited?: boolean;
}) {
  const inTree = depth !== undefined;
  const canFold = inTree && item.hasChildren;
  const waits = item.waitingOn.length > 0;
  const mark = () => ((ui.hovered = item.code), refresh());
  const unmark = () => ((ui.hovered = undefined), refresh());
  return (
    <div
      class={cx(
        "row flex items-baseline gap-1.5 rounded-md px-2 py-0.5",
        item.status === "waits" ? "cursor-default text-muted" : "cursor-pointer hover:bg-line",
        active === item.code && "selected bg-line",
        isAwaited && "awaited bg-awaited",
      )}
      title={item.badge}
      data-code={item.code}
      data-status={item.status}
      style={inTree ? { paddingLeft: 6 + depth * 16 + "px" } : undefined}
      // A question that waits for others does not open until they are answered.
      onClick={item.status === "waits" ? undefined : () => send({ action: "open", code: item.code })}
      onMouseEnter={waits ? mark : undefined}
      onMouseLeave={waits ? unmark : undefined}
    >
      <Caret
        open={!ui.folded.has(item.code)}
        blank={!canFold}
        onClick={canFold ? stopping(() => toggle(ui.folded, item.code)) : undefined}
      />
      <span class={cx("w-3 shrink-0", STATUS_TEXT[item.status] || "text-muted")}>{STATUS_MARK[item.status]}</span>
      <span class="font-bold">{item.code}</span>
      <span class={cx("flex-1 truncate", item.isContext && "text-muted")}>{item.question}</span>
      {inTree && item.delivery && (
        <span
          class={cx(
            "delivery shrink-0 text-xs whitespace-nowrap",
            item.delivery.startsWith("sent back") ? "text-warn" : "text-muted",
          )}
          // The sidebar is narrow, so a long reason stays in the tooltip and the question's title keeps its room.
          title={item.delivery}
        >
          {item.delivery.split(":")[0]}
        </span>
      )}
      {item.thinking && <span class="text-muted">…</span>}
      {!inTree && (
        <span class={cx("text-xs whitespace-nowrap", STATUS_TEXT[item.status] || "text-muted")}>{item.badge}</span>
      )}
    </div>
  );
}

// A question is a page that reads like a report: breadcrumbs back to its top question, the title, its lead and its
// example with no heading of their own, then each option as a subsection, the answer, the discussion and the
// follow-ups, with the Ask box below.
function Page({ question }: { question: PageQuestion }) {
  return (
    <>
      <div class="scroll flex-1 overflow-auto">
        <article class="measure pt-10 pb-12">
          <Breadcrumbs question={question} />
          <h1
            class="question mt-1 mb-5 text-[40px] leading-tight font-bold"
            dangerouslySetInnerHTML={{ __html: question.questionHtml }}
          />
          {question.descriptionHtml && (
            <div class="lead mb-6 text-lg text-muted">
              <Markdown html={question.descriptionHtml} />
            </div>
          )}
          {question.exampleHtml && <Markdown html={question.exampleHtml} />}
          <Part title="Options">
            <Options question={question} />
          </Part>
          {question.answer && (
            <Part title="Answer">
              <Answered question={question} />
            </Part>
          )}
          <Part title="Discussion">
            {question.exchanges.length === 0 && <p class="text-muted">No discussion yet: ask its agent below.</p>}
            {question.exchanges.map((exchange, index) => (
              <Exchange
                key={index}
                owner={question.code}
                exchange={exchange}
                index={index}
                isLatest={index === question.exchanges.length - 1}
              />
            ))}
            {question.thinking && <p class="text-muted">agent is thinking…</p>}
          </Part>
          {question.children.length > 0 && (
            <Part title="Follow-ups">
              {question.children.map((child) => (
                <Row key={child.code} item={child} />
              ))}
            </Part>
          )}
        </article>
      </div>
      <QuestionComposer question={question} />
    </>
  );
}

// The executive summary is the page the user steers the whole solution from: the session's summary of the decisions,
// what the user said to steer it, and the Ask box, whose words go to the session itself.
function SummaryPage({ summary }: { summary: PageSummaryPage }) {
  const key = "★summary";
  const submit = () => {
    const text = draftOf(key).text.trim();
    if (!text) return false;
    send({ action: "steer", text });
    return true;
  };
  return (
    <>
      <div class="scroll flex-1 overflow-auto">
        <article class="measure pt-10 pb-12">
          <h1 class="question mt-1 mb-1 text-[40px] leading-tight font-bold">Summary</h1>
          <p class="updated mb-5 text-sm text-muted">
            {summary.at
              ? "Updated " + clock(summary.at) + (summary.after ? " after " + summary.after : "")
              : "The session lists the tickets it will file here, from your answers, as they reach it."}
          </p>
          {summary.reply && (
            <section class="latest-reply mb-8 border-b border-line pb-6">
              <p class="reply-at mb-2 text-sm text-muted">The session's latest reply · {clock(summary.reply.at)}</p>
              <Markdown html={summary.reply.html} />
            </section>
          )}
          {summary.tickets.map((ticket) => (
            <TicketCard key={ticket.title} ticket={ticket} />
          ))}
          {summary.html && <Markdown html={summary.html} />}
          <Part title="Discussion">
            {summary.discussions.length === 0 && (
              <p class="text-muted">
                No discussion yet: ask about a question, or tell the session below what to change across the solution.
              </p>
            )}
            {summary.discussions.map((discussion) => (
              <DiscussionRow key={discussion.label + ":" + discussion.index} discussion={discussion} summaryKey={key} />
            ))}
          </Part>
        </article>
      </div>
      <Composer
        draftKey={key}
        placeholder="Steer the whole solution: the session changes its questions, sections and work · Enter sends"
        submit={submit}
      />
    </>
  );
}

// One ticket as an executive summary: its title and link, the problem, the solution and the end state, then either
// the architecture overview or the code before and after, side by side in reading order.
function TicketCard({ ticket }: { ticket: PageTicket }) {
  const Line = ({ label, html }: { label: string; html?: string }) =>
    html ? (
      <div class="grid grid-cols-[6.5rem_1fr] gap-x-3">
        <span class="pt-1.5 text-sm font-semibold text-muted">{label}</span>
        <Markdown html={html} />
      </div>
    ) : null;
  return (
    <section class="ticket my-6 rounded-lg border border-line p-4" data-ticket={ticket.title}>
      <h2 class="mb-2 flex items-baseline gap-3 text-xl font-semibold">
        <span class="flex-1">{ticket.title}</span>
        {ticket.url ? (
          <a class="ticket-link text-sm font-normal text-accent hover:underline" href={ticket.url}>
            {ticket.label} ↗
          </a>
        ) : (
          <span class="text-sm font-normal text-muted">draft</span>
        )}
      </h2>
      <Line label="Problem" html={ticket.problemHtml} />
      <Line label="Solution" html={ticket.solutionHtml} />
      <Line label="End state" html={ticket.endStateHtml} />
      {ticket.architectureHtml && (
        <div class="architecture mt-3">
          <Markdown html={ticket.architectureHtml} />
        </div>
      )}
      {(ticket.beforeHtml || ticket.afterHtml) && (
        <div class="change mt-3">
          {ticket.beforeHtml && (
            <>
              <div class="text-sm font-semibold text-muted">Before</div>
              <Markdown html={ticket.beforeHtml} />
            </>
          )}
          {ticket.afterHtml && (
            <>
              <div class="mt-2 text-sm font-semibold text-muted">After</div>
              <Markdown html={ticket.afterHtml} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

// A section is a page too: the session's preamble, what the session was doing folded under it, the section's
// questions as the sidebar lists them, and the discussion with the section's agent, with the Ask box below.
function SectionPage({ section }: { section: PageSectionPage }) {
  const key = "§" + section.name;
  const draft = draftOf(key);
  const submit = () => {
    const text = draft.text.trim();
    if (!text) return false;
    send({ action: "chatSection", name: section.name, text });
    return true;
  };
  return (
    <>
      <div class="scroll flex-1 overflow-auto">
        <article class="measure pt-10 pb-12">
          <nav class="breadcrumbs mb-2.5 text-[13px] text-muted">Section</nav>
          <h1 class="question mt-1 mb-5 text-[40px] leading-tight font-bold">{section.name}</h1>
          <div class="lead preamble mb-4 text-lg text-muted">
            {section.preambleHtml ? (
              <Markdown html={section.preambleHtml} />
            ) : (
              <p>No preamble yet: ask the section's agent below to write one.</p>
            )}
          </div>
          {section.contextHtml && (
            <div class="context my-2 text-sm">
              <div
                class="context-head flex cursor-pointer gap-1.5 text-muted select-none hover:text-fg"
                onClick={() => toggle(ui.unfoldedRounds, key + ":context")}
              >
                <Caret open={ui.unfoldedRounds.has(key + ":context")} />
                <span>Session context</span>
              </div>
              {ui.unfoldedRounds.has(key + ":context") && (
                <div class="border-l-3 border-line pl-3">
                  <Markdown html={section.contextHtml} />
                </div>
              )}
            </div>
          )}
          <Part title="Questions">
            {section.rows.map((row) => (
              <Row key={row.code} item={row} />
            ))}
          </Part>
          <Part title="Discussion">
            {section.exchanges.length === 0 && (
              <p class="text-muted">No discussion yet: ask the section's agent below.</p>
            )}
            {section.exchanges.map((exchange, index) => (
              <Exchange
                key={index}
                owner={key}
                exchange={exchange}
                index={index}
                isLatest={index === section.exchanges.length - 1}
              />
            ))}
            {section.thinking && <p class="text-muted">agent is thinking…</p>}
          </Part>
        </article>
      </div>
      <Composer
        draftKey={key}
        placeholder={
          "Ask the " + section.name + " section's agent: expand its context or change its questions · Enter sends"
        }
        submit={submit}
      />
    </>
  );
}

const Breadcrumbs = ({ question }: { question: PageQuestion }) => (
  <nav class="breadcrumbs mb-2.5 flex flex-wrap gap-1.5 text-[13px] text-muted">
    <span>{question.section}</span>
    {question.breadcrumbs.map((ancestor: Breadcrumb) => (
      <>
        <span>/</span>
        <a
          class="max-w-[30ch] cursor-pointer truncate hover:text-fg hover:underline"
          data-crumb={ancestor.code}
          onClick={() => send({ action: "open", code: ancestor.code })}
        >
          {ancestor.code} {ancestor.question}
        </a>
      </>
    ))}
    <span>/</span>
    <span class="font-semibold text-fg">{question.code}</span>
  </nav>
);

const Answered = ({ question }: { question: PageQuestion }) => (
  <div class="my-3 flex items-center gap-3 font-semibold text-ok">
    <span>
      ✓ {question.answer}
      {question.notes ? " · " + question.notes : ""}
    </span>
    <button
      class="rounded-md border border-line px-2.5 py-0.5 text-[13px] font-normal text-muted"
      data-undo={question.code}
      title="Open the question again; the session corrects what depended on the answer"
      onClick={() => send({ action: "undo", code: question.code })}
    >
      Undo answer
    </button>
  </div>
);

// One round of the session's discussions on the summary page, as its question's code, time and summary, like a folded
// round on a question's page. A click opens the round where it was held, unfolded and scrolled into view; a round of
// the summary's own steering unfolds in place.
function DiscussionRow({ discussion, summaryKey }: { discussion: PageDiscussion; summaryKey: string }) {
  const { place, exchange, index } = discussion;
  const owner = "code" in place ? place.code : "section" in place ? "§" + place.section : summaryKey;
  const key = owner + ":" + index;
  const isOpen = "summary" in place && ui.unfoldedRounds.has(key);
  const open = () => {
    if ("summary" in place) return toggle(ui.unfoldedRounds, key);
    ui.unfoldedRounds.add(key);
    ui.roundToShow = key;
    if ("code" in place) return send({ action: "open", code: place.code });
    send({ action: "openSection", name: place.section });
  };
  return (
    <div class={cx("discussion my-1.5", isOpen && "open")} data-discussion={key}>
      <div
        class="discussion-head grid cursor-pointer grid-cols-[max-content_max-content_1fr] items-baseline gap-x-2 text-sm text-muted select-none hover:text-fg"
        onClick={open}
      >
        <span class="font-semibold text-fg">{discussion.label}</span>
        <span class="whitespace-nowrap tabular-nums">{exchange.at ? clock(exchange.at) : ""}</span>
        <span class="whitespace-pre-line">{exchange.summary ?? fallbackSummary(exchange)}</span>
      </div>
      {isOpen && (
        <div class="pl-3">
          {exchange.entries.map((entry, at) => (
            <Entry key={at} owner={owner} entry={entry} index={index + "." + at} />
          ))}
        </div>
      )}
    </div>
  );
}

// Every round but the latest folds to one line, its time and summary, so the page shows the latest exchange first; a
// click unfolds it to its entries.
function Exchange({
  owner,
  exchange,
  index,
  isLatest,
}: {
  owner: string;
  exchange: PageExchange;
  index: number;
  isLatest: boolean;
}) {
  const key = owner + ":" + index;
  const isOpen = isLatest || ui.unfoldedRounds.has(key);
  const round = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A round opened from the summary's discussion list is scrolled into view once, when its page first draws it.
    if (ui.roundToShow !== key) return;
    ui.roundToShow = undefined;
    round.current?.scrollIntoView({ block: "start" });
  });
  const entries = exchange.entries.map((entry, at) => (
    <Entry key={at} owner={owner} entry={entry} index={index + "." + at} />
  ));
  if (isLatest)
    return (
      <div ref={round} data-round={index}>
        {entries}
      </div>
    );
  return (
    <div ref={round} class={cx("exchange my-1.5", isOpen && "open")} data-exchange={index}>
      <div
        class="exchange-head grid cursor-pointer grid-cols-[0.75rem_max-content_1fr] items-baseline gap-x-2 text-sm text-muted select-none hover:text-fg"
        onClick={() => toggle(ui.unfoldedRounds, key)}
      >
        <Caret open={isOpen} />
        <span class="whitespace-nowrap tabular-nums">{exchange.at ? clock(exchange.at) : ""}</span>
        <span class="whitespace-pre-line">{exchange.summary ?? fallbackSummary(exchange)}</span>
      </div>
      {isOpen && <div class="pl-3">{entries}</div>}
    </div>
  );
}

/** Writes an ISO time as the hour, minute and second it was, in the user's own time zone, on a 24-hour clock. */
const clock = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** Names a round whose summary is still being written by who opened it and what it was. */
const fallbackSummary = (exchange: PageExchange) => exchange.entries.map((entry) => entry.title + ": …").join("\n");

// Each entry says who spoke and what it was, and folds to its title line with a click on it.
function Entry({ owner, entry, index }: { owner: string; entry: PageMessageEntry; index: string }) {
  const key = owner + ":" + index;
  const isOpen = !ui.collapsed.has(key);
  return (
    <div
      class={cx("entry my-2.5 border-l-3 py-1 pl-3", FROM_BORDER[entry.from], !isOpen && "collapsed")}
      data-entry={index}
    >
      <div
        class={cx(
          "entry-head flex cursor-pointer gap-1.5 text-xs font-semibold tracking-wide uppercase select-none",
          FROM_TEXT[entry.from],
        )}
        onClick={() => toggle(ui.collapsed, key)}
      >
        <Caret open={isOpen} />
        <span>{entry.title}</span>
      </div>
      {isOpen && <Markdown html={entry.html} />}
      {isOpen && entry.choices && <Choices owner={owner} entry={entry} />}
    </div>
  );
}

// Choices an agent offered under its message: a click on one sends it as the user's reply; when several may be picked,
// checkboxes collect them and Send sends them. A picked offer stays as it was answered and takes no second pick.
function Choices({ owner, entry }: { owner: string; entry: PageMessageEntry }) {
  const key = owner + "#" + entry.index;
  const checked = ui.choicePicks.get(key) ?? new Set<string>();
  const where = owner.startsWith("§") ? { section: owner.slice(1) } : { code: owner };
  const choose = (picks: string[]) => send({ action: "choose", ...where, index: entry.index, picks });
  const isPicked = (choice: string) => (entry.picked ? entry.picked.includes(choice) : checked.has(choice));
  return (
    <div class="choices mt-2 flex flex-wrap items-center gap-2" data-choices={entry.index}>
      {entry.choices!.map((choice) => (
        <button
          class={cx(
            "choice rounded-md border px-3 py-1 text-sm",
            isPicked(choice) ? "picked border-accent bg-accent text-page" : "border-line hover:bg-panel",
            entry.picked && !isPicked(choice) && "opacity-45",
          )}
          disabled={!!entry.picked}
          data-choice={choice}
          onClick={() => {
            if (!entry.multiple) return choose([choice]);
            if (!ui.choicePicks.has(key)) ui.choicePicks.set(key, new Set());
            toggle(ui.choicePicks.get(key)!, choice);
          }}
        >
          {entry.multiple && (isPicked(choice) ? "☑ " : "☐ ")}
          {choice}
        </button>
      ))}
      {entry.multiple && !entry.picked && (
        <button
          class="send rounded-md border border-accent px-3 py-1 text-sm text-accent disabled:opacity-45"
          disabled={checked.size === 0}
          onClick={() => choose(entry.choices!.filter((choice) => checked.has(choice)))}
        >
          Send
        </button>
      )}
    </div>
  );
}

// The option that keeps another from being picked: one in the same exclusive group that is already picked.
function excluder(question: PageQuestion, index: number): number | undefined {
  const group = question.exclusive.find((members) => members.includes(index)) ?? [];
  return [...checkedOptions(question)].find((pick) => pick !== index && group.includes(pick));
}

/**
 * Picks an option: for a question that takes one, the click is the answer, with the Ask box's text as its notes, and a
 * new pick replaces an earlier answer; a question that takes several collects picks until Enter.
 */
function pickOption(question: PageQuestion, index: number): void {
  const draft = draftOf(question.code);
  if (question.multiple) {
    // An answered question starts from its answer, so a change adds to or drops from what was picked.
    if (draft.picks.size === 0) for (const pick of question.picked) draft.picks.add(pick);
    return toggle(draft.picks, index);
  }
  // Picking the option already answered changes nothing.
  if (question.picked.includes(index)) return;
  send({ action: "answer", code: question.code, options: [index], notes: draft.text.trim() || undefined });
  draft.text = "";
  refresh();
}

/** The options shown checked: those being picked, else those the answer picked. */
const checkedOptions = (question: PageQuestion) => {
  const picks = draftOf(question.code).picks;
  return picks.size ? picks : new Set(question.picked);
};

// The options, each a subsection with its details in full, as a report lays out the choices before a decision. An
// open question puts a pick box in each heading; an answered one shows the options as they were.
function Options({ question }: { question: PageQuestion }) {
  const groups = question.exclusive
    .map((group) => group.map((index) => question.options[index].letter).join(" and ") + " exclude each other")
    .join("; ");
  const rule = question.multiple
    ? "Pick any options" + (groups ? "; " + groups : "") + ", then press Enter in the box below."
    : "Click an option to answer; what you typed in the box below goes with it as notes.";
  const checked = checkedOptions(question);
  return (
    <>
      <p class="rule mt-1.5 text-sm text-muted">{rule}</p>
      {question.options.map((option, index) => {
        const isPicked = checked.has(index);
        const blocker = excluder(question, index);
        return (
          <section
            key={index}
            class={cx(
              "option -mx-3 my-3 rounded-md px-3 py-2",
              blocker === undefined && "cursor-pointer hover:bg-panel",
              blocker !== undefined && "excluded opacity-45",
            )}
            data-option={index}
            onClick={(event) => {
              // The whole subsection picks the option, except a link in its details and an option another pick excludes.
              if (blocker !== undefined) return;
              if ((event.target as Element).closest("a")) return;
              pickOption(question, index);
            }}
          >
            <h3 class={cx("flex items-baseline gap-2 text-xl font-semibold", isPicked && "text-accent")}>
              <input
                type={question.multiple ? "checkbox" : "radio"}
                class="cursor-pointer"
                data-pick={index}
                checked={isPicked}
                disabled={blocker !== undefined}
                title={blocker !== undefined ? "Unpick " + question.options[blocker].letter + " first" : undefined}
              />
              <span class="font-bold">{option.letter}.</span> {option.label}
              {blocker !== undefined && (
                <span class="text-[13px] font-normal text-muted">excluded by {question.options[blocker].letter}</span>
              )}
            </h3>
            {option.detail && <p class="my-1 text-muted">{option.detail}</p>}
            {option.detailsHtml && <Markdown html={option.detailsHtml} />}
          </section>
        );
      })}
    </>
  );
}

// One box for everything said about a question: with options checked, Enter answers with them and the text as notes;
// a line starting with = answers in the user's own words; anything else goes to the question's agent.
function QuestionComposer({ question }: { question: PageQuestion }) {
  const draft = draftOf(question.code);
  const submit = () => {
    const text = draft.text.trim();
    if (draft.picks.size)
      send({ action: "answer", code: question.code, options: [...draft.picks], notes: text || undefined });
    else if (text.startsWith("=")) send({ action: "answer", code: question.code, own: text.slice(1).trim() });
    else if (text) send({ action: "chat", code: question.code, text });
    else return false;
    return true;
  };
  const placeholder =
    "Ask " +
    question.code +
    "'s agent, or start with = to answer in your own words · Enter sends" +
    (question.multiple ? ", with the checked options as your answer" : "");
  return <Composer draftKey={question.code} placeholder={placeholder} submit={submit} />;
}

// The Ask box every page ends with: Enter sends what the page's submit takes, Shift+Enter adds a line, and the draft
// survives every update.
function Composer({ draftKey, placeholder, submit }: { draftKey: string; placeholder: string; submit: () => boolean }) {
  const draft = draftOf(draftKey);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (!submit()) return;
    draft.text = "";
    draft.picks.clear();
    refresh();
  };
  return (
    <div class="bottom shrink-0 border-t border-line bg-page">
      <Splitter />
      <div class="measure pt-2 pb-2.5">
        <textarea
          class="block min-h-[38px] w-full resize-none rounded-md border border-line bg-page px-2.5 py-1.5"
          placeholder={placeholder}
          value={draft.text}
          style={{ height: ui.askHeight + "px" }}
          onInput={(event) => (draft.text = event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

// The sidebar's icon button: it folds the sidebar to a rail, and on the rail it brings the sidebar back.
function SidebarToggle() {
  const label = ui.isSidebarOpen ? "Collapse sidebar" : "Expand sidebar";
  return (
    <button
      type="button"
      class="sidebar-toggle shrink-0 cursor-pointer rounded-md p-1 text-muted hover:bg-line hover:text-fg"
      title={label}
      aria-label={label}
      onClick={() => {
        ui.isSidebarOpen = !ui.isSidebarOpen;
        refresh();
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        aria-hidden="true"
      >
        <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
        <line x1="6" y1="2.5" x2="6" y2="13.5" />
      </svg>
    </button>
  );
}

// The sidebar's right edge: dragging it sets the sidebar's width, a double click restores the default.
function SidebarSplitter() {
  const resize = (width: number) => {
    ui.sidebarWidth = Math.max(SMALLEST_SIDEBAR, Math.min(window.innerWidth - SMALLEST_PAGE, width));
    refresh();
  };
  const drag = (start: MouseEvent) => {
    start.preventDefault();
    const from = ui.sidebarWidth - start.clientX;
    const move = (event: MouseEvent) => resize(from + event.clientX);
    const stop = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", stop);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", stop);
  };
  return (
    <div
      class="sidebar-splitter absolute top-0 -right-[4px] bottom-0 z-10 w-[7px] cursor-col-resize hover:bg-line"
      title="Drag to resize · double-click to restore"
      onMouseDown={drag}
      onDblClick={() => resize(SIDEBAR_WIDTH)}
    />
  );
}

// The line between the page and the Ask box: dragging it moves the box's top edge, a double click shrinks it.
function Splitter() {
  const resize = (height: number) => {
    ui.askHeight = Math.max(SMALLEST_ASK, Math.min(window.innerHeight - 120, height));
    refresh();
  };
  const drag = (start: MouseEvent) => {
    start.preventDefault();
    const from = ui.askHeight + start.clientY;
    const move = (event: MouseEvent) => resize(from - event.clientY);
    const stop = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", stop);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", stop);
  };
  return (
    <div
      class="splitter relative -mt-[5px] h-[9px] cursor-row-resize after:absolute after:top-[3px] after:left-1/2 after:-ml-5 after:h-[3px] after:w-10 after:rounded-sm after:bg-line hover:after:bg-muted"
      title="Drag to resize · double-click to shrink"
      onMouseDown={drag}
      onDblClick={() => resize(SMALLEST_ASK)}
    />
  );
}
