import { AdapterError } from "./base.js";

export async function* readSseData(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let exhausted = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) { exhausted = true; break; }
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        assertStreamBufferSize(event);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
        boundary = buffer.indexOf("\n\n");
      }
      assertStreamBufferSize(buffer);
    }
  } finally {
    if (!exhausted) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function assertStreamBufferSize(value: string): void {
  if (Buffer.byteLength(value, "utf8") > 1024 * 1024) {
    throw new AdapterError(
      "Inference stream buffer exceeded 1 MiB",
      "stream_buffer_limit",
      false,
    );
  }
}
