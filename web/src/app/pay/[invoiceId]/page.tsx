"use client";

import { aevumPayTypedData, authorizationWindow, erc20Abi, txUrl } from "@/lib/hsk";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatUnits, isHex, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon } from "@/components/Icons";
import { QrCode } from "@/components/QrCode";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { aevumPayAbi } from "@/lib/aevumPayAbi";
import { explain } from "@/lib/errors";
import { deriveStatus, formatDue, invoiceLabel, judgeBondFor, relativeDue, RULING_LABEL, STATUS_LABEL, STATUS_TONE } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Mode = "gasless" | "standard" | "agent";
type Phase = "idle" | "working" | "done" | "error";

const ZERO = "0x0000000000000000000000000000000000000000";

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Sign payment authorization", who: "EIP-3009 · your wallet signs, no gas" },
    { title: "Relayer submits transaction", who: "payWithAuthorization · the relayer pays gas" },
    { title: "Confirmed on HSK", who: "The Paid event is your receipt" },
  ],
  standard: [
    { title: "Approve USDC", who: "approve(AevumPayHSK, exact amount) · you pay gas" },
    { title: "Pay invoice", who: "AevumPayHSK.pay(invoiceId, amount) · you pay gas" },
    { title: "Confirmed on HSK", who: "The Paid event is your receipt" },
  ],
  agent: [
    { title: "Agent pays on your behalf", who: "payAsAgent · from the owner's approval, inside the limit" },
    { title: "Confirmed on HSK", who: "The Paid event is your receipt" },
  ],
};

export default function PayPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const aevumPayAddress = net.checkout;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const { toast } = useToast();
  const params = useParams<{ invoiceId: string }>();
  const invoiceId = params.invoiceId;
  const validId = isHex(invoiceId) && invoiceId.length === 66;
  const payUrl = typeof window !== "undefined" ? `${window.location.origin}/pay/${invoiceId}` : `/pay/${invoiceId}`;

  const [mode, setMode] = useState<Mode>("gasless");
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);
  const [agentAddressInput, setAgentAddressInput] = useState("");

  useEffect(() => {
    if (address) setAgentAddressInput(address);
  }, [address]);

  const invoice = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "invoiceOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(aevumPayAddress), refetchInterval: phase === "done" ? false : 5000 },
  });
  const status = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "statusOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(aevumPayAddress), refetchInterval: phase === "done" ? false : 5000 },
  });

  const relay = useQuery({
    queryKey: ["relay-status", appChain.id],
    queryFn: async () => (await fetch(`/api/relay?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;
  useEffect(() => {
    if (relay.data && mode === "gasless" && !relay.data.enabled) setMode("standard");
  }, [relay.data, mode]);

  const inv = invoice.data;
  const found = Boolean(inv && inv.creator !== ZERO);
  const derived = inv ? deriveStatus(Number(status.data ?? inv.status), inv.dueAt) : 0;
  const isCreator = Boolean(address && inv && inv.creator.toLowerCase() === address.toLowerCase());
  const isPayer = Boolean(address && inv && inv.payer !== ZERO && inv.payer.toLowerCase() === address.toLowerCase());
  const isJudge = Boolean(address && inv && inv.judge.toLowerCase() === address.toLowerCase());
  const amount = inv?.amount ?? 0n;
  const payable = found && derived === 0;
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // Dispute state.
  const [disputeReason, setDisputeReason] = useState("");
  const [ruleChoice, setRuleChoice] = useState<"release" | "refund">("release");
  const [disputeBusy, setDisputeBusy] = useState<string | null>(null);
  const bond = inv ? judgeBondFor(inv.amount, token.decimals) : 0n;
  const releaseReady = Boolean(inv && derived === 1 && inv.releaseAfter !== 0n && now >= Number(inv.releaseAfter));
  const appealOpen = Boolean(inv && derived === 2 && inv.ruling !== 0 && now < Number(inv.appealUntil));
  const rulingExecutable = Boolean(inv && derived === 2 && inv.ruling !== 0 && now >= Number(inv.appealUntil));
  const judgeSilent = Boolean(inv && derived === 2 && inv.ruling === 0 && now >= Number(inv.disputedAt) + 7 * 86_400);

  /** Any post-payment escrow/dispute call: simulate, send, wait, refresh. */
  async function onDisputeAction(label: string, functionName: string, args: unknown[]) {
    if (!address || !aevumPayAddress || !validId) return;
    setDisputeBusy(label);
    setError(null);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName,
        args,
        chainId: appChain.id,
      } as never);
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setTxHash(hash);
      toast("Done — the chain is the record.");
      invoice.refetch();
      status.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setDisputeBusy(null);
    }
  }

  /** The judge stakes the bond (USDC approve) and rules in one flow. */
  async function onRule() {
    if (!address || !aevumPayAddress || !token.address || !validId || !inv) return;
    setDisputeBusy("rule");
    setError(null);
    try {
      const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, aevumPayAddress], chainId: appChain.id });
      if (allowance < bond) {
        const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [aevumPayAddress, bond], chainId: appChain.id });
        await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
      }
      await onDisputeAction("rule", "ruleDispute", [invoiceId as Hex, ruleChoice === "release"]);
    } finally {
      setDisputeBusy(null);
    }
  }

  const agentLookup = useReadContract({
    address: aevumPayAddress,
    abi: aevumPayAbi,
    functionName: "agentOf",
    args: isHex(agentAddressInput) && agentAddressInput.length === 42 ? [agentAddressInput as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: mode === "agent" && Boolean(aevumPayAddress) && isHex(agentAddressInput) && agentAddressInput.length === 42 },
  });
  const agent = agentLookup.data;
  const agentActive = Boolean(agent && agent.owner !== ZERO && !agent.revoked);
  const agentExpired = Boolean(agent && agent.owner !== ZERO && !agent.revoked && agent.expiry * 1000n < BigInt(Date.now()));
  const remaining = agent ? (agent.spendLimit > agent.spent ? agent.spendLimit - agent.spent : 0n) : 0n;
  const connectedIsAgent = Boolean(address && agentAddressInput.toLowerCase() === address.toLowerCase() && agentActive && !agentExpired);
  const connectedIsOwner = Boolean(address && agent && agent.owner.toLowerCase() === address.toLowerCase());
  const agentCanPay = agentActive && !agentExpired && remaining >= amount && amount > 0n;

  function reset(nextMode = mode) {
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setBlock(null);
  }

  async function assertPayable() {
    if (!aevumPayAddress || !validId) return;
    const s = await readContract(config, { address: aevumPayAddress, abi: aevumPayAbi, functionName: "statusOf", args: [invoiceId as Hex], chainId: appChain.id });
    if (Number(s) !== 0) throw new Error("This invoice can't be paid anymore — it was already paid, cancelled, refunded, or expired.");
  }

  async function relayPost(body: Record<string, unknown>): Promise<Hash> {
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    return data.hash;
  }

  async function payGasless(): Promise<Hash> {
    if (!address || !aevumPayAddress || !token.address || !validId) throw new Error("Connect your wallet first.");
    await assertPayable();
    const nonce = await readContract(config, { address: aevumPayAddress, abi: aevumPayAbi, functionName: "authorizationNonce", args: [invoiceId as Hex], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...aevumPayTypedData(appChain.id, token.address, { from: address, to: aevumPayAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    const hash = await relayPost({
      chainId: appChain.id,
      kind: "human",
      invoiceId,
      from: address,
      amount: amount.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      signature,
    });
    setStep(2);
    return hash;
  }

  async function payStandard(): Promise<Hash> {
    if (!address || !aevumPayAddress || !token.address || !validId) throw new Error("Connect your wallet first.");
    await assertPayable();
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, aevumPayAddress], chainId: appChain.id });
    if (allowance < amount) {
      const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [aevumPayAddress, amount], chainId: appChain.id });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    const { request } = await simulateContract(config, { account: address, address: aevumPayAddress, abi: aevumPayAbi, functionName: "pay", args: [invoiceId as Hex, amount], chainId: appChain.id });
    const hash = await writeContract(config, request);
    setStep(2);
    return hash;
  }

  async function payAsAgentDirect(): Promise<Hash> {
    if (!address || !aevumPayAddress || !validId) throw new Error("Connect your wallet first.");
    await assertPayable();
    const { request } = await simulateContract(config, { account: address, address: aevumPayAddress, abi: aevumPayAbi, functionName: "payAsAgent", args: [invoiceId as Hex, agentAddressInput as Hex], chainId: appChain.id });
    const hash = await writeContract(config, request);
    setStep(1);
    return hash;
  }

  async function payAsAgentGasless(): Promise<Hash> {
    if (!address || !aevumPayAddress || !token.address || !validId || !agent) throw new Error("Connect the owner's wallet first.");
    await assertPayable();
    const nonce = await readContract(config, { address: aevumPayAddress, abi: aevumPayAbi, functionName: "authorizationNonce", args: [invoiceId as Hex], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    // The OWNER signs (from = owner); the agent is named in the relay request.
    const signature = await signTypedData(config, {
      account: address,
      ...aevumPayTypedData(appChain.id, token.address, { from: address, to: aevumPayAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    const hash = await relayPost({
      chainId: appChain.id,
      kind: "agent",
      invoiceId,
      agentAddress: agent.agentAddress,
      from: address,
      amount: amount.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      signature,
    });
    setStep(1);
    return hash;
  }

  async function onPay() {
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      let hash: Hash;
      if (mode === "gasless") hash = await payGasless();
      else if (mode === "standard") hash = await payStandard();
      else if (connectedIsAgent) hash = await payAsAgentDirect();
      else hash = await payAsAgentGasless();
      setTxHash(hash);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setBlock(receipt.blockNumber);
      setStep(STEPS[mode].length);
      setPhase("done");
      toast(`Paid ${formatUnits(amount, token.decimals)} ${token.symbol}. Receipt is on-chain.`);
      invoice.refetch();
      status.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  async function onCreatorAction(action: "refund" | "cancel") {
    if (!address || !aevumPayAddress || !validId) return;
    setError(null);
    setPhase("working");
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: aevumPayAddress,
        abi: aevumPayAbi,
        functionName: action === "refund" ? "refund" : "cancelInvoice",
        args: [invoiceId as Hex],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setTxHash(hash);
      setPhase("done");
      invoice.refetch();
      status.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  const busy = phase === "working";
  const cta = (() => {
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (!aevumPayAddress) return "AevumPayHSK isn't configured on this network";
    if (!payable) return "This invoice can't be paid";
    if (phase === "done") return "Done — view receipt";
    if (busy) return ["Check your wallet…", "Waiting for relayer…", "Confirming…"][step] ?? "Working…";
    if (phase === "error") return "Try again";
    if (mode === "gasless") return `Sign & pay ${formatUnits(amount, token.decimals)} ${token.symbol}`;
    if (mode === "standard") return `Approve & pay ${formatUnits(amount, token.decimals)} ${token.symbol}`;
    if (connectedIsAgent) return `Pay as agent · ${formatUnits(amount, token.decimals)} ${token.symbol}`;
    return `Sign as owner · agent pays ${formatUnits(amount, token.decimals)} ${token.symbol}`;
  })();
  const ctaDisabled =
    !onChain || !aevumPayAddress || !payable || busy || (mode === "agent" && (!agentCanPay || (!connectedIsAgent && !connectedIsOwner)));

  if (!validId) {
    return (
      <main className="shell">
        <h1>Invoice not found</h1>
        <p className="lede">That invoice id isn&apos;t valid. Invoice ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  return (
    <main className="shell" style={{ maxWidth: 860 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Pay invoice</p>
          <h1>Invoice {invoiceLabel(invoiceId as Hex)}</h1>
          <p className="lede">Pay the exact amount, once. The chain is the receipt.</p>
        </div>
      </div>

      {!aevumPayAddress ? (
        <div className="card empty">
          No AevumPayHSK configured for {net.label}. Set <code>NEXT_PUBLIC_CHECKOUT_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
        </div>
      ) : invoice.isLoading ? (
        <div className="card empty">Reading the invoice from {net.chain.name}…</div>
      ) : invoice.isError || !inv ? (
        <div className="card stack">
          <span className="status-pill warn">Not found</span>
          <p style={{ color: "var(--text-muted)" }}>
            No invoice with this id exists on {net.chain.name}. Check the link — and that your wallet is on the right network.
          </p>
          <Link href="/invoices/new" className="btn secondary" style={{ alignSelf: "flex-start" }}>
            Create an invoice instead
          </Link>
        </div>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="Invoice" style={{ flex: "1 1 320px" }}>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className={`status-pill ${STATUS_TONE[derived]}`}>{STATUS_LABEL[derived]}</span>
              <span className="fine">{relativeDue(inv.dueAt)}</span>
            </div>
            <div className="receipt-amount">
              {formatUnits(amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            {inv.memo && <p style={{ color: "var(--text-2)" }}>“{inv.memo}”</p>}
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Seller</dt>
              <dd>{inv.creator}</dd>
              {inv.payer !== ZERO && (
                <>
                  <dt>Paid by</dt>
                  <dd>{inv.payer}</dd>
                  <dt>Paid at</dt>
                  <dd>{new Date(Number(inv.paidAt) * 1000).toLocaleString()}</dd>
                </>
              )}
              <dt>Due</dt>
              <dd>{formatDue(inv.dueAt)}</dd>
              <dt>Judge</dt>
              <dd>{inv.judge}</dd>
              {inv.paidAt !== 0n && (
                <>
                  <dt>Escrow release</dt>
                  <dd>
                    {inv.releaseAfter === 0n
                      ? "—"
                      : now >= Number(inv.releaseAfter)
                        ? `Ready — the creator can claim it now`
                        : `In ${Math.ceil((Number(inv.releaseAfter) - now) / 3600)}h (7 days after payment)`}
                  </dd>
                </>
              )}
              {derived === 2 && (
                <>
                  <dt>Dispute reason</dt>
                  <dd>{inv.reason || "—"}</dd>
                  <dt>Ruling</dt>
                  <dd>
                    {RULING_LABEL[inv.ruling as 0 | 1 | 2]}
                    {inv.ruling !== 0 && ` · appeal until ${new Date(Number(inv.appealUntil) * 1000).toLocaleString()}`}
                  </dd>
                  <dt>Judge bond</dt>
                  <dd>
                    {formatUnits(inv.judgeBond, token.decimals)} {token.symbol}
                  </dd>
                </>
              )}
              <dt>Invoice id</dt>
              <dd>{invoiceId}</dd>
            </dl>
            {isCreator && derived === 1 && (
              <button type="button" className="btn secondary" disabled={busy} onClick={() => onCreatorAction("refund")}>
                Refund the buyer
              </button>
            )}
            {isCreator && derived === 0 && (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => onCreatorAction("cancel")}>
                Cancel this invoice
              </button>
            )}
            {isCreator && (derived === 1 || derived === 0) && (
              <p className="fine">You created this invoice. A refund sends the USDC back to the payer; cancelling is final.</p>
            )}
            {payable && (
              <div style={{ borderTop: "1px solid var(--line)", paddingTop: 16, display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
                <p className="field-label" style={{ margin: 0 }}>Share this invoice</p>
                <QrCode value={payUrl} size={160} label={`QR code for invoice ${invoiceLabel(invoiceId as Hex)}`} />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <button
                    type="button"
                    className="copy-btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(payUrl);
                        toast("Payment link copied.");
                      } catch {
                        toast("Copy didn't work — select the link below instead.", "bad");
                      }
                    }}
                  >
                    Copy payment link
                  </button>
                  <Link href={`/receipts/${invoiceId}`} className="copy-btn" style={{ textDecoration: "none" }}>
                    View receipt
                  </Link>
                </div>
                <input className="field" readOnly value={payUrl} onFocus={(e) => e.target.select()} aria-label="Payment link" />
                <p className="fine">Anyone with the link — or the QR code — can pay. No account needed.</p>
              </div>
            )}
          </section>

          {payable && (
          <section className="card stack" aria-label="Payment" style={{ flex: "1.3 1 420px" }}>
            <div className="modes modes-3" role="radiogroup" aria-label="Payment mode">
              {(
                [
                  { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: gaslessAvailable ? "Sign once. A relayer submits it. You need no HSK." : "Off: the relayer isn't set up on this network." },
                  { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in HSK." },
                  { id: "agent", title: "As agent", tag: "payAsAgent", desc: "An AI agent pays from its owner's approval, inside its limit." },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  className="mode"
                  aria-checked={mode === m.id}
                  disabled={busy || (m.id === "gasless" && !gaslessAvailable) || !payable}
                  onClick={() => reset(m.id)}
                >
                  <span className="mode-top">
                    {m.title}
                    <span className="tag">{m.tag}</span>
                  </span>
                  <span className="mode-desc">{m.desc}</span>
                </button>
              ))}
            </div>

            {mode === "agent" && (
              <div>
                <label className="field-label" htmlFor="agent-address">Agent address</label>
                <input
                  id="agent-address"
                  className="field"
                  placeholder="0x…"
                  value={agentAddressInput}
                  disabled={busy}
                  onChange={(e) => setAgentAddressInput(e.target.value.trim())}
                />
                {agentLookup.isLoading ? (
                  <p className="field-hint">Reading the agent registry…</p>
                ) : agent && agent.owner !== ZERO ? (
                  <dl className="kv" style={{ fontSize: 13, marginTop: 12 }}>
                    <dt>Agent</dt>
                    <dd>{agent.name}</dd>
                    <dt>Owner</dt>
                    <dd>{agent.owner}</dd>
                    <dt>Spent / limit</dt>
                    <dd>
                      {formatUnits(agent.spent, token.decimals)} / {formatUnits(agent.spendLimit, token.decimals)} {token.symbol}
                    </dd>
                    <dt>Remaining</dt>
                    <dd>
                      {formatUnits(remaining, token.decimals)} {token.symbol}
                    </dd>
                    <dt>Expires</dt>
                    <dd>{new Date(Number(agent.expiry) * 1000).toLocaleString()}</dd>
                    <dt>Status</dt>
                    <dd>{agent.revoked ? "Revoked" : agentExpired ? "Expired" : "Active"}</dd>
                  </dl>
                ) : agentAddressInput.length === 42 ? (
                  <p className="field-hint">No agent is registered at this address on this network.</p>
                ) : null}
                {agent && agent.owner !== ZERO && !agentCanPay && payable && (
                  <div className="notice warn" role="status" style={{ marginTop: 12 }}>
                    <strong>This agent can&apos;t pay this invoice</strong>
                    <span>
                      {agent.revoked
                        ? "It was revoked by its owner."
                        : agentExpired
                          ? "Its session has expired."
                          : `Its remaining limit (${formatUnits(remaining, token.decimals)} ${token.symbol}) is below the invoice amount (${formatUnits(amount, token.decimals)} ${token.symbol}).`}
                    </span>
                  </div>
                )}
                {agent && agent.owner !== ZERO && agentCanPay && !connectedIsAgent && !connectedIsOwner && (
                  <p className="field-hint" style={{ marginTop: 12 }}>
                    Connect the agent&apos;s own wallet to pay directly, or the owner&apos;s wallet to sign a gasless agent payment.
                  </p>
                )}
              </div>
            )}

            <ol className="steps">
              {STEPS[mode].map((s, i) => {
                const done = step > i;
                const active = busy && step === i;
                return (
                  <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                    <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                    <div className="step-body">
                      <div className="step-top">
                        <span className="step-title">{s.title}</span>
                        <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                      </div>
                      <p className="step-who">{s.who}</p>
                    </div>
                  </li>
                );
              })}
            </ol>

            {error && (
              <div className="notice bad" role="alert">
                <strong>Payment didn&apos;t go through</strong>
                <span>{error}</span>
              </div>
            )}

            {phase === "done" && txHash && (
              <div className="notice good" role="status">
                <div className="row-between">
                  <strong>
                    Paid {formatUnits(amount, token.decimals)} {token.symbol}
                    {block !== null ? ` · confirmed in block ${block.toLocaleString("en-US")}` : ""}
                  </strong>
                  <span style={{ display: "flex", gap: 16 }}>
                    {hasExplorer && (
                      <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                        Explorer
                      </a>
                    )}
                    <Link href={`/receipts/${invoiceId}?tx=${txHash}&chain=${appChain.id}`}>View receipt</Link>
                  </span>
                </div>
              </div>
            )}

            <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay}>
              {busy && <span className="spinner" aria-hidden="true" />}
              {cta}
            </button>
            <p className="fine">
              {mode === "gasless"
                ? "The signature is valid for 10 minutes, for this exact amount, and only for this invoice."
                : mode === "standard"
                  ? "The approval is for the exact invoice amount, never unlimited."
                  : "The agent never touches the owner's key: it pays from the owner's on-chain approval, capped by its spend limit."}
            </p>
          </section>
          )}

          {!payable && (derived === 1 || derived === 2) && (
            <section className="card stack" aria-label="Escrow and dispute" style={{ flex: "1.3 1 420px" }}>
              <h2 style={{ fontSize: 18, margin: 0 }}>Escrow &amp; dispute</h2>
              <p className="sub" style={{ margin: 0 }}>
                {derived === 1
                  ? `This payment is escrowed in AevumPayHSK. The payer confirms delivery, or the creator claims it after the 7-day release timeout. Either side can open a dispute instead.`
                  : `This invoice is in dispute. The judge rules and stakes a bond of ${formatUnits(bond, token.decimals)} ${token.symbol}; either side can appeal inside 48 hours — an appeal slashes the whole bond and splits it between the parties.`}
              </p>
              {error && (
                <div className="notice bad" role="alert">
                  <strong>That didn&apos;t go through</strong>
                  <span>{error}</span>
                </div>
              )}
              {phase === "done" && txHash && (
                <div className="notice good" role="status">
                  <strong>Done.</strong>
                  {hasExplorer && (
                    <span>
                      {" "}
                      <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                        View on the explorer
                      </a>
                    </span>
                  )}
                </div>
              )}

              {derived === 1 && isPayer && (
                <button type="button" className="btn" disabled={disputeBusy !== null} onClick={() => onDisputeAction("confirm", "confirmDelivery", [invoiceId as Hex])}>
                  {disputeBusy === "confirm" ? "Working…" : "Confirm delivery — release escrow to the seller"}
                </button>
              )}
              {derived === 1 && isCreator && releaseReady && (
                <button type="button" className="btn" disabled={disputeBusy !== null} onClick={() => onDisputeAction("claim", "claimRelease", [invoiceId as Hex])}>
                  {disputeBusy === "claim" ? "Working…" : "Claim release — 7 days passed, no dispute"}
                </button>
              )}
              {derived === 1 && (isPayer || isCreator) && (
                <div>
                  <label className="field-label" htmlFor="dispute-reason">Open a dispute</label>
                  <input
                    id="dispute-reason"
                    className="field"
                    placeholder="What went wrong? (e.g. delivery never arrived)"
                    value={disputeReason}
                    disabled={disputeBusy !== null}
                    onChange={(e) => setDisputeReason(e.target.value)}
                  />
                  <div style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={disputeBusy !== null || disputeReason.trim().length === 0}
                      onClick={() => onDisputeAction("dispute", "openDispute", [invoiceId as Hex, disputeReason.trim()])}
                    >
                      {disputeBusy === "dispute" ? "Working…" : "Open dispute"}
                    </button>
                  </div>
                  <p className="fine">Opening a dispute freezes the escrow until the judge rules. The judge has 7 days; after that, either side can force a full refund.</p>
                </div>
              )}

              {derived === 2 && isJudge && inv.ruling === 0 && (
                <div>
                  <p className="field-label" style={{ margin: 0 }}>Rule as judge — stake {formatUnits(bond, token.decimals)} {token.symbol}</p>
                  <p className="fine">
                    Your bond is max(10% of the amount, 0.10 USDC). Rule honestly: if either side appeals within 48 hours, your whole bond is
                    slashed and split between them. If the ruling stands, you get your bond back plus a 1% fee.
                  </p>
                  <div className="modes modes-3" role="radiogroup" aria-label="Ruling" style={{ marginBottom: 12 }}>
                    {(
                      [
                        { id: "release", title: "Release", desc: "Seller delivered — release to the creator" },
                        { id: "refund", title: "Refund", desc: "Seller failed — refund to the payer" },
                      ] as const
                    ).map((r) => (
                      <button key={r.id} type="button" role="radio" className="mode" aria-checked={ruleChoice === r.id} disabled={disputeBusy !== null} onClick={() => setRuleChoice(r.id)}>
                        <span className="mode-top">{r.title}</span>
                        <span className="mode-desc">{r.desc}</span>
                      </button>
                    ))}
                  </div>
                  <button type="button" className="btn" disabled={disputeBusy !== null} onClick={onRule}>
                    {disputeBusy === "rule" ? "Working…" : `Rule: ${ruleChoice} · stake ${formatUnits(bond, token.decimals)} ${token.symbol}`}
                  </button>
                </div>
              )}

              {derived === 2 && appealOpen && (isPayer || isCreator) && (
                <div>
                  <button type="button" className="btn warn" disabled={disputeBusy !== null} onClick={() => onDisputeAction("appeal", "appeal", [invoiceId as Hex])}>
                    {disputeBusy === "appeal" ? "Working…" : "Appeal the ruling"}
                  </button>
                  <p className="fine">
                    An appeal ends the dispute immediately: the payer gets the amount + half the judge&apos;s bond, the creator gets the other
                    half, and the judge gets nothing. Appeal window closes {new Date(Number(inv.appealUntil) * 1000).toLocaleString()}.
                  </p>
                </div>
              )}
              {derived === 2 && rulingExecutable && (
                <div>
                  <button type="button" className="btn" disabled={disputeBusy !== null} onClick={() => onDisputeAction("execute", "executeRuling", [invoiceId as Hex])}>
                    {disputeBusy === "execute" ? "Working…" : "Execute the ruling"}
                  </button>
                  <p className="fine">The 48-hour appeal window has closed. Anyone can execute: the winner gets the amount minus a 1% judge fee, and the judge gets their bond back plus the fee.</p>
                </div>
              )}
              {derived === 2 && judgeSilent && (isPayer || isCreator) && (
                <div>
                  <button type="button" className="btn secondary" disabled={disputeBusy !== null} onClick={() => onDisputeAction("expired", "resolveExpiredDispute", [invoiceId as Hex])}>
                    {disputeBusy === "expired" ? "Working…" : "Force a full refund — judge silent for 7 days"}
                  </button>
                  <p className="fine">The judge never ruled within 7 days of the dispute, so either party can force a full refund to the payer. No bond exists, no fee.</p>
                </div>
              )}
              {!isConnected && <p className="fine">Connect a wallet to act on this invoice.</p>}
            </section>
          )}
        </div>
      )}
    </main>
  );
}
