import { useEffect, useState } from "react";
import { client, sameAddress } from "../lib/genlayer";
import { useWallet } from "../hooks/useWallet";
import { DisputeCard } from "../components/DisputeCard";

/** Disputes where the connected address is claimant or respondent. */
export function MyDisputes({ tick, goto }) {
  const { status, account } = useWallet();
  const [loaded, setLoaded] = useState({ key: "", list: [], error: "" });
  const connected = status === "connected" && Boolean(account);
  const key = `${String(status)}|${String(account)}|${tick}`;

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    (async () => {
      try {
        const { summaries } = await client.allSummaries();
        if (cancelled) return;
        setLoaded({
          key,
          error: "",
          list: summaries.filter(
            (d) => sameAddress(d.claimant, account) || sameAddress(d.respondent, account)
          ),
        });
      } catch (err) {
        if (!cancelled) {
          setLoaded({ key, list: [], error: err instanceof Error ? err.message : String(err) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, connected, account]);

  if (!connected) {
    return (
      <div className="empty-state">
        <div className="empty-icon">{"\u2B21"}</div>
        <h3>Connect your wallet</h3>
        <p>Connect your wallet to view disputes you're involved in.</p>
      </div>
    );
  }

  if (loaded.key !== key) {
    return (
      <div aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div className="skl-row" key={i}>
            <div className="skeleton skl-line w-40" />
            <div className="skeleton skl-line w-60" />
          </div>
        ))}
      </div>
    );
  }

  if (loaded.error) {
    return (
      <div className="empty-state">
        <h3>Could not read the contract</h3>
        <p>{loaded.error}</p>
      </div>
    );
  }

  if (loaded.list.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-icon">{"\u2696"}</div>
        <h3>No disputes yet</h3>
        <p>You haven't filed or been named in any disputes.</p>
      </div>
    );
  }

  return (
    <div className="dispute-list">
      {loaded.list.map((d) => (
        <DisputeCard key={String(d.id)} dispute={d} onOpen={(id) => goto("detail", id)} />
      ))}
    </div>
  );
}
