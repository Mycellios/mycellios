#!/usr/bin/env node
import { createServer } from "node:http";

const arg = flag => process.argv[process.argv.indexOf(flag) + 1];
const prefix = process.argv.includes("--api-prefix") ? arg("--api-prefix") : "";
createServer((req, res) => {
  if (req.headers.authorization !== "Bearer " + process.env.LLAMA_API_KEY) {
    res.writeHead(401).end();
    return;
  }
  const routes = {
    "/health": { status: "ok" },
    "/props": { total_slots: Number(arg("-np")), default_generation_settings: { n_ctx: Number(arg("-c")) } },
    "/v1/models": { data: [{ id: arg("--alias") }] },
  };
  res.end(JSON.stringify(routes[req.url.slice(prefix.length)]));
}).listen(Number(arg("--port")), arg("--host"));
