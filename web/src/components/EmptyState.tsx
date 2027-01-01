import type { ReactNode } from "react";

type Icon = "target" | "search";

function EmptyArtwork({ icon }: { icon: Icon }) {
  return <svg className="empty-art" viewBox="0 0 180 112" aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <g opacity=".45">
      <path d="M21 67h8m-4-4v8m121-47h10m-5-5v10M41 28h4m-2-2v4" />
      <circle cx="139" cy="88" r="2" /><circle cx="32" cy="45" r="1" />
    </g>
    <g transform="rotate(-10 87 55)">
      <rect x="49" y="23" width="82" height="63" rx="12" fill="var(--accent-bg)" opacity=".55" />
    </g>
    <g transform="rotate(4 86 58)">
      <rect x="46" y="31" width="84" height="60" rx="12" fill="var(--card-bg)" />
      <path d="M60 46h29" strokeWidth="5" />
      <path d="M60 59h44M60 68h25M60 77h17" opacity=".45" strokeWidth="3" />
    </g>
    {icon === "target" ? <g className="empty-detail">
      <circle cx="115" cy="62" r="24" fill="var(--card-bg)" />
      <circle cx="115" cy="62" r="15" fill="var(--accent-bg)" />
      <circle cx="115" cy="62" r="5" fill="currentColor" />
      <path d="M115 32v12m0 36v12M85 62h12m36 0h12" />
    </g> : <g className="empty-detail">
      <path d="M126 77l15 15" strokeWidth="9" />
      <circle cx="112" cy="63" r="21" fill="var(--card-bg)" strokeWidth="4" />
      <circle cx="112" cy="63" r="17" stroke="none" fill="var(--accent-bg)" />
      <path d="M100 62q1-9 11-11" strokeWidth="3" />
    </g>}
  </svg>;
}

export function EmptyState({ icon, children, action }: { icon: Icon; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <EmptyArtwork icon={icon} />
      <p className="empty-text">{children}</p>
      {action}
    </div>
  );
}
