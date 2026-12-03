import type { ReactNode } from "react";

export function PageHeader({ eyebrow, title, description, action, mark }: {
  eyebrow?: string; title: string; description?: string; action?: ReactNode; mark?: ReactNode;
}) {
  return <header className="page-header">
    <div className="page-header-copy">
      {eyebrow && <p className="page-eyebrow">{eyebrow}</p>}
      <h1>{mark && <span className="brand-mark" aria-hidden="true">{mark}</span>}<span>{title}</span></h1>
      {description && <p className="page-description">{description}</p>}
    </div>
    {action && <div className="page-header-action">{action}</div>}
  </header>;
}
