import { useEffect, useRef, useState } from "react";
import { client, fmtGen } from "../lib/genlayer";
import { notify } from "../lib/toast";
import { DisputeCard } from "../components/DisputeCard";

const REDUCED_MOTION =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Count 0 -> target over ~500ms (Stat-Led reveal). Honest: no easing
 * theatre past half a second, instant under reduced motion. */
function useTick(targetText) {
  const [display, setDisplay] = useState(targetText);
  const fromRef = useRef(0);

  useEffect(() => {
    const target = Number(targetText);
    // Instant paths also go through rAF so effects never setState inline.
    if (!Number.isFinite(target)) {
      const id = requestAnimationFrame(() => setDisplay(targetText));
      return () => cancelAnimationFrame(id);
    }
    if (REDUCED_MOTION || target === 0) {
      const id = requestAnimationFrame(() => {
        setDisplay(targetText);
        fromRef.current = target;
      });
      return () => cancelAnimationFrame(id);
    }
    const from = fromRef.current;
    const start = performance.now();
    let raf;
    const step = (now) => {
      const t = Math.min((now - start) / 500, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(String(Math.round(from + (target - from) * eased)));
      if (t < 1) raf = requestAnimationFrame(step);
      else fromRef.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [targetText]);

  return display;
}

function splitGen(wei) {
  const v = BigInt(wei ?? 0n);
  const whole = v / 10n ** 18n;
  const frac = (v % 10n ** 18n).toString().padStart(18, "0").slice(0, 2).replace(/0+$/, "");
  return `${whole.toString()}${frac ? "." + frac : ""}`;
}

const STEPS = [
  {
    numeral: "I.",
    title: "Stakes are locked",
    body: "The claimant files and locks the disputed amount. The respondent matches it to defend the case — or loses by default judgment on the record.",
  },
  {
    numeral: "II.",
    title: "Evidence is fetched, not claimed",
    body: "Validators retrieve every linked source themselves and rule on what they actually read, reaching consensus on a single final verdict.",
  },
  {
    numeral: "III.",
    title: "Settlement is instant",
    body: "No appeals window, no re-rolls. Anyone can execute at once: the winner sweeps both stakes; splits and dismissals refund everyone their own.",
  },
];

export function Landing({ goto }) {
  const [stats, setStats] = useState(null); // null = loading
  const [error, setError] = useState("");
  const [recent, setRecent] = useState([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setError("");
        const { total, summaries } = await client.allSummaries();
        if (cancelled) return;
        setStats({
          total,
          settled: summaries.filter((d) => d.executed).length,
          open: summaries.filter((d) => !d.executed).length,
          lockedWei: summaries
            .filter((d) => !d.executed)
            .reduce((acc, d) => acc + Number(d.locked_wei ?? 0), 0),
        });
        setRecent(summaries.slice(-4).reverse());
      } catch (err) {
        if (!cancelled) {
          setStats({ total: 0, settled: 0, open: 0, lockedWei: 0 });
          setRecent([]);
          notify(err instanceof Error ? err.message : String(err), "error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const lockedNum = useTick(stats ? splitGen(stats.lockedWei) : "0");

  return (
    <>
      <section className="stat-hero view-enter">
        <div className="hero-figure">
          {stats ? lockedNum : "····"}
          <span className="unit">GEN</span>
        </div>
        <h1 className="hero-headline">in escrow right now, waiting on a verdict.</h1>
        <p className="hero-qualifier">
          Every dispute below is backed by two locked stakes. Validators fetch the linked evidence themselves —
          one ruling, settleable instantly by anyone. No appeals, no re-rolls.
        </p>
        <button type="button" className="cta-outline" onClick={() => goto("disputes")}>
          Enter the dockets →
        </button>
      </section>

      <section className="stats-strip" aria-label="Ledger totals">
        <div className="stat-cell">
          <div className="stat-num">{stats ? String(stats.total) : "·"}</div>
          <div className="stat-cap smallcaps">Disputes filed</div>
        </div>
        <div className="stat-cell">
          <div className="stat-num">{stats ? String(stats.settled) : "·"}</div>
          <div className="stat-cap smallcaps">Settled</div>
        </div>
        <div className="stat-cell">
          <div className="stat-num">{stats ? String(stats.open) : "·"}</div>
          <div className="stat-cap smallcaps">In escrow</div>
        </div>
        <div className="stat-cell">
          <div className="stat-num">{fmtGen(stats ? stats.lockedWei : 0)}</div>
          <div className="stat-cap smallcaps">Total value locked</div>
        </div>
      </section>

      {error && (
        <p className="hero-qualifier u-mt-md" role="alert">
          Could not reach the contract: {error}
        </p>
      )}

      <section aria-label="How it works">
        <div className="docket-steps">
          {STEPS.map((s) => (
            <article key={s.numeral} className="docket-step">
              <div className="step-numeral">{s.numeral}</div>
              <h2 className="step-title">{s.title}</h2>
              <p className="step-body">{s.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section aria-label="Live docket">
        <div className="section-head">
          <h2 className="section-title">The live docket</h2>
          <span className="smallcaps">Read straight from the contract</span>
        </div>
        <div className="live-docket">
          {!stats && (
            <div aria-busy="true">
              <div className="skl-row"><div className="skeleton skl-line w-60" /><div className="skeleton skl-line w-40" /></div>
              <div className="skl-row"><div className="skeleton skl-line w-75" /><div className="skeleton skl-line w-40" /></div>
            </div>
          )}
          {stats && recent.length === 0 && (
            <div className="empty-state">
              <div className="empty-icon">§ 1</div>
              <h3>The docket is empty</h3>
              <p>Nothing has been filed on this contract yet. The first dispute starts the record.</p>
            </div>
          )}
          {recent.map((d) => (
            <DisputeCard key={String(d.id)} dispute={d} onOpen={(id) => goto("detail", id)} />
          ))}
        </div>
        {stats && recent.length > 0 && (
          <button type="button" className="cta-outline u-mt-md" onClick={() => goto("disputes")}>
            View all dockets →
          </button>
        )}
      </section>

      <section className="cta-close">
        <p className="cta-close-line">Lock a stake. Link your proof. Let validators read it for themselves.</p>
        <button type="button" className="cta-solid u-mt-md" onClick={() => goto("file")}>
          File a dispute
        </button>
      </section>

      <footer className="footer-band">
        <span className="footer-wordmark">OpeaTech</span>
        <span className="smallcaps">Decentralized arbitration · GenLayer Studionet</span>
        <span className="data footer-contract smallcaps">{client.address}</span>
      </footer>
    </>
  );
}
