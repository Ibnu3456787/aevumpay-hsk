import { isAddress, type Address, type Chain } from "viem";
import { hskTestnet } from "./hsk";

export type NetworkKey = "hsk";

export interface Network {
  key: NetworkKey;
  /** Short name for the network switcher. */
  label: string;
  chain: Chain;
  /** Your AevumPayHSK on this network, if you deployed one. */
  checkout?: Address;
  /** Only scan events from this block onward on the Activity page. */
  deployBlock?: bigint;
  /** Explorer links only make sense on the real testnet. */
  hasExplorer: boolean;
}

const address = (v: string | undefined): Address | undefined => (v && isAddress(v.trim()) ? (v.trim() as Address) : undefined);
const block = (v: string | undefined): bigint | undefined => (v && /^\d+$/.test(v.trim()) ? BigInt(v.trim()) : undefined);

// NEXT_PUBLIC_* values must be written out in full so Next.js can inline them into the browser bundle.
const all: Record<NetworkKey, Network> = {
  hsk: {
    key: "hsk",
    label: "HSK testnet",
    chain: hskTestnet,
    checkout: address(process.env.NEXT_PUBLIC_CHECKOUT_HSK),
    deployBlock: block(process.env.NEXT_PUBLIC_DEPLOY_BLOCK_HSK),
    hasExplorer: true,
  },
};

const requested = (process.env.NEXT_PUBLIC_NETWORKS ?? "hsk")
  .split(",")
  .map((k) => k.trim())
  .filter((k): k is NetworkKey => k in all);

/** The networks the app offers, in the order of NEXT_PUBLIC_NETWORKS. The first one is the default. */
export const networks: [Network, ...Network[]] = (() => {
  const keys = [...new Set(requested)];
  const list = (keys.length ? keys : (["hsk"] as NetworkKey[])).map((k) => all[k]);
  return list as [Network, ...Network[]];
})();

export const defaultNetwork = networks[0];

export function networkByChainId(chainId: number | undefined): Network | undefined {
  return networks.find((n) => n.chain.id === chainId);
}

export function networkByKey(key: string | null | undefined): Network | undefined {
  return networks.find((n) => n.key === key);
}

export const walletConnectProjectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID || undefined;

/** Where the "Source" links and the clone command on the Docs page point. Override it for a fork or a preview deploy. */
export const repoUrl = (process.env.NEXT_PUBLIC_REPO_URL?.trim() || "https://github.com/Ibnu3456787/aevumpay-hsk").replace(/\.git$|\/+$/g, "");
