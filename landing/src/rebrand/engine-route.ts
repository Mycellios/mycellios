// Illustrative partition of https://huggingface.co/Qwen/Qwen3-8B/blob/main/config.json
// Each block has Q/K/V/O projections, three MLP projections and four norms.
const block = 4096 * (2 * 4096 + 2 * 1024 + 3 * 12288) + 2 * (4096 + 128);
const embedding = 151936 * 4096;
export const parametersPerLayer = Math.round(block / 1e6);
// Separate input embeddings and output head, plus final RMSNorm.
export const totalParameters = ((36 * block + 2 * embedding + 4096) / 1e9).toFixed(1);
export const nodes = [
  { name: "Laptop", asset: "laptop", city: "New York", first: 1, last: 10, extra: embedding, arrival: 6 },
  { name: "GPU", asset: "gpu", city: "Berlin", first: 11, last: 30, extra: 0, arrival: 13 },
  { name: "Phone", asset: "phone", city: "Singapore", first: 31, last: 36, extra: embedding + 4096, arrival: 20 },
] as const;
export function nodeParameters(node: typeof nodes[number]) {
  return (((node.last - node.first + 1) * block + node.extra) / 1e9).toFixed(2);
}
export const stops = [0, 3, 24, 30] as const;
export const hops = [3, 10, 17, 23] as const;
export function routeAt(time: number) {
  const index = hops.filter(start => time >= start).length - 1;
  const fraction = Math.min(1, Math.max(0, (time - hops[Math.max(0,index)]!) / 3));
  const node = nodes[index];
  const layers = node ? node.first - 1 + Math.floor((node.last - node.first + 1) *
    Math.min(1, Math.max(0, (time - node.arrival) / (hops[index + 1]! - node.arrival)))) : index < 0 ? 0 : 36;
  return { index, fraction, layers, node };
}
