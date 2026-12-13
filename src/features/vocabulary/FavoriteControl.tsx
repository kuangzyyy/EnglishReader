import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { toAppError } from "../../shared/ipc";
import type { FavoriteChoice } from "../dictionary/service";
import { useVocabularyRevision, vocabulary } from "./api";

export function FavoriteControl({ choices }: { choices: FavoriteChoice[] }) {
  const revision = useVocabularyRevision();
  const [saved, setSaved] = useState<string[]>();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    void vocabulary.status(choices.map((choice) => choice.key)).then(
      (keys) => {
        if (current) setSaved(keys);
      },
      (failure: unknown) => {
        if (current) setError(toAppError(failure).message);
      },
    );
    return () => {
      current = false;
    };
  }, [choices, revision]);

  function toggle(choice: FavoriteChoice) {
    const selected = saved?.includes(choice.key) ?? false;
    setWorking(true);
    setError("");
    void vocabulary.set(choice, !selected).then(
      () => {
        if (!selected) window.dispatchEvent(new Event("tour-favorite"));
        setSaved((previous) =>
          selected
            ? previous?.filter((key) => key !== choice.key)
            : [...(previous ?? []), choice.key],
        );
        setOpen(false);
        setWorking(false);
      },
      (failure: unknown) => {
        setError(toAppError(failure).message);
        setWorking(false);
      },
    );
  }

  const first = choices[0];
  if (!first) return null;
  const multiple = choices.length > 1;
  const active = Boolean(saved?.length);
  const label = multiple
    ? "选择收藏词条"
    : `${active ? "取消收藏" : "收藏"} ${first.display}`;
  return (
    <div className="favorite-control">
      <button
        className="icon-button"
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        aria-expanded={multiple ? open : undefined}
        disabled={!saved || working}
        onClick={() => (multiple ? setOpen(!open) : toggle(first))}
      >
        <Star size={18} fill={active ? "currentColor" : "none"} aria-hidden />
      </button>
      {open && (
        <div
          className="favorite-choices panel"
          role="group"
          aria-label="原形词条"
        >
          {choices.map((choice) => (
            <button
              type="button"
              className="button"
              key={choice.key}
              disabled={working}
              aria-pressed={saved?.includes(choice.key)}
              onClick={() => toggle(choice)}
            >
              {saved?.includes(choice.key) ? "取消收藏" : "收藏"}{" "}
              {choice.display}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="favorite-error">
          {error}
        </p>
      )}
    </div>
  );
}
