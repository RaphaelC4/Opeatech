import { useState } from "react";
import { CONTRACT_ADDRESS } from "./lib/genlayer";
import { useWallet } from "./hooks/useWallet";
import { WalletButton } from "./components/WalletButton";
import { ToastHost, } from "./components/Toasts";
import { notify } from "./lib/toast";
import { Landing } from "./views/Landing";
import { AllDisputes } from "./views/AllDisputes";
import { FileDispute } from "./views/FileDispute";
import { MyDisputes } from "./views/MyDisputes";
import { DisputeDetail } from "./views/DisputeDetail";

const APP_NAV = [
  { key: "disputes", label: "Dockets" },
  { key: "file", label: "File" },
  { key: "my", label: "My Cases" },
];

function Masthead({ route, goto }) {
  const link = (key, label) => (
    <button
      key={key}
      type="button"
      className={`mast-link${route.view === key ? " active" : ""}`}
      onClick={() => goto(key)}
    >
      {label}
    </button>
  );

  return (
    <header className="masthead">
      <div className="mast-top">
        <div
          className="mast-wordmark"
          role="button"
          tabIndex={0}
          onClick={() => goto("landing")}
          onKeyDown={(e) => e.key === "Enter" && goto("landing")}
        >
          OpeaTech<span className="mast-dot">.</span>
        </div>
        <div className="mast-dateline">
          <span className="smallcaps">Decentralized Arbitration</span>
          <span className="smallcaps">GenLayer Studionet</span>
          <span className="smallcaps">One ruling · instantly settled</span>
        </div>
      </div>
      <div className="mast-controls">
        <nav className="mast-links" aria-label="Primary">
          {link("landing", "Front Page")}
          {APP_NAV.map((n) => link(n.key, n.label))}
        </nav>
        <WalletButton onError={(m) => notify(m, "error")} />
      </div>
    </header>
  );
}

export default function App() {
  const { status } = useWallet();
  const [route, setRoute] = useState({ view: "landing", id: null });
  const [tick, setTick] = useState(0);

  // Every successful write bumps the tick; views re-read the chain.
  const bump = () => setTick((t) => t + 1);
  const goto = (view, id = null) => {
    setRoute({ view, id });
    window.scrollTo(0, 0);
  };

  if (!CONTRACT_ADDRESS) {
    return (
      <>
        <a className="skip-link" href="#main">Skip to content</a>
        <Masthead route={{ view: "landing" }} goto={() => {}} />
        <main className="app" id="main">
          <div className="form-card view-enter u-mt-xl">
            <div className="form-title">Contract not configured</div>
            <div className="form-subtitle">
              This app talks exclusively to a deployed OpeaTech contract — there is
              no demo mode. Deploy <code>contracts/opeatech.py</code> from GenLayer
              Studio, then set <code>VITE_GENLAYER_CONTRACT_ADDRESS</code> in{" "}
              <code>frontend/.env</code> and restart the dev server.
            </div>
            <pre className="setup-code">{`cd frontend
cp .env.example .env
# .env: VITE_GENLAYER_CONTRACT_ADDRESS=0x…`}</pre>
          </div>
        </main>
        <ToastHost />
      </>
    );
  }

  const inApp = route.view !== "landing";

  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <Masthead route={route} goto={goto} />
      <main className="app" id="main">
        <div className="view-enter" key={`${route.view}-${route.id ?? ""}`}>
          {route.view === "landing" && <Landing goto={goto} />}
          {route.view === "disputes" && <AllDisputes tick={tick} goto={goto} />}
          {route.view === "file" && <FileDispute bump={bump} goto={goto} />}
          {route.view === "my" && <MyDisputes tick={tick} goto={goto} />}
          {route.view === "detail" && (
            <DisputeDetail id={route.id} tick={tick} bump={bump} goto={goto} />
          )}
        </div>

        {inApp && status !== "connected" && route.view !== "file" && (
          <p className="connect-nudge">
            Connect your wallet to file disputes, join cases and settle rulings.
          </p>
        )}
      </main>
      <ToastHost />
    </>
  );
}
