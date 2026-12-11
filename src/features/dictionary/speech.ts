import { useCallback, useEffect, useRef, useState } from "react";
import { toAppError } from "../../shared/ipc";
import { dictionaryApi } from "./service";
import type { Voice } from "./service";

export function useSpeech() {
  const serial = useRef(0);
  const current = useRef<{ player: HTMLAudioElement; url: string } | null>(
    null,
  );
  const samples = useRef(new Map<string, ArrayBuffer>());
  const [state, setState] = useState<{
    voice: Voice;
    elapsed?: number;
    word: string;
  } | null>(null);
  const [error, setError] = useState("");
  const release = useCallback(() => {
    serial.current++;
    const item = current.current;
    current.current = null;
    if (!item) return;
    item.player.pause();
    item.player.removeAttribute("src");
    item.player.load();
    URL.revokeObjectURL(item.url);
  }, []);
  useEffect(() => release, [release]);

  const stop = useCallback(() => {
    release();
    setState(null);
    setError("");
  }, [release]);

  async function play(word: string, voice: Voice) {
    stop();
    const sequence = serial.current;
    setState({ voice, word });
    const began = performance.now();
    try {
      const key = voice + ":" + word;
      const bytes =
        samples.current.get(key) ??
        (await dictionaryApi.pronounce(word, voice));
      if (sequence !== serial.current) return;
      samples.current.set(key, bytes);
      const oldest = samples.current.keys().next().value;
      if (samples.current.size > 24 && oldest) samples.current.delete(oldest);
      const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      const player = new Audio(url);
      current.current = { player, url };
      player.addEventListener(
        "error",
        () => {
          if (sequence !== serial.current) return;
          stop();
          setError("无法播放此口音，请检查音频输出后重试。");
        },
        { once: true },
      );
      player.addEventListener(
        "ended",
        () => {
          if (sequence === serial.current) stop();
        },
        { once: true },
      );
      await player.play();
      if (sequence === serial.current)
        setState({ voice, word, elapsed: performance.now() - began });
    } catch (error) {
      if (sequence !== serial.current) return;
      stop();
      const failure = toAppError(error);
      setError(
        failure.code === "internal"
          ? "无法播放此口音，请检查音频输出后重试。"
          : failure.message,
      );
    }
  }

  return { state, error, play, stop };
}
