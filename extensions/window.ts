import { existsSync, readFileSync } from "node:fs";
import { getNativeHostInfo, open } from "glimpseui";
import type { PageMessage, PageState } from "./page.ts";

/** Opens the window hidden, so a test drives the real page without a window on the user's screen. */
export const WINDOW_ENV = "OUTPUTTY_QUESTIONS_WINDOW";
/** What the window reports back: the user's actions, and its closing. */
export interface WindowEvents {
  onMessage(message: PageMessage): void;
  onClosed(): void;
}

/**
 * Shows a session's questions in a native Glimpse window. The page loads once and each change arrives as JSON
 * through its `render` function, so text the user is typing survives every update.
 *
 * Examples:
 *   const window = new QuestionWindow({ onMessage: handle, onClosed: redraw });
 *   window.show(pageState(board, view)); // opens it, or brings the state up to date
 */
export class QuestionWindow {
  private window?: ReturnType<typeof open>;
  private isReady = false;
  private latest?: PageState;
  private readonly events: WindowEvents;

  constructor(events: WindowEvents) {
    this.events = events;
  }

  /** Tells whether the native Glimpse binary is built, which the window needs. */
  static isAvailable(): boolean {
    return existsSync(getNativeHostInfo().path);
  }

  /** Says how to build the missing native binary. */
  static buildHint(): string {
    return getNativeHostInfo().buildHint;
  }

  /** Tells whether the window is on screen. */
  get isOpen(): boolean {
    return this.window !== undefined;
  }

  /** Opens the window with this state, or brings an open window up to date. */
  show(state: PageState): void {
    this.latest = state;
    if (this.window) return this.push();
    this.isReady = false;
    this.window = open(pageHtml(), {
      width: 960,
      height: 680,
      title: "Questions",
      // A link, such as a filed ticket's, opens in the browser rather than replacing the page.
      openLinks: true,
      hidden: process.env[WINDOW_ENV] === "hidden",
    });
    this.window.on("ready", () => {
      this.isReady = true;
      this.push();
    });
    this.window.on("message", (message: PageMessage) => this.events.onMessage(message));
    this.window.on("closed", () => {
      this.window = undefined;
      this.events.onClosed();
    });
  }

  /** Brings an open window up to date; a closed one stays closed. */
  update(state: PageState): void {
    this.latest = state;
    this.push();
  }

  /** Closes the window, so none outlives its session. */
  close(): void {
    this.window?.close();
    this.window = undefined;
  }

  /** Sends the latest state to the page once it has loaded. */
  private push(): void {
    // Before `ready` the page has no render function yet; the ready handler pushes then.
    if (!this.window || !this.isReady || !this.latest) return;
    this.window.send(`render(${JSON.stringify(this.latest)})`);
  }
}

/**
 * Builds the questions page: the Preact app and its Tailwind CSS, which `pnpm build` bundles from `window/`, inlined
 * into one document, since Glimpse loads the page as a string.
 *
 * Raises:
 *   Error: when the bundles are missing, naming the command that builds them.
 */
export function pageHtml(): string {
  const built = (name: string) => new URL(`./window/${name}`, import.meta.url);
  // A checkout runs the build before its tests and before packing; anything else must run it once by hand.
  if (!existsSync(built("app.built.js")))
    throw new Error("questions window is not built: run pnpm build in the package");
  const script = readFileSync(built("app.built.js"), "utf8").replaceAll("</script", "<\\/script");
  const styles = readFileSync(built("app.built.css"), "utf8");
  return `<!doctype html><html><head><meta charset="utf-8" /><style>${styles}</style></head><body><script>${script}</script></body></html>`;
}
