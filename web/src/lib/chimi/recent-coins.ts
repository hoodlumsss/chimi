import { useCallback, useEffect, useState } from "react";
import { pushRecent } from "@/lib/chimi/swap-rules";

/** The coins picked on the Swap page in this browser, newest first (lowercase tokens). */
const KEY = "chimi.recentCoins.v1";

function read(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function useRecentCoins(): [string[], (token: string) => void] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => setList(read()), []);
  const add = useCallback((token: string) => {
    const next = pushRecent(read(), token);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Private mode: remember it for this visit only.
    }
    setList(next);
  }, []);
  return [list, add];
}
