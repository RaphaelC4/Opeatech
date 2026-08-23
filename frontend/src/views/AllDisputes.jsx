import { useEffect, useState } from "react";
import { client } from "../lib/genlayer";
import { notify } from "../lib/toast";
import { DisputeCard } from "../components/DisputeCard";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "resolved", label: "Resolved" },
];

/** All on-chain disputes, paged straight from get_disputes. */
export function AllDisputes({ tick, goto }) {
  const [summaries, setSummaries] = useState(null); // null = loading
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);

  async function load(reset) {
    try {
      setError("");
      if (reset) {
        setSummaries(null);
        setOffset(0);
      }
      const start = reset ? 0 : offset;
      if (reset) {
        const page = await client.disputesPage(0);
        setSummaries(page);
        setTotal(await client.totalDisputes());
        setOffset(page.length);
      } else {
        setMoreBusy(true);
        const page = await client.disputesPage(start);
        setSummaries((prev) => [...(prev || []), ...page]);
        setOffset(start + page.length);
        setTotal(await client.totalDisputes());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (reset) setSummaries([]);
    } finally {
      setMoreBusy(false);
    }
  }

  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const shown = (summaries || []).filter((d) => filter === "all" || d.status === filter);

  return (
    <div>
      <div className="disputes-header">
        <div className="disputes-title">On-chain Disputes</div>
        <div className="filter-row">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`filter-btn${filter === f.key ? " active" : ""}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {summaries === null && (
        <div aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div className="skl-row" key={i}>
              <div className="skeleton skl-line w-40" />
              <div className="skeleton skl-line w-60" />
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="empty-state">
          <h3>Could not read the contract</h3>
          <p>{error}</p>
        </div>
      )}

      {summaries !== null && !error && shown.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon">{"\u2696"}</div>
          <h3>No disputes found</h3>
          <p>{filter === "all" ? "Nothing has been filed on this contract yet." : "No disputes match the current filter."}</p>
        </div>
      )}

      <div className="dispute-list">
        {shown.map((d) => (
          <DisputeCard key={String(d.id)} dispute={d} onOpen={(id) => goto("detail", id)} />
        ))}
      </div>

      {summaries !== null && !error && summaries.length > 0 && summaries.length < total && (
        <div className="load-wrap">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={moreBusy}
            onClick={() => {
              load(false).catch((e) => notify(e.message || String(e), "error"));
            }}
          >
            {moreBusy ? "Loading\u2026" : `Load more (${summaries.length}/${total})`}
          </button>
        </div>
      )}
    </div>
  );
}
