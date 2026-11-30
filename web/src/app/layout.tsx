import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "AevumPay HSK — Stablecoin invoices for humans and AI agents", template: "%s · AevumPay HSK" },
  description:
    "Create a USDC invoice, share the link, get paid. AI agents pay autonomously with on-chain spending limits — revocable any time. On HSK Chain testnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          {children}
        </Providers>
      </body>
    </html>
  );
}
