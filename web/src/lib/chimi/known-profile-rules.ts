/**
 * What to do when GIWA doesn't answer about a wallet's Dojang or name (lib/chimi/identity.ts marks those `unknown` and
 * `nameUnknown`): nobody is told they have no Dojang because of a failed read. It imports only a type, so node can test
 * it directly.
 */
import type { Profile } from "./points-rules.ts";

export const DOJANG_UNREAD = "Couldn't reach GIWA to check your Dojang. Try again.";

/** What the rules need to know about the acting wallet: `unknown` when its Dojang couldn't be read just now. */
export type DojangCheck = { verified: boolean; unknown?: boolean };

/** The check from a wallet's profile, or from no profile at all when the read failed. */
export const dojangCheck = (profile: Profile | undefined): DojangCheck => {
  const verified = profile?.verified === true;
  return { verified, unknown: !verified && (!profile || profile.unknown === true) };
};

/**
 * A wallet's profile after another read. What couldn't be read keeps its last known answer. With no answer about the
 * Dojang yet there is no profile (undefined), as before the first read; a name still missing stays marked, so it is
 * read again.
 */
export function keepKnown(had: Profile | undefined, got: Profile): Profile | undefined {
  if (got.unknown && !had) return undefined;
  const out: Profile = got.unknown ? { name: got.name, verified: had!.verified, at: had!.at } : { name: got.name, verified: got.verified, at: got.at };
  if (!got.nameUnknown) return out;
  out.name = had?.name ?? null;
  if (!had || had.nameUnknown) out.nameUnknown = true;
  return out;
}
