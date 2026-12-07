"use client";
import React, { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { MapPinned } from "lucide-react";

export interface AppSidebarItem {
  href: string;
  label: string;
}

const SIDEBAR_WIDTH = 240;

/**
 * Persistent ERP app sidebar — the shell admin pages render on lg+ screens.
 *
 * Behavior contract (matches the admin-service-area page's expectations):
 *   • Fixed to the left on lg+ only; below lg nothing renders and the page
 *     keeps its full width (no drawer is preserved on small screens).
 *   • Self-pushing: it publishes its width as the `--app-sidebar-push` CSS
 *     variable on <html> AND applies the equivalent body padding directly,
 *     so the page content slides right while the sidebar is mounted.
 *   • Cleans up the variable/padding on unmount and on viewport changes.
 */
export function AppSidebar({ items = [] }: { items?: AppSidebarItem[] }) {
  const navigate = useNavigate();
  const [isDesktop, setIsDesktop] = useState(false);
  const [currentPath, setCurrentPath] = useState(
    typeof window !== "undefined" ? window.location.pathname : "",
  );

  // Track viewport (lg+) and apply/clear the page push
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");

    const apply = () => {
      const active = mq.matches;
      setIsDesktop(active);
      if (active) {
        document.documentElement.style.setProperty(
          "--app-sidebar-push",
          `${SIDEBAR_WIDTH}px`,
        );
        document.body.style.paddingLeft = `${SIDEBAR_WIDTH}px`;
      } else {
        document.documentElement.style.removeProperty("--app-sidebar-push");
        document.body.style.paddingLeft = "";
      }
    };

    apply();
    mq.addEventListener("change", apply);

    // Keep the active highlight honest on SPA navigation
    const syncPath = () => setCurrentPath(window.location.pathname);
    window.addEventListener("popstate", syncPath);

    return () => {
      mq.removeEventListener("change", apply);
      window.removeEventListener("popstate", syncPath);
      document.documentElement.style.removeProperty("--app-sidebar-push");
      document.body.style.paddingLeft = "";
    };
  }, []);

  // Re-check the current path whenever a nav link is clicked
  useEffect(() => {
    if (!isDesktop) return;
    const id = window.setInterval(() => {
      setCurrentPath((prev) => {
        const next = window.location.pathname;
        return prev === next ? prev : next;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, [isDesktop]);

  if (!isDesktop) return null;

  const go = (href: string) => {
    navigate({ to: href });
    setCurrentPath(href);
  };

  return (
    <aside
      className="app-sidebar fixed left-0 top-0 bottom-0 z-40 flex flex-col bg-slate-950 border-r border-slate-800"
      style={{ width: `${SIDEBAR_WIDTH}px` }}
    >
      {/* Brand */}
      <div className="h-16 flex items-center gap-2 px-5 border-b border-slate-800 shrink-0">
        <div className="w-8 h-8 rounded-xl bg-primary flex items-center justify-center">
          <MapPinned className="w-4 h-4 text-slate-950" />
        </div>
        <div className="leading-tight">
          <div className="text-sm font-black text-white">101 Drivers</div>
          <div className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">
            Ops Console
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
        {items.map((item) => {
          const active =
            currentPath === item.href || currentPath.startsWith(`${item.href}/`);
          return (
            <button
              key={item.href}
              onClick={() => go(item.href)}
              className={`w-full text-left px-3 py-2 rounded-xl text-sm font-bold transition ${
                active
                  ? "bg-slate-800 text-primary"
                  : "text-slate-400 hover:text-white hover:bg-slate-900"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
