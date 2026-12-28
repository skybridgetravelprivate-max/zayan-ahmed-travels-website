"use client";

import {workspaceThemeStyle,type WebsiteTheme} from "../../../backend/packages/config/website-theme.cjs";
import type {CSSProperties} from "react";
import { createContext, useContext, useState, type ReactNode } from "react";

type Theme = "light" | "dark";
const ThemeContext = createContext<{ theme: Theme; toggle: () => void } | null>(null);

export function WorkspaceTheme({ initialTheme, className, children, websiteTheme }: {
  initialTheme: Theme; className: string; children: ReactNode; websiteTheme?:WebsiteTheme;
}) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  function toggle() {
    const next = theme === "light" ? "dark" : "light";
    // Display preference only. No identity, session or financial data is stored.
    document.cookie = `zat_workspace_theme=${next}; Path=/admin; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    setTheme(next);
  }
  return <ThemeContext.Provider value={{ theme, toggle }}>
    <div className={className} data-workspace-theme={theme} data-workspace-accent={websiteTheme?.workspaceAccent} style={workspaceThemeStyle(websiteTheme,theme==="dark") as CSSProperties}>{children}</div>
  </ThemeContext.Provider>;
}

export function WorkspaceThemeToggle() {
  const context = useContext(ThemeContext);
  if (!context) return null;
  return <button type="button" className="accounting-theme-toggle"
    aria-label="Dark mode" aria-pressed={context.theme === "dark"}
    onClick={context.toggle}>
    {context.theme === "dark" ? "Light mode" : "Dark mode"}
  </button>;
}
