import { rankReference } from "../coordinator/artificial-analysis.js";

const [directory, specialty, ...slugs] = process.argv.slice(2);
try {
  if (!directory || !specialty) throw new Error();
  console.log(JSON.stringify(rankReference(directory, specialty, slugs), null, 2));
} catch {
  console.error("Check the local cache and arguments: <cache-directory> <intelligence|coding|agentic> <slug> [slug...]");
  process.exitCode = 1;
}
