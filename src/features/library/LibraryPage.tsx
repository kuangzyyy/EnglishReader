import { Library } from "lucide-react";
import { EmptyState } from "../../components/EmptyState";

export function LibraryPage() {
  return (
    <EmptyState
      icon={Library}
      title="书架为空"
      detail="PDF 导入将在后续阶段开放。"
    />
  );
}
