import { BookOpen } from "lucide-react";
import { EmptyState } from "../../components/EmptyState";

export function ReaderPage() {
  return (
    <EmptyState
      icon={BookOpen}
      title="阅读器尚未开放"
      detail="后续可从书架打开 PDF。"
    />
  );
}
