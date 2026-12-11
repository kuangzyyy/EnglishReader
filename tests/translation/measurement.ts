import { setTimeout as delay } from "node:timers/promises";
import { dbQuery, ps } from "./native";

export async function allocatedBytes(db: string) {
  const [[pages]] = await dbQuery<[[number]]>(db, "PRAGMA page_count");
  const [[free]] = await dbQuery<[[number]]>(db, "PRAGMA freelist_count");
  const [[size]] = await dbQuery<[[number]]>(db, "PRAGMA page_size");
  return (pages - free) * size;
}

async function workingSet(pid: number) {
  const { stdout } = await ps(
    `$all=@(Get-CimInstance Win32_Process); $ids=@(${pid}); do {$n=$ids.Count; $ids=@($ids+@($all | Where-Object ParentProcessId -in $ids | ForEach-Object ProcessId) | Sort-Object -Unique)} while($ids.Count -gt $n); (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object -Sum WorkingSet64).Sum`,
  );
  return Number(stdout.trim());
}

export async function sampleWorkingSet(pid: number) {
  const baseline = await workingSet(pid);
  const values = [baseline];
  let running = true;
  const sampler = (async () => {
    while (running) {
      await delay(700);
      if (running) values.push(await workingSet(pid));
    }
  })();
  return async () => {
    running = false;
    await sampler;
    const end = await workingSet(pid);
    return {
      workingSetBaselineBytes: baseline,
      workingSetPeakBytes: Math.max(...values, end),
      workingSetEndBytes: end,
      workingSetSamples: values.length + 1,
    };
  };
}
