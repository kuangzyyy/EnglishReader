import { indexBatch } from "./batch";
import type { Batch } from "./batch";

type Request =
  { repeated: string[]; complete: string[]; prefix: string } | { batch: Batch };
let repeated = new Set<string>();
let known = new Set<string>();
let prefix = "";
globalThis.onmessage = ({ data }: MessageEvent<Request>) => {
  if ("repeated" in data) {
    repeated = new Set(data.repeated);
    known = new Set(data.complete);
    prefix = data.prefix;
  } else {
    globalThis.postMessage(indexBatch(data.batch, repeated, known, prefix));
  }
};
