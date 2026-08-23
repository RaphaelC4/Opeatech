import { useEffect, useState } from "react";
import { CONTRACT_ADDRESS, client, fmtGen } from "./lib/genlayer";
import { useWallet } from "./hooks/useWallet";
import { WalletButton } from "./components/WalletButton";
import { ToastHost } from "./components/Toasts";
import { notify } from "./lib/toast";
import { AllDisputes } from "./views/AllDisputes";
import { FileDispute } from "./views/FileDispute";
import { MyDisputes } from "./views/MyDisputes";
import { DisputeDetail } from "./views/DisputeDetail";

const TABS = [
  { key: "disputes", label: "All Disputes" },
  { key: "file", label: "File Dispute" },
  { key: "my", label: "My Disputes" },
];

function fmtAvg(secondsList) {
  if (!secondsList.length) return "\u2014";
  const avgS = secondsList.reduce((a, b) => a + b, 0) / secondsList.length;
  if (avgS < 90) return `~${Math.round(avgS)}s`;
  const h = avgS / 3600;
  return h >= 1 ? `~${h.toFixed(1)}h` : `~${Math.round(avgS / 60)}m`;
}

export default function App() {
  const { status } = useWallet();
  const [route, setRoute] = useState({ view: "disputes", id: null });
  const [tick, setTick] = useState(0);
  const [stats, setStats] = useState(null); // null = loading

  // Every successful write bumps the tick; views re-read the chain.
  const bump = () => setTick((t) => t + 1);
  const goto = (view, id = null) => {
    setRoute({ view, id });
    window.scrollTo(0, 0);
  };

  useEffect(() => {
    if (!CONTRACT_ADDRESS) return;
    let cancelled = false;
    (async () => {
      try {
        const { summaries } = await client.allSummaries();
        if (cancelled) return;
        const resolvedAges = summaries
          .filter((d) => d.status === "resolved" && Number(d.resolved_at) > 0)
          .map((d) => Number(d.resolved_at) - Number(d.created_at))
          .filter((s) => s > 0);
        setStats({
          total: summaries.length,
          resolved: summaries.filter((d) => d.executed).length,
          open: summaries.filter((d) => !d.executed).length,
          lockedWei: summaries
            .filter((d) => !d.executed)
            .reduce((acc, d) => acc + Number(d.locked_wei ?? 0), 0),
          avg: fmtAvg(resolvedAges),
        });
      } catch (err) {
        if (!cancelled) {
          setStats({ total: 0, resolved: 0, open: 0, lockedWei: 0, avg: "\u2014" });
          notify(
            err instanceof Error ? err.message : String(err),
            "error"
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tick]);

  if (!CONTRACT_ADDRESS) {
    return (
      <>
        <Nav />
        <div className="app">
          <div className="form-card" style={{ marginTop: 48 }}>
            <div className="form-title">Contract not configured</div>
            <div className="form-subtitle">
              This app talks exclusively to a deployed OpeaTech contract — there is
              no demo mode. Deploy{" "}
              <code>contracts/opeatech.py</code> from GenLayer Studio, then set{" "}
              <code>VITE_GENLAYER_CONTRACT_ADDRESS</code> in{" "}
              <code>frontend/.env</code> and restart the dev server.
            </div>
            <pre className="setup-code">{`cd frontend
cp .env.example .env
# .env: VITE_GENLAYER_CONTRACT_ADDRESS=0x…`}</pre>
          </div>
        </div>
        <ToastHost />
      </>
    );
  }

  return (
    <>
      <Nav />
      <div className="app">
        <div className="hero">
          <div className="hero-tag">{"\u2696"} Powered by GenLayer AI Consensus</div>
          <h1>
            Disputes resolved
            <br />
            <span>by intelligence.</span>
          </h1>
          <p>
            AI-powered arbitration for freelance contracts, DAO governance, and
            marketplace transactions — settled trustlessly on-chain.
          </p>

          <div className="hero-stats">
            <div className="stat-card">
              <span className="stat-value">{stats ? stats.total : "\u2026"}</span>
              <div className="stat-label">Total Disputes</div>
            </div>
            <div className="stat-card">
              <span className="stat-value">{stats ? stats.resolved : "\u2026"}</span>
              <div className="stat-label">Settled</div>
            </div>
            <div className="stat-card">
              <span className="stat-value">{stats ? stats.open : "\u2026"}</span>
              <div className="stat-label">In Escrow</div>
            </div>
            <div className="stat-card">
              <span className="stat-value">{stats ? fmtGen(stats.lockedWei) : "\u2026"}</span>
              <div className="stat-label">GEN Locked</div>
            </div>
            <div className="stat-card">
              <span className="stat-value">{stats ? stats.avg : "\u2026"}</span>
              <div className="stat-label">Avg Resolution</div>
            </div>
          </div>
        </div>

        <div className="tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`tab${route.view === t.key ? " active" : ""}`}
              onClick={() => goto(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {route.view === "disputes" && <AllDisputes tick={tick} goto={goto} />}
        {route.view === "file" && (
          <FileDispute bump={bump} goto={goto} />
        )}
        {route.view === "my" && <MyDisputes tick={tick} goto={goto} />}
        {route.view === "detail" && (
          <DisputeDetail id={route.id} tick={tick} bump={bump} goto={goto} />
        )}

        {status !== "connected" && route.view !== "file" && (
          <div className="connect-nudge">
            {"\u2B21"} Connect your wallet to file disputes, submit evidence and trigger
            AI resolutions.
          </div>
        )}
      </div>
      <ToastHost />
    </>
  );
}

function Nav() {
  return (
    <nav>
      <div className="logo">
        <div className="logo-dot" /> OpeaTech
      </div>
      <div className="nav-right">
        <span className="badge badge-genlayer">GenLayer</span>
        <span className="badge badge-testnet">Testnet Studionet</span>
        <WalletButton onError={(m) => notify(m, "error")} />
      </div>
    </nav>
  );
}
