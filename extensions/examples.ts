/** An import of a relative path, such as `from "./crm.ts"`, which an example run in an empty folder cannot resolve. */
const RELATIVE_IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']*)["']/m;

/**
 * Refuses an example that imports a relative path: the user reads each example as one file that runs as is in an empty
 * folder, so it pastes in the definitions it uses rather than importing the repo's files.
 *
 * Raises:
 *   Error: naming where the example is and the path it imports, so the session rewrites it.
 *
 * Examples:
 *   assertRunsAlone('import { crm } from "./crm.ts";', "The example"); // throws: The example imports ./crm.ts, …
 */
export function assertRunsAlone(example: string | undefined, where: string): void {
  const path = example?.match(RELATIVE_IMPORT)?.[1];
  // An example with no relative import has nothing an empty folder lacks.
  if (!path) return;
  throw new Error(
    `${where} imports ${path}, which an empty folder does not have: keep the example, and paste in the definitions it uses so it runs as is.`,
  );
}
