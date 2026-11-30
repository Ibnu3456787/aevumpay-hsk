"use client";

import { erc20Abi, getLogsChunked, txUrl } from "@/lib/hsk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { formatUnits, getAbiItem, isAddress, parseUnits, type Hash, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useToast } from "@/components/Toast";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { explain } from "@/lib/errors";
import { invoiceLabel, parseDueInput } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Phase = "idle" | "working" | "done" | "error";

export default function AgentsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { toast } = useToast();

  const [name, setName] = useState("");
  const [agentAddress, setAgentAddress] = useState("");
  const [limit, setLimit] = useState("");
  const [expiry, setExpiry] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [revoking, setRevoking] = useState<Hex | null>(null);

  // My agents, from AgentRegistered events (owner = me), newest first.
  const myAgents = useQuery({
    queryKey: ["my-agents", appChain.id, aevumPayAddress, address],
    enabled: Boolean(client && aevumPayAddress && address),
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const from = net.deployBlock ?? 0n;
      const logs = await getLogsChunked(client!, {
        address: aevumPayAddress!,
        event: getAbiItem({ abi: aevumPayAbi, name: "AgentRegistered" }),
        args: { owner: address },
        fromBlock: from,
        toBlock: head,
      });
      return [...logs].reverse();
    },
  });

  // Live registry state for each registered agent address.
  const agentAddrs = (myAgents.data ?? []).map((l) => l.args.agent as Hex);
  const agentStates = useQuery({
    queryKey: ["agent-states", appChain.id, aevumPayAddress, agentAddrs.join(",")],
    enabled: Boolean(client && aevumPayAddress && agentAddrs.length > 0),
    queryFn: async () => {
      const out = new Map<string, { name: string; spendLimit: bigint; spent: bigint; expiry: bigint; revoked: boolean; owner: Hex }>();
      for (const a of agentAddrs) {
        const s = await client!.readContract({ address: aevumPayAddress!, abi: aevumPayAbi, functionName: "agentOf", args: [a] });
        out.set(a.toLowerCase(), { name: s.name, spendLimit: s.spendLimit, spent: s.spent, expiry: BigInt(s.expiry), revoked: s.revoked, owner: s.owner });
      }
      return out;
    },
  });

  // What each agent actually paid, from AgentPayment events — grouped by agent.
  const agentPayments = useQuery({
    queryKey: ["agent-payments", appChain.id, aevumPayAddress],
    enabled: Boolean(client && aevumPayAddress && agentAddrs.length > 0),
    refetchInterval: 30_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const from = net.deployBlock ?? 0n;
      const logs = await getLogsChunked(client!, {
        address: aevumPayAddress!,
        event: getAbiItem({ abi: aevumPayAbi, name: "AgentPayment" }),
        fromBlock: from,
        toBlock: head,
      });
      const byAgent = new Map<string, { invoiceId: Hex; amount: bigint; blockNumber: bigint; transactionHash: Hex }[]>();
      for (const l of [...logs].reverse()) {
        const key = (l.args.agent as Hex).toLowerCase();
        const list = byAgent.get(key) ?? [];
        list.push({ invoiceId: l.args.invoiceId as Hex, amount: l.args.amount as bigint, blockNumber: l.blockNumber, transactionHash: l.transactionHash });
        byAgent.set(key, list);
      }
      return byAgent;
    },
  });
  const paymentsByAgent = useMemo(
    () => agentPayments.data ?? new Map<string, { invoiceId: Hex; amount: bigint; blockNumber: bigint; transactionHash: Hex }[]>(),
    [agentPayments.data],
  );

  // Owner's current ERC-20 allowance to AevumPayHSK (the ceiling the agent spends from).
  const allowance = useReadContracts({
    contracts: token.address && address ? [{ address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, aevumPayAddress!], chainId: appChain.id }] : [],
    query: { enabled: Boolean(token.address && address && aevumPayAddress), refetchInterval: 30_000 },
  });
  const myAllowance = (allowance.data?.[0]?.result as bigint | undefined) ?? 0n;

  const parsedLimit = (() => {
    try {
      return limit.trim() ? parseUnits(limit.trim(), token.decimals) : 0n;
    } catch {
      return 0n;
    }
  })();
  const valid =
    name.trim().length > 0 &&
    isAddress(agentAddress) &&
    parsedLimit > 0n &&
    parseDueInput(expiry) > BigInt(Math.floor(Date.now() / 1000));
  const busy = phase === "working";

  async function onRegister() {
    if (!address || !aevumPayAddress || !valid) return;
    setError(null);
    setPhase("working");
    try {
      const expiryTs = parseDueInput(expiry);
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName: "registerAgent",
        args: [name.trim(), agentAddress as Hex, parsedLimit, expiryTs],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      setTxHash(hash);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was registered.");
      setPhase("done");
      toast("Agent registered. Approve AevumPayHSK up to the limit so it can pay.");
      setName("");
      setAgentAddress("");
      setLimit("");
      setExpiry("");
      myAgents.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onRevoke(agent: Hex) {
    if (!address || !aevumPayAddress) return;
    setError(null);
    setRevoking(agent);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName: "revokeAgent",
        args: [agent],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setTxHash(hash);
      toast("Agent revoked — it can't pay anymore.");
      myAgents.refetch();
      agentStates.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setRevoking(null);
    }
  }

  /** Approve AevumPayHSK to pull up to `limit` USDC from the owner — the ceiling an agent spends from. */
  async function onApprove(limit: bigint) {
    if (!address || !aevumPayAddress || !token.address) return;
    setError(null);
    try {
      const hash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [aevumPayAddress, limit], chainId: appChain.id });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      toast(`Approved ${formatUnits(limit, token.decimals)} ${token.symbol} for AevumPayHSK.`);
      allowance.refetch();
    } catch (e) {
      toast(explain(e), "bad");
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Native AI Assistants track</p>
          <h1>Your AI agents</h1>
          <p className="lede">
            Give an agent its own key and a spending limit — never your private key. The agent pays invoices from your approval, capped
            on-chain. Revoke it any time and it stops immediately.
          </p>
        </div>
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : (
        <div className="grid-2">
          <section className="card stack" aria-label="Register an agent">
            <h2>Register an agent</h2>
            <p className="sub">The agent address is the agent&apos;s own wallet — not yours. The owner (you) approves AevumPayHSK separately.</p>
            <div>
              <label className="field-label" htmlFor="agent-name">Agent name</label>
              <input id="agent-name" className="field" placeholder="checkout-bot" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
              <p className="field-hint">Names are unique among active agents.</p>
            </div>
            <div>
              <label className="field-label" htmlFor="agent-address">Agent wallet address</label>
              <input id="agent-address" className="field" placeholder="0x…" value={agentAddress} disabled={busy} onChange={(e) => setAgentAddress(e.target.value.trim())} />
            </div>
            <div className="form-grid">
              <div>
                <label className="field-label" htmlFor="agent-limit">Spending limit ({token.symbol})</label>
                <input id="agent-limit" className="field" inputMode="decimal" placeholder="100.00" value={limit} disabled={busy} onChange={(e) => setLimit(e.target.value)} />
                <p className="field-hint">The most this agent may ever spend, total.</p>
              </div>
              <div>
                <label className="field-label" htmlFor="agent-expiry">Session expires</label>
                <input id="agent-expiry" className="field" type="datetime-local" value={expiry} disabled={busy} onChange={(e) => setExpiry(e.target.value)} />
                <p className="field-hint">After this, the agent can&apos;t pay until you re-register it.</p>
              </div>
            </div>
            {error && (
              <div className="notice bad" role="alert">
                <strong>That didn&apos;t work</strong>
                <span>{error}</span>
              </div>
            )}
            {phase === "done" && txHash && (
              <div className="notice good" role="status">
                <strong>Agent registered</strong>
                <span>
                  Now approve AevumPayHSK to pull USDC from your wallet up to the limit — the agent spends from that approval, never more.{" "}
                  {hasExplorer && (
                    <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                      View transaction
                    </a>
                  )}
                </span>
              </div>
            )}
            <button type="button" className="btn big block" disabled={!onChain || !aevumPayAddress || busy || !valid} onClick={onRegister}>
              {busy && <span className="spinner" aria-hidden="true" />}
              {!isConnected ? "Connect a wallet to register" : !onChain ? "Switch network to register" : busy ? "Check your wallet…" : "Register agent"}
            </button>
            <p className="fine">
              Next step: approve AevumPayHSK for the limit from your wallet (one ERC-20 <code>approve</code>). The agent key itself can never
              move more than the on-chain limit — even if the agent is compromised.
            </p>
          </section>

          <section className="card stack" aria-label="My agents">
            <h2>My agents</h2>
            <p className="sub">Read from the AgentRegistered events on {net.chain.name}.</p>
            {!isConnected ? (
              <p className="empty">Connect your wallet to see your agents.</p>
            ) : myAgents.isLoading ? (
              <p className="empty">Scanning for your agents…</p>
            ) : myAgents.isError ? (
              <p className="empty">Couldn&apos;t read events: {(myAgents.error as Error).message}</p>
            ) : !myAgents.data || myAgents.data.length === 0 ? (
              <p className="empty">
                No agents registered yet. Register your first one on the left — then point it at an invoice with{" "}
                <Link href="/invoices/new">a payment link</Link>.
              </p>
            ) : (
              <div className="stack">
                {myAgents.data.map((l) => {
                  const a = (l.args.agent as Hex).toLowerCase();
                  const st = agentStates.data?.get(a);
                  const expired = st ? st.expiry * 1000n < BigInt(Date.now()) : false;
                  const statusText = !st ? "…" : st.revoked ? "Revoked" : expired ? "Expired" : "Active";
                  const history = paymentsByAgent.get(a) ?? [];
                  const spentPct = st && st.spendLimit > 0n ? Math.min(100, Number((st.spent * 100n) / st.spendLimit)) : 0;
                  const needsApproval = st ? myAllowance < st.spendLimit : false;
                  return (
                    <div key={`${l.transactionHash}-${l.logIndex}`} className="card" style={{ padding: 16 }}>
                      <div className="check-top" style={{ alignItems: "center" }}>
                        <strong>{st?.name ?? l.args.name ?? "…"}</strong>
                        <span className={`status-pill ${statusText === "Active" ? "good" : "warn"}`}>{statusText}</span>
                      </div>
                      <dl className="kv" style={{ fontSize: 13, marginTop: 12 }}>
                        <dt>Agent</dt>
                        <dd>{l.args.agent}</dd>
                        <dt>Spent / limit</dt>
                        <dd>
                          {st ? `${formatUnits(st.spent, token.decimals)} / ${formatUnits(st.spendLimit, token.decimals)} ${token.symbol}` : "…"}
                        </dd>
                        <dt>Expires</dt>
                        <dd>{st ? new Date(Number(st.expiry) * 1000).toLocaleString() : "…"}</dd>
                      </dl>
                      {st && (
                        <div style={{ marginTop: 12 }}>
                          <div className="progress" role="progressbar" aria-valuenow={spentPct} aria-valuemin={0} aria-valuemax={100} aria-label="Spent against limit">
                            <span style={{ width: `${spentPct}%` }} />
                          </div>
                          <p className="fine" style={{ marginTop: 6 }}>
                            {spentPct}% of limit used · your approval to AevumPayHSK: {formatUnits(myAllowance, token.decimals)} {token.symbol}
                          </p>
                        </div>
                      )}
                      {history.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <p className="field-label" style={{ marginBottom: 8 }}>Payment history</p>
                          <div className="table-wrap">
                            <table className="data">
                              <tbody>
                                {history.slice(0, 5).map((p) => (
                                  <tr key={`${p.transactionHash}-${p.invoiceId}`}>
                                    <td className="mono">
                                      <Link href={`/receipts/${p.invoiceId}`}>{invoiceLabel(p.invoiceId)}</Link>
                                    </td>
                                    <td className="right num">
                                      {formatUnits(p.amount, token.decimals)} {token.symbol}
                                    </td>
                                    <td className="right num">#{p.blockNumber.toString()}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                      {st && !st.revoked && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 12 }}>
                          {needsApproval && (
                            <button type="button" className="btn small" onClick={() => onApprove(st.spendLimit)}>
                              Approve {formatUnits(st.spendLimit, token.decimals)} {token.symbol}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn warn small"
                            disabled={revoking !== null}
                            onClick={() => onRevoke(l.args.agent as Hex)}
                          >
                            {revoking === l.args.agent ? "Revoking…" : "Revoke agent"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
