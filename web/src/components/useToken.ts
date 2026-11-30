"use client";

import { erc20Abi, USDC_ADDRESS } from "@/lib/hsk";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { useNetwork } from "@/lib/network";
import { aevumPayAbi } from "@/lib/aevumPayAbi";

/**
 * The payment token. Read from AevumPayHSK.token() when a contract is configured;
 * otherwise testnet USDC on HSK Chain.
 */
export function useToken() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const fromAevumPayHSK = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "token",
    chainId: appChain.id,
    query: { enabled: Boolean(aevumPayAddress) },
  });
  const address: Address | undefined = fromAevumPayHSK.data ?? USDC_ADDRESS;
  const meta = useReadContracts({
    contracts: address
      ? [
          { address, abi: erc20Abi, functionName: "decimals", chainId: appChain.id },
          { address, abi: erc20Abi, functionName: "symbol", chainId: appChain.id },
        ]
      : [],
    query: { enabled: Boolean(address) },
  });
  const decimals = (meta.data?.[0]?.result as number | undefined) ?? 6;
  const symbol = (meta.data?.[1]?.result as string | undefined) ?? "USDC";
  return { address, decimals, symbol, isLoading: fromAevumPayHSK.isLoading || meta.isLoading };
}
