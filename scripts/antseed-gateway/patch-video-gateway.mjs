import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const alias = "/mycellios/video/fal/queue";
const queue = "/fal/v1/video/queue";
const retrieve = "/fal/v1/video/retrieve";
const veniceAlias = "/mycellios/video/venice/queue";
const veniceQueue = "/api/v1/video/queue";
const veniceRetrieve = "/api/v1/video/retrieve";

/** Adapt AntSeed 0.1.268 after applying the existing text reservation overlay. */
export function patchVideoGateway(source, keyId) {
  if (!/^key_[A-Za-z0-9_-]{1,150}$/.test(keyId)) throw new Error("video_gateway_key_id_invalid");
  const replacements = [
    ["    async _handle(req, res) {", `    async _handle(req, res) {
        res.setHeader('x-mycellios-video-cost-contract', 'video-bounded-v1');
        res.setHeader('x-mycellios-venice-video-cost-contract', 'video-bounded-v1');`],
    ["        const route = canonicalizeRoute(method, path);", `        const boundedVideoCreate = method === 'POST' && path === '${alias}';
        const boundedVeniceCreate = method === 'POST' && path === '${veniceAlias}';
        const boundedMediaCreate = boundedVideoCreate || boundedVeniceCreate;
        const upstreamPath = boundedVideoCreate ? '${queue}' : boundedVeniceCreate ? '${veniceQueue}' : path;
        const route = canonicalizeRoute(method, upstreamPath);`],
    ["        const { key, context } = authenticated;", `        const { key, context } = authenticated;
        const mycelliosVideoKey = key.id === ${JSON.stringify(keyId)};
        const approvedVideoCap = firstHeader(req.headers['x-mycellios-max-video-usdc']);
        if (boundedMediaCreate && (!mycelliosVideoKey || !/^[1-9]\\d{0,6}$/.test(approvedVideoCap)
            || Number(approvedVideoCap) > 1000000 || !this._options.accounting.hasBudgets(key, context))) {
            sendError(res, 403, 'permission_error', 'video_budget_required', 'A capped video key and approved maximum are required');
            return;
        }
        if (mycelliosVideoKey && route.paid && !boundedMediaCreate && !['${retrieve}', '${veniceRetrieve}'].includes(route.prefix)) {
            sendError(res, 403, 'permission_error', 'video_scope_required', 'This key is restricted to bounded video jobs');
            return;
        }`],
    ["const requestHoldUsdc = bounded ? deepSeekHoldUsdc(body, bounded, policy.policy) : undefined;",
      `if (boundedMediaCreate && (video?.action !== 'create' || !await this._videoBudgetEnforced())) {
            sendError(res, 503, 'api_error', 'video_budget_unavailable', 'The buyer cannot enforce this video maximum');
            return;
        }
        const requestHoldUsdc = bounded ? deepSeekHoldUsdc(body, bounded, policy.policy) : undefined;`],
    ["remainingUsdc: admission.remainingUsdc,",
      "remainingUsdc: boundedMediaCreate ? Math.min(admission.remainingUsdc ?? 0, Number(approvedVideoCap)) : admission.remainingUsdc,"],
  ];
  for (const [from, to] of replacements) {
    if (source.split(from).length !== 2) throw new Error("video_gateway_source_mismatch: " + from);
    source = source.replace(from, to);
  }
  return source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, keyId] = process.argv.slice(2);
  const source = await readFile(input, "utf8");
  await writeFile(output, patchVideoGateway(source, keyId));
}
