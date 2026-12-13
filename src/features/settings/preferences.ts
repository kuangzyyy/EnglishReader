import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopCommand, toAppError } from "../../shared/ipc";

export type Theme = "light" | "dark" | "system";
type Preferences = { theme: Theme; tour: number };
export type Demo = { id: number | null; ready: boolean };

export const loadDemo = (replay = false) =>
  desktopCommand<Demo>("demo_document", { replay });
export const fullscreen = (active: boolean) =>
  desktopCommand<void>("set_desktop_fullscreen", { active });

export function usePreferences() {
  const [prefs, setPrefs] = useState<Preferences>();
  const [error, setError] = useState("");
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const save = useCallback((patch: Partial<Preferences>) => {
    if (!isTauri()) return Promise.resolve();
    const operation = queue.current
      .then(async () => {
        const next = await desktopCommand<Preferences>("desktop_preferences", {
          theme: patch.theme ?? null,
          tour: patch.tour ?? null,
        });
        setPrefs(next);
        setError("");
      })
      .catch((failure: unknown) => setError(toAppError(failure).message));
    queue.current = operation;
    return operation;
  }, []);

  useEffect(() => {
    void save({});
  }, [save]);
  useEffect(() => {
    if (isTauri() && !prefs) return;
    const system = matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      const theme = prefs?.theme ?? "system";
      const dark = theme === "dark" || (theme === "system" && system.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      localStorage.setItem("englishreader-theme", dark ? "dark" : "light");
    }
    apply();
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [prefs]);
  return { prefs, save, error };
}
