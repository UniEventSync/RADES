"use client";

import Link from "next/link";

type Action = { label: string; href?: string; onClick?: () => void };

export function ErrorPage({
  title,
  message,
  statusCode,
  reference,
  primaryAction,
  secondaryAction,
}: {
  title: string;
  message: string;
  statusCode?: number;
  reference?: string;
  primaryAction: Action;
  secondaryAction?: Action;
}) {
  const actionClass = "inline-flex min-h-11 items-center justify-center border border-blue-700 bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800";
  const secondaryClass = "inline-flex min-h-11 items-center justify-center border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50";
  const renderAction = (action: Action, secondary = false) => {
    const className = secondary ? secondaryClass : actionClass;
    if (action.href) return <Link className={className} href={action.href}>{action.label}</Link>;
    return <button className={className} onClick={action.onClick}>{action.label}</button>;
  };

  return (
    <section className="mx-auto flex min-h-[55vh] w-full max-w-3xl items-center justify-center px-5 py-16 sm:px-8" aria-labelledby="error-title">
      <div className="w-full border border-slate-200 bg-white p-7 text-center shadow-sm sm:p-12">
        {statusCode !== undefined && <p className="text-sm font-semibold uppercase tracking-[.18em] text-blue-700">{statusCode}</p>}
        <h1 id="error-title" className="mt-3 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">{title}</h1>
        <p className="mx-auto mt-4 max-w-xl text-base leading-7 text-slate-600">{message}</p>
        {reference && <p className="mt-5 text-xs text-slate-500">Reference: <span className="font-mono">{reference}</span></p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {renderAction(primaryAction)}
          {secondaryAction && renderAction(secondaryAction, true)}
        </div>
      </div>
    </section>
  );
}
