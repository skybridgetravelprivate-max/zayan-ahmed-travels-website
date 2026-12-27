"use client";

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A real isolated viewport, using the application's own styles and renderer. */
export function WebsitePreviewFrame({ children }: { children: ReactNode }) {
  const [width, setWidth] = useState(390);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  return (
    <section className="min-w-0 space-y-3" aria-label="Responsive website preview">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Preview device">
        {[["Mobile", 390], ["Tablet", 768], ["Desktop", 1280]].map(([label, size]) => (
          <button key={label} type="button" aria-pressed={width === size}
            className="min-h-11 rounded-lg border border-line px-4 py-2 text-sm font-bold aria-pressed:bg-sky-100"
            onClick={() => setWidth(Number(size))}>{label}</button>
        ))}
      </div>
      <p className="text-sm text-muted">Unsaved preview · {width}px viewport · inquiry links are inactive here. Save, review and publish separately.</p>
      <div className="max-w-full overflow-x-auto rounded-xl border border-line bg-slate-100 p-2">
        <iframe title="Website design preview" sandbox="allow-same-origin" width={width} height={620}
          className="block max-w-none border-0 bg-white" style={{ width, minWidth: width }}
          srcDoc={'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><main id="preview-root"></main></body></html>'}
          onLoad={(e) => {
            const doc = e.currentTarget.contentDocument;
            if (!doc) return;
            // Carry only the public root's font classes, not workspace theme state.
            doc.documentElement.className = document.documentElement.className;
            doc.body.className = "bg-background font-sans text-foreground";
            for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
              const clone = doc.createElement("link");
              clone.rel = "stylesheet";
              clone.href = link.href;
              doc.head.appendChild(clone);
            }
            setTarget(doc.getElementById("preview-root"));
          }} />
      </div>
      {target && createPortal(
        <div className="p-4" onClickCapture={(e) => {
          if ((e.target as Element).closest("a")) e.preventDefault();
        }}>{children}</div>, target)}
    </section>
  );
}
