import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import type {
  AnalysisStats,
  PageIndex,
} from "../../src/features/analysis/types";
import type {
  Estimate,
  Job,
  Profile,
} from "../../src/features/translation/api";

const exec = promisify(execFile);
const debugPort = Number(process.env.ENGLISHREADER_TEST_DEBUG_PORT ?? 9226);
const endpoint = `http://127.0.0.1:${debugPort}`;
export const output = resolve("test-results/phase-4");
export const fixtures = resolve(".tmp/phase4");
export const ps = (command: string) =>
  exec("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    command,
  ]);

export async function invoke<T>(
  page: Page,
  command: string,
  args: Record<string, unknown> = {},
) {
  const ipc = await page.evaluate(
    async ([name, payload]) => {
      const windowWithTauri = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(
            name: string,
            payload: Record<string, unknown>,
          ): Promise<unknown>;
        };
      };
      try {
        return {
          ok: true as const,
          value: await windowWithTauri.__TAURI_INTERNALS__.invoke(
            name,
            payload,
          ),
        };
      } catch (error) {
        return { ok: false as const, error };
      }
    },
    [command, args] as const,
  );
  if (!ipc.ok) throw ipc.error;
  return ipc.value as T;
}

export function ai<T>(
  page: Page,
  action: string,
  args?: Record<string, unknown>,
) {
  return invoke<T>(page, "ai_request", { request: { action, ...args } });
}
export async function job(page: Page, id: number) {
  return (await ai<Job[]>(page, "statuses")).find((job) => job.document === id);
}
export function index(page: Page, id: number, start: number, end: number) {
  return invoke<PageIndex>(page, "parse_analysis", {
    request: { action: "export", id, start, end },
  });
}

export async function launch({ resumeTour = false } = {}) {
  await mkdir(output, { recursive: true });
  const child = spawn(
    resolve(
      process.env.ENGLISHREADER_TEST_EXE ??
        "src-tauri/target/release/englishreader.exe",
    ),
    [],
    {
      stdio: "ignore",
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1 --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"`,
      },
    },
  );
  const pid = child.pid!;
  try {
    await expect
      .poll(
        async () => {
          try {
            return (
              (await (await fetch(endpoint + "/json/list")).json()) as {
                url: string;
              }[]
            ).some(({ url }) => /^https?:\/\/tauri\.localhost\//.test(url));
          } catch {
            return false;
          }
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const browser = await chromium.connectOverCDP(endpoint, {
      noDefaults: true,
    });
    const context = browser.contexts()[0]!;
    await context.route(
      /^https?:\/\/(?!tauri\.localhost\/|ipc\.localhost\/)/,
      (route) => route.abort(),
    );
    const page = context.pages()[0]!;
    const library = page.getByRole("heading", {
      name: "本地书架",
      exact: true,
    });
    await expect(
      resumeTour
        ? library.or(page.getByLabel("阅读区域", { exact: true }))
        : library,
    ).toBeVisible();
    await expect
      .poll(async () =>
        Number(
          (await ps(`(Get-Process -Id ${pid}).MainWindowHandle`)).stdout.trim(),
        ),
      )
      .toBeGreaterThan(0);
    const { dataDirectory } = await invoke<{ dataDirectory: string }>(
      page,
      "storage_status",
    );
    const expectedAppId = process.env.ENGLISHREADER_EXPECT_TEST_APP_ID;
    if (expectedAppId && !dataDirectory.endsWith(`\\${expectedAppId}`)) {
      await browser.close();
      throw new Error(
        "The test application did not use its isolated data directory",
      );
    }
    return {
      browser,
      page,
      pid,
      root: dataDirectory,
      db: join(dataDirectory, "database", "englishreader.sqlite3"),
    };
  } catch (error) {
    child.kill();
    throw error;
  }
}

export type App = Awaited<ReturnType<typeof launch>>;
export async function stop(app: App, force = false) {
  if (force) {
    try {
      process.kill(app.pid);
    } catch {
      /* Already closed. */
    }
  }
  if (!force)
    await ps(
      `$p=Get-Process -Id ${app.pid} -ErrorAction SilentlyContinue; if ($p) { [void]$p.CloseMainWindow(); if (!$p.WaitForExit(8000)) { Stop-Process -InputObject $p } }`,
    );
  await app.browser.close().catch(() => {});
  await expect
    .poll(
      () => {
        try {
          process.kill(app.pid, 0);
          return true;
        } catch {
          return false;
        }
      },
      { timeout: 12_000 },
    )
    .toBe(false);
}

export async function dbQuery<T>(
  path: string,
  sql: string,
  params: unknown[] = [],
) {
  const result = await exec("python", [
    "-c",
    "import json, sqlite3, sys; from pathlib import Path; db=sqlite3.connect(Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True); print(json.dumps(db.execute(sys.argv[2],json.loads(sys.argv[3])).fetchall()))",
    path,
    sql,
    JSON.stringify(params),
  ]);
  return JSON.parse(result.stdout) as T;
}

export async function restore(
  app: App,
  previous: Profile,
  previousId: string | undefined,
  testBase: string,
) {
  const current = await ai<{ profile: Profile }>(app.page, "settings");
  if (current.profile.baseUrl !== testBase) return;
  await ai(app.page, "save", {
    profile: current.profile,
    key: null,
    delete: true,
  });
  if (previousId) {
    await ai(app.page, "save", { profile: previous, key: null, delete: false });
    return;
  }
  await stop(app);
  await exec("python", [
    "-c",
    "import json, sqlite3, sys; db=sqlite3.connect(sys.argv[1]); db.execute(\"DELETE FROM app_metadata WHERE key='ai_profile' AND value IN (SELECT id FROM ai_profiles WHERE json_extract(saved,'$.baseUrl')=?)\",(sys.argv[2],)); db.commit()",
    app.db,
    testBase,
  ]);
}

export async function importFiles(app: App, paths: string[], reuse = false) {
  const hashes = await Promise.all(
    paths.map(async (file) =>
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex"),
    ),
  );
  const rows = await dbQuery<[number, string][]>(
    app.db,
    "SELECT id,sha256 FROM documents",
  );
  if (reuse) {
    if (!process.env.ENGLISHREADER_EXPECT_TEST_APP_ID)
      throw new Error("Resuming fixtures requires an isolated test bookcase");
    const known = new Map(rows.map(([id, hash]) => [hash, id]));
    const existing = hashes.map((hash) => known.get(hash));
    if (!existing.every((id) => id !== undefined))
      throw new Error("One or more resumable fixture documents are missing");
    return existing;
  }
  for (const [id, sha] of rows)
    if (hashes.includes(sha)) await invoke(app.page, "delete_document", { id });
  await app.page.goto("http://tauri.localhost/#library");
  await app.page.reload();
  const selection = join(output, "native-files.json");
  await writeFile(selection, JSON.stringify(paths));
  await app.page.getByRole("button", { name: "导入 PDF", exact: true }).click();
  await exec(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/windows/native-picker.ps1"),
      "-AppProcessId",
      String(app.pid),
      "-FileList",
      selection,
    ],
    { timeout: 18_000 },
  );
  const books = new Map<string, number>();
  await expect
    .poll(
      async () => {
        for (const [id, sha] of await dbQuery<[number, string][]>(
          app.db,
          "SELECT id,sha256 FROM documents",
        )) {
          if (hashes.includes(sha)) books.set(sha, id);
        }
        return books.size;
      },
      { timeout: 30_000 },
    )
    .toBe(hashes.length);
  return hashes.map((sha) => books.get(sha)!);
}

export async function indexed(page: Page, id: number, status = "ready") {
  let stats: AnalysisStats | undefined;
  await expect
    .poll(
      async () => {
        stats = (
          await invoke<AnalysisStats[]>(page, "parse_analysis", {
            request: { action: "statuses" },
          })
        ).find((item) => item.id === id);
        return stats?.status;
      },
      { timeout: 110_000 },
    )
    .toBe(status);
  return stats!;
}

export async function enqueue(
  page: Page,
  document: number,
  tokenLimit: number | null = null,
) {
  const quote = await ai<Estimate>(page, "estimate", { document });
  const id = await ai<number>(page, "start", {
    request: {
      document,
      profileId: quote.profileId,
      confirmed: true,
      replace: true,
      tokenLimit,
    },
  });
  return { id, quote };
}

export async function state(
  page: Page,
  doc: number,
  expected: Job["state"],
  timeout = 60_000,
) {
  await expect
    .poll(async () => (await job(page, doc))?.state, { timeout })
    .toBe(expected);
  return (await job(page, doc))!;
}
