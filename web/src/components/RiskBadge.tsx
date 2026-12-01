"use client";

import type { RiskDecision } from "@/lib/risk";

const LABEL: Record<RiskDecision, string> = {
  allow: "Allowed",
  warn: "Warned",
  block: "Blocked",
};
const CLASS: Record<RiskDecision, string> = {
  allow: "status-pill good",
  warn: "status-pill warn",
  block: "status-pill bad",
};

export function RiskBadge({ decision, title }: { decision: RiskDecision; title?: string }) {
  return (
    <span className={CLASS[decision]} title={title}>
      <span className="dot" aria-hidden />
      Risk: {LABEL[decision]}
    </span>
  );
}

export function GradeBadge({ grade }: { grade: string }) {
  const cls =
    grade === "A" || grade === "B"
      ? "status-pill good"
      : grade === "C"
        ? "status-pill warn"
        : grade === "D" || grade === "E"
          ? "status-pill bad"
          : "pill";
  return <span className={cls}>Grade {grade}</span>;
}
