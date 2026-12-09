/**
 * PageHeader: einheitlicher Seitenkopf (Titel + Untertitel + Aktionen).
 * Kompakt — keine Hero-Flächen (§08).
 */

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}

export function PageHeader({ title, subtitle, actions }: PageHeaderProps): React.JSX.Element {
  return (
    <header className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
      <div className="min-w-0">
        <h1 className="text-page-title font-display break-words">{title}</h1>
        {subtitle ? <p className="mt-0.5 max-w-4xl text-[length:13px] text-muted-foreground">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}
