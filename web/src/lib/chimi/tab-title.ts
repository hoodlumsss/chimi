import { useEffect } from "react";

/**
 * Puts a title in the browser tab while a page is open: one the page only knows once it has read something (a coin's
 * name, a trader's), or one that follows what it shows (Clubhouse or Leaderboard).
 *
 * Leaving, it puts the tab's earlier title back only if the tab still shows this one. By then the next page has
 * usually put up its own title (from its route's head), and writing the old one back would cover it: a coin's name
 * used to stay in the tab on the board after going back.
 */
export function useTabTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = title;
    return () => {
      if (document.title === title) document.title = before;
    };
  }, [title]);
}
