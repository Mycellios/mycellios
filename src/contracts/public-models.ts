/** Public discovery only. The authenticated catalog decides admission and price at use. */
export type PublicModel = {
  id: string;
  name: string;
  source: "network" | "external";
  kind: "chat" | "image" | "video" | "speech" | "transcription";
  launch: "chat" | "studio" | "api";
  context?: number;
  durations?: number[];
  price: { input: string; output: string; request?: string; maximum: boolean } | { maximumMicrounits: number };
};

export function isFreeModel({ price }: PublicModel): boolean {
  return "maximumMicrounits" in price ? price.maximumMicrounits === 0 :
    [price.input, price.output, price.request ?? "0"].every(value => /^0(?:\.0+)?$/.test(value));
}
