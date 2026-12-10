import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

// Preloaded into a test's pi with --import: writes each module the window or its page renderer needs, as it resolves,
// to the file QUESTIONS_LOAD_LOG names, so a test can tell what a session loaded.
const log = process.env.QUESTIONS_LOAD_LOG;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (log && /glimpseui|highlight\.js|[\\/]marked[\\/]/.test(resolved.url)) appendFileSync(log, resolved.url + "\n");
    return resolved;
  },
});
