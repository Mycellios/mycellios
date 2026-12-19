import { startNode } from "../src/node/standalone-gguf.js";

await startNode(process.argv[2]!, process.argv[3]!, Number(process.argv[4]));
