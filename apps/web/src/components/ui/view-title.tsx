import type { ReactNode } from "react";

export function ViewTitle({
  children,
  description,
}: {
  children: ReactNode;
  description?: string;
}) {
  return (
    <header className="mb-section rounded-xl border border-slate-800 bg-card px-4 py-3">
      <h1 className="text-2xl font-bold tracking-tight">{children}</h1>
      {description && <p className="text-sm text-slate-100">{description}</p>}
    </header>
  );
}
