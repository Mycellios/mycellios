// A single illustrative pass through a twelve-layer model. Times in seconds.
export const nodes = [
  { name: "Laptop", asset: "laptop", city: "New York", first: 1, last: 4, arrival: 6 },
  { name: "GPU", asset: "gpu", city: "Berlin", first: 5, last: 9, arrival: 13 },
  { name: "Phone", asset: "phone", city: "Singapore", first: 10, last: 12, arrival: 20 },
] as const;
export const stops = [0, 3, 24, 30] as const;
export const hops = [3, 10, 17, 23] as const;
export function routeAt(time: number) {
  const index = hops.filter(start => time >= start).length - 1;
  const fraction = Math.min(1, Math.max(0, (time - hops[Math.max(0,index)]!) / 3));
  const node = nodes[index];
  const layers = node ? node.first - 1 + Math.floor((node.last - node.first + 1) *
    Math.min(1, Math.max(0, (time - node.arrival) / (hops[index + 1]! - node.arrival)))) : index < 0 ? 0 : 12;
  return { index, fraction, layers, node };
}
