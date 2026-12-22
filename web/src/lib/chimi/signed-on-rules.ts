/**
 * Every message Chimi asks a wallet to sign says which site and network it is for, so a person can compare it with the
 * page that is asking, and a signature made for one Chimi can't be used on another. It imports nothing, so it can be
 * tested on its own.
 */
export type SignedOn = { site: string; network: string; chainId: number };

export const SITE = "www.chimi.club";

/**
 * The answer to a signature that doesn't fit the message the API rebuilt. Most often the page is from before a deploy
 * and still signs the older text, so it says what helps.
 */
export const RELOAD_AND_SIGN = "That signature doesn't fit this page. Reload the page and sign again.";

/** The two lines each message carries. The API rebuilds them itself and never takes them from the request. */
export const signedOnLines = (on: SignedOn) => `Site: ${on.site}\nNetwork: ${on.network} (${on.chainId})`;
