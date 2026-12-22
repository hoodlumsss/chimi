/** Where comments live: one document per coin (rules in lib/chimi/comment-rules.ts). */
import type { CommentsDoc } from "@/lib/chimi/comment-rules";
import { docStore, loadDocs } from "@/server/store";

const key = (token: string) => `chimi:comments:v1:${token.toLowerCase()}`;

/** One coin's comments, to read and to change. */
export const commentStore = (token: string) => docStore<CommentsDoc>(key(token));

/** Several coins' comments in one read. A coin without any, or whose document can't be read, is null. */
export async function commentsOn(tokens: readonly string[]): Promise<Map<string, CommentsDoc | null>> {
  const docs = await loadDocs<CommentsDoc>(tokens.map(key));
  return new Map(tokens.map((token, i) => [token, docs[i] ?? null]));
}
