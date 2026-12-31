import { updateJson } from "../../src/core/json-store";

const [file, times] = process.argv.slice(2);
await Promise.all(Array.from({ length: Number(times) }, () => updateJson(file!, { n: 0 }, (v) => ({ n: v.n + 1 }))));
