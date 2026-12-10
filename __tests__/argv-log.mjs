import { appendFileSync } from "node:fs";

// Preloaded into a test's pi with --import, and inherited by every pi it starts: writes each process's command line
// to the file QUESTIONS_ARGV_LOG names, so a test can tell which model a question's agent was started on.
if (process.env.QUESTIONS_ARGV_LOG) appendFileSync(process.env.QUESTIONS_ARGV_LOG, process.argv.join(" ") + "\n");
