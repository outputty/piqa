/**
 * Picks the newest model of one family, such as Hydrogen or Neon: one of the session's provider, else any, else the
 * session's own model. Keeps the side work piqa starts off Claude and on Hydrogen or Neon.
 *
 * Examples:
 *   newestOfFamily(/neon/i, ["antigravity-acp/gemini-4-neon", "claude-bridge/claude-opus-5-5"], "claude-bridge/claude-opus-5-5");
 *   // "antigravity-acp/gemini-4-neon"
 */
export function newestOfFamily(family: RegExp, available: string[], session: string | undefined): string | undefined {
  const members = available.filter((model) => family.test(model)).sort();
  const provider = session?.split("/")[0];
  const own = members.filter((model) => model.startsWith(provider + "/"));
  return own.at(-1) ?? members.at(-1) ?? session;
}
