import { getLogsChunked } from "./hsk";
import { getAbiItem, type Hex, type PublicClient } from "viem";
import { aevumPayAbi } from "./aevumPayAbi";

/** One row of on-chain activity, normalized across event types. */
export interface ActivityRow {
  kind:
    | "Paid"
    | "InvoiceCreated"
    | "Released"
    | "Refunded"
    | "InvoiceCancelled"
    | "DisputeOpened"
    | "DisputeRuled"
    | "DisputeAppealed"
    | "RulingExecuted"
    | "DisputeResolvedExpired"
    | "AgentPayment"
    | "AgentRegistered"
    | "AgentRevoked";
  invoiceId: Hex | null;
  actor: Hex | null;
  amount: bigint | null;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

const EVENT_NAMES = [
  "Paid",
  "InvoiceCreated",
  "Released",
  "Refunded",
  "InvoiceCancelled",
  "DisputeOpened",
  "DisputeRuled",
  "DisputeAppealed",
  "RulingExecuted",
  "DisputeResolvedExpired",
  "AgentPayment",
  "AgentRegistered",
  "AgentRevoked",
] as const;

type EventName = (typeof EVENT_NAMES)[number];

/**
 * All AevumPayHSK events in a block window, newest first. Reads in ≤1,000-block
 * chunks. `fromBlock` defaults to the deploy block when the caller passes it.
 */
export async function fetchActivity(
  client: PublicClient,
  address: Hex,
  fromBlock: bigint,
  toBlock: bigint,
  kinds: EventName[] = [...EVENT_NAMES],
): Promise<ActivityRow[]> {
  const out: ActivityRow[] = [];
  for (const name of kinds) {
    // getLogsChunked is generic over the event literal; a union-typed name
    // collapses its return type, so read the logs as plain data here.
    const logs = (await getLogsChunked(client, {
      address,
      event: getAbiItem({ abi: aevumPayAbi, name }),
      fromBlock,
      toBlock,
    })) as Array<{ args: Record<string, unknown>; blockNumber: bigint; transactionHash: Hex; logIndex: number }>;
    for (const l of logs) {
      const a = l.args as Record<string, unknown>;
      out.push({
        kind: name,
        invoiceId: (a.invoiceId as Hex | undefined) ?? null,
        actor: ((a.payer ?? a.creator ?? a.agent ?? a.owner ?? a.judge ?? a.appellant) as Hex | undefined) ?? null,
        amount: (a.amount as bigint | undefined) ?? null,
        blockNumber: l.blockNumber,
        transactionHash: l.transactionHash,
        logIndex: l.logIndex,
      });
    }
  }
  out.sort((x, y) => (y.blockNumber === x.blockNumber ? y.logIndex - x.logIndex : Number(y.blockNumber - x.blockNumber)));
  return out;
}

export interface CsvRow {
  [key: string]: string;
}

/** Build a CSV file (UTF-8, quoted) and trigger a browser download. */
export function downloadCsv(filename: string, columns: string[], rows: CsvRow[]) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [columns.map(esc).join(","), ...rows.map((r) => columns.map((c) => esc(r[c] ?? "")).join(","))];
  const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
