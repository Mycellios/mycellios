import { rankReference, referenceSpecialties } from "../coordinator/artificial-analysis.js";

const [directory, specialty, ...slugs] = process.argv.slice(2);
try {
  if (!directory || !specialty) throw new Error();
  console.log(JSON.stringify({
    attribution: "Artificial Analysis https://artificialanalysis.ai",
    ...rankReference(directory, specialty, slugs),
  }, null, 2));
} catch {
  console.error(`Check the local cache and arguments: <cache-directory> <${referenceSpecialties.join("|")}> <slug> [slug...]`);
  process.exitCode = 1;
}
