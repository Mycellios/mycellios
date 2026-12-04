import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

type Event = { type: string; clip?: Float32Array };

function startCapture() {
  const events: Event[] = [];
  let capture!: { process(inputs: Float32Array[][]): boolean };
  runInNewContext(readFileSync(new URL("./whisper-capture.worklet.js", import.meta.url), "utf8"), {
    AudioWorkletProcessor: class {
      port = { postMessage: (event: Event) => events.push(event) };
    },
    registerProcessor: (_: string, Processor: new () => typeof capture) => {
      capture = new Processor();
    },
  });
  const feed = (milliseconds: number, level: number) => {
    const frame = new Float32Array(128).fill(level);
    for (let frames = 0; frames < milliseconds / 8; frames++) {
      if (!capture.process([[frame]])) break;
    }
  };
  return { events, feed };
}

it("emits disjoint PCM clips before the end and keeps listening across a long breath", () => {
  const { events, feed } = startCapture();
  feed(27000, 0);
  expect(events.some(event => event.type === "clip" || event.type === "end")).toBe(false);
  feed(1200, 0.2);
  feed(160, 0);
  expect(events.filter(event => event.type === "preflight")).toHaveLength(1);
  expect(events.some(event => event.type === "clip")).toBe(false);
  feed(1200, 0);
  expect(events.filter(event => event.type === "speech")).toHaveLength(1);
  expect(events.filter(event => event.type === "clip")).toHaveLength(1);
  expect(events.some(event => event.type === "end")).toBe(false);
  feed(800, -0.2);
  feed(2000, 0);
  const clips = events.flatMap(event => event.clip ? [Array.from(event.clip)] : []);
  expect(clips).toHaveLength(2);
  expect(clips[0]!.filter(sample => sample > 0)).toHaveLength(19200);
  expect(clips[1]!.filter(sample => sample < 0)).toHaveLength(12800);
  expect(clips[1]!.some(sample => sample > 0)).toBe(false);
  expect(events.at(-1)?.type).toBe("end");
});

it("bounds a turn to three clips and does not pay again for silence", () => {
  const { events, feed } = startCapture();
  for (let index = 0; index < 5; index++) {
    feed(1200, 0.15);
    feed(600, 0);
  }
  expect(events.filter(event => event.type === "clip")).toHaveLength(2);
  feed(2000, 0);
  expect(events.filter(event => event.type === "clip")).toHaveLength(3);
  expect(events.at(-1)?.type).toBe("end");

  const short = startCapture();
  short.feed(1200, 0.2);
  short.feed(2000, 0);
  expect(short.events.filter(event => event.type === "clip")).toHaveLength(1);
});
