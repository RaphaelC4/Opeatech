import { fmtGen, timeAgo } from "../lib/genlayer";
import { shortAddress } from "../lib/wallet";
import { CATEGORY_LABEL, STATUS_LABEL } from "../lib/labels";

/** One dispute row in a list — summary record from get_disputes. */
export function DisputeCard({ dispute, onOpen }) {
  const d = dispute;
  const evidenceCount =
    Number(d.claimant_evidence_count ?? 0) + Number(d.respondent_evidence_count ?? 0);
  return (
    <div
      className="dispute-card"
      onClick={() => onOpen(Number(d.id))}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && onOpen(Number(d.id))}
    >
      <div>
        <div className="dispute-card-top">
          <span className="dispute-id">#{String(d.id).padStart(4, "0")}</span>
          <span className={`category-badge cat-${d.category}`}>
            {CATEGORY_LABEL[d.category] || d.category}
          </span>
        </div>
        <div className="dispute-title">{d.title}</div>
        <div className="dispute-amount-sm">{fmtGen(d.amount_wei)}</div>
        <div className="dispute-meta">
          <span className="meta-item">{"\uD83D\uDCC1"} {evidenceCount} piece{evidenceCount !== 1 ? "s" : ""}</span>
          <span className="meta-item">{"\u23F1"} {timeAgo(d.created_at)}</span>
          <span className="meta-item">
            {"\uD83D\uDC65"} {shortAddress(d.claimant)} vs {shortAddress(d.respondent)}
          </span>
          <span className="meta-item">
            {"\uD83D\uDD12"} locked: {fmtGen(Number(d.locked_wei ?? 0))}
          </span>
        </div>
      </div>
      <div className="dispute-card-right">
        <span className={`status-pill status-${d.status}`}>
          {STATUS_LABEL[d.status] || d.status}
        </span>
        {Boolean(d.executed) && <span className="chip chip-green">settled</span>}
        {!d.executed && Boolean(d.defaulted) && <span className="chip chip-yellow">default win</span>}
        {d.status === "open" && !d.joined && <span className="chip">awaiting respondent</span>}
        <span className="amount-tag">{fmtGen(d.amount_wei)}</span>
      </div>
    </div>
  );
}
