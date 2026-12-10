/**
 * Picks the newest model of one family, such as Haiku or Sonnet: one of the session's provider, else any, else the
 * session's own model. A cheaper family than the session's keeps the side work piqa starts off the session's model.
 *
 * Examples:
 *   newestOfFamily(/sonnet/i, ["claude-bridge/claude-sonnet-5", "claude-bridge/claude-sonnet-5-5"], "claude-bridge/claude-opus-5-5");
 *   // "claude-bridge/claude-sonnet-5-5"
 */
export function newestOfFamily(family: RegExp, available: string[], session: string | undefined): string | undefined {
  const members = available.filter((model) => family.test(model)).sort();
  const provider = session?.split("/")[0];
  const own = members.filter((model) => model.startsWith(provider + "/"));
  return own.at(-1) ?? members.at(-1) ?? session;
}
