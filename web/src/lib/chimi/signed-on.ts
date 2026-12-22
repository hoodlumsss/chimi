import { NETWORK } from "@/lib/chimi/network";
import { SITE, type SignedOn } from "@/lib/chimi/signed-on-rules";

/** The site and network this build signs for. */
export const SIGNED_ON: SignedOn = { site: SITE, network: NETWORK.name, chainId: NETWORK.id };
