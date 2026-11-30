"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** Renders `value` as a QR code (dark modules on a light card, scannable by any phone camera). */
export function QrCode({ value, size = 180, label }: { value: string; size?: number; label?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    QRCode.toDataURL(value, { width: size * 2, margin: 1, color: { dark: "#0e0f12", light: "#ffffff" } })
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [value, size]);

  if (failed) return <p className="fine">Couldn&apos;t draw the QR code — copy the link below instead.</p>;
  if (!src) return <div className="qr-placeholder" style={{ width: size, height: size }} aria-label="Loading QR code…" />;
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt={label ?? `QR code for ${value}`}
      style={{ borderRadius: 12, background: "#fff", padding: 8, display: "block" }}
    />
  );
}
