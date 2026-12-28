import { Link, useRouterState } from "@tanstack/react-router";
import { EARN_OPEN } from "@/lib/chimi/earn";

/*
 * The tabs inside a section of the site that the side rail shows as one: DEX (Swap, Liquidity, Locks, and Earn once it takes deposits) and Houses
 * (Houses and Points). Each part keeps its own address, so links and shared cards to /pools, /locks or /points still
 * land where they did; the rail lights the section for any of them (shell.tsx), and these tabs move between them.
 */

type Part = { to: "/swap" | "/pools" | "/locks" | "/earn" | "/houses" | "/points"; label: string; on: (path: string) => boolean };

export const SECTIONS = {
  dex: {
    label: "DEX",
    parts: [
      { to: "/swap", label: "Swap", on: (p) => p === "/swap" },
      { to: "/pools", label: "Liquidity", on: (p) => p === "/pools" },
      { to: "/locks", label: "Locks", on: (p) => p === "/locks" },
      ...(EARN_OPEN ? [{ to: "/earn", label: "Earn", on: (p) => p === "/earn" } satisfies Part] : []),
    ],
  },
  houses: {
    label: "Houses",
    parts: [
      { to: "/houses", label: "Houses", on: (p) => p === "/houses" || p === "/houses/" },
      { to: "/points", label: "Points", on: (p) => p === "/points" },
    ],
  },
} satisfies Record<string, { label: string; parts: Part[] }>;

export function SectionTabs({ section, className = "" }: { section: keyof typeof SECTIONS; className?: string }) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { label, parts } = SECTIONS[section];
  return (
    <nav aria-label={label} className={`section-tabs ${className}`}>
      <span className="section-tabs-name">{label}</span>
      <span className="seg">
        {parts.map((part) => (
          <Link key={part.to} to={part.to} aria-current={part.on(path) ? "page" : undefined}>
            {part.label}
          </Link>
        ))}
      </span>
    </nav>
  );
}
