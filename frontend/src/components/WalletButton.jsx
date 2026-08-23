import { useState } from "react";
import { useWallet } from "../hooks/useWallet";
import { shortAddress } from "../lib/wallet";

/**
 * Connect wallet button (masthead slot). Click toggles connect/disconnect;
 * WalletConnect QR or injected provider per lib/wallet.js.
 */
export function WalletButton({ onError }) {
  const { status, account, connect, disconnect } = useWallet();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    if (status === "connected") {
      disconnect();
      return;
    }
    setBusy(true);
    try {
      await connect();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "Wallet connection failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="btn-connect" onClick={onClick} disabled={busy}>
      <span
        className={`wallet-dot${status === "connected" ? " on" : ""}`}
        aria-hidden="true"
      />
      <span>
        {busy
          ? "Connecting\u2026"
          : status === "connected"
            ? shortAddress(account)
            : "Connect Wallet"}
      </span>
    </button>
  );
}
