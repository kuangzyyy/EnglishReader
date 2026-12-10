import type { LucideIcon } from "lucide-react";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  detail: string;
}

export function EmptyState({ icon: Icon, title, detail }: EmptyStateProps) {
  return (
    <section aria-label={title} className="panel empty-state">
      <div className="empty-mark" aria-hidden="true">
        <Icon size={34} strokeWidth={1.55} />
      </div>
      <h2>{title}</h2>
      <p className="text-muted">{detail}</p>
    </section>
  );
}
