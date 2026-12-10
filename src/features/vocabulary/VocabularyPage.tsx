import { Notebook } from "lucide-react";
import { EmptyState } from "../../components/EmptyState";

export function VocabularyPage() {
  return (
    <EmptyState
      icon={Notebook}
      title="暂无生词"
      detail="生词收藏与复习将在后续阶段开放。"
    />
  );
}
