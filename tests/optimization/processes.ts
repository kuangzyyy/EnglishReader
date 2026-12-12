import { ps } from "../translation/native";

export async function processTree(pid: number) {
  const result = await ps(
    `$all=@(Get-CimInstance Win32_Process); $ids=@(${pid}); do {$n=$ids.Count; $ids=@($ids+@($all | Where-Object ParentProcessId -in $ids | ForEach-Object ProcessId) | Sort-Object -Unique)} while($ids.Count -gt $n); $p=@(Get-Process -Id $ids -ErrorAction SilentlyContinue); @{workingSet=($p | Measure-Object -Sum WorkingSet64).Sum; privateBytes=($p | Measure-Object -Sum PrivateMemorySize64).Sum; cpuSeconds=($p | Measure-Object -Sum CPU).Sum; handles=($p | Measure-Object -Sum HandleCount).Sum; threads=(@($p | ForEach-Object {$_.Threads})).Count; processes=$p.Count} | ConvertTo-Json -Compress`,
  );
  return JSON.parse(result.stdout) as Record<string, number>;
}
