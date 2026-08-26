/**
 * OpeaTech -> GenLayer client.
 *
 * Talks to the deployed OpeaTech arbitration contract through genlayer-js.
 * All changes are signed by the connected wallet; reads come straight from
 * the contract. There are no mocks and no fallback demo data anywhere: an
 * unconfigured or unreachable chain is surfaced as a hard state, never as
 * fabricated content.
 */

import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { ensureStudionetChain } from "./wallet";

export const CONTRACT_ADDRESS = String(
  import.meta.env.VITE_GENLAYER_CONTRACT_ADDRESS || ""
).trim();

export const WEI_PER_GEN = 10n ** 18n;

// Mirrors the contract's validation constants (contracts/opeatech.py).
export const TITLE_MIN = 8;
export const TITLE_MAX = 120;
export const DESC_MIN = 20;
export const DESC_MAX = 4000;
export const EVIDENCE_DESC_MIN = 4;
export const EVIDENCE_DESC_MAX = 1000;
export const PAGE_SIZE = 50; // contract caps pages at 50
export const SCAN_MAX = 1000; // client-side full scan cap for stats / "My"

/** Render a wei amount as human-readable GEN. */
export const fmtGen = (wei) => {
  const v = BigInt(wei ?? 0n);
  const whole = v / WEI_PER_GEN;
  const frac = (v % WEI_PER_GEN).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
  return `${whole}.${frac || "0"} GEN`;
};

/** Parse a user-typed GEN amount (<=6 decimals) into wei. Null if invalid. */
export function parseGenToWei(input) {
  const s = String(input ?? "").trim();
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole || "0") * WEI_PER_GEN + BigInt((frac).padEnd(18, "0") || "0");
}

export const isValidAddress = (a) =>
  typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.trim());

export const sameAddress = (a, b) =>
  typeof a === "string" && typeof b === "string" &&
  a.toLowerCase() === b.toLowerCase();

export function timeAgo(ts) {
  const diff = Date.now() - Number(ts) * 1000;
  if (!(diff >= 0)) return "just now";
  const m = Math.floor(diff / 60000);
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  if (d > 0) return `${d}d ago`;
  if (h > 0) return `${h}h ago`;
  if (m > 0) return `${m}m ago`;
  return "just now";
}

/** Human string for ms remaining (appeal window countdown). */
export function fmtRemaining(ms) {
  if (ms <= 0) return "closed";
  const m = Math.floor(ms / 60000);
  const h = Math.floor(m / 60);
  if (h >= 1) return `${h}h ${m % 60}m left`;
  if (m >= 1) return `${m}m left`;
  return "<1m left";
}

async function runWrite(client, { functionName, args, value = 0n }) {
  const hash = await client.writeContract({
    address: contractAddress,
    functionName,
    args,
    value,
  });
  await client.waitForTransactionReceipt({
    hash,
    status: TransactionStatus.FINALIZED,
    interval: 2000,
    retries: 90,
  });
  return hash;
}

async function runRead(client, functionName, args) {
  return client.readContract({ address: contractAddress, functionName, args });
}

let contractAddress = "";

export class OpeaTechClient {
  constructor({ address = CONTRACT_ADDRESS } = {}) {
    this.address = address || "";
    this.live = Boolean(this.address);
    contractAddress = this.address;
  }

  base() {
    return import.meta.env.VITE_GENLAYER_RPC
      ? { chain: studionet, endpoint: import.meta.env.VITE_GENLAYER_RPC }
      : { chain: studionet };
  }

  readClient() {
    // Always pin the chain: genlayer-js defaults to localnet when only an
    // endpoint is given, which sends the wrong chainId in tx params.
    return createClient(this.base());
  }

  async writeClient(account, provider) {
    if (!account || !provider) {
      throw new Error("Connect a wallet before on-chain changes.");
    }
    await ensureStudionetChain(provider);
    return createClient({ ...this.base(), account, provider });
  }

  // ---- reads ---------------------------------------------------------------

  async totalDisputes() {
    return Number(await runRead(this.readClient(), "get_total_disputes", []));
  }

  /** One page of summaries in filing order. */
  async disputesPage(offset, limit = PAGE_SIZE) {
    const raw = await runRead(this.readClient(), "get_disputes", [
      Number(offset),
      Number(limit),
    ]);
    return Array.isArray(raw) ? raw : [];
  }

  /** Full record for one dispute; {} when unknown. */
  async getDispute(id) {
    const raw = await runRead(this.readClient(), "get_dispute", [Number(id)]);
    return raw && typeof raw === "object" ? raw : {};
  }

  async viewConfig() {
    return runRead(this.readClient(), "view_config", []);
  }

  /** All summaries up to SCAN_MAX — used for honest global stats and the
   * "My Disputes" filter. Testnet-scale volumes only; capped on purpose. */
  async allSummaries() {
    const total = await this.totalDisputes();
    const out = [];
    for (let offset = 0; offset < Math.min(total, SCAN_MAX); offset += PAGE_SIZE) {
      out.push(...(await this.disputesPage(offset, PAGE_SIZE)));
    }
    return { total, summaries: out };
  }

  // ---- writes ----------------------------------------------------------------

  validateFiling({ category, title, description, respondent, amountWei, evidenceDescription, evidenceUrl }) {
    if (!["freelance", "dao_governance", "marketplace"].includes(category)) {
      throw new Error("Pick a dispute category.");
    }
    if (!(TITLE_MIN <= title.length && title.length <= TITLE_MAX)) {
      throw new Error(`Title must be ${TITLE_MIN}-${TITLE_MAX} characters.`);
    }
    if (!(DESC_MIN <= description.length && description.length <= DESC_MAX)) {
      throw new Error(`Description must be ${DESC_MIN}-${DESC_MAX} characters.`);
    }
    if (!isValidAddress(respondent)) {
      throw new Error("Respondent must be a valid 0x… address.");
    }
    const wei = BigInt(amountWei ?? 0n);
    if (wei <= 0n) throw new Error("Amount at stake must be greater than zero.");
    if (evidenceDescription &&
        !(EVIDENCE_DESC_MIN <= evidenceDescription.length && evidenceDescription.length <= EVIDENCE_DESC_MAX)) {
      throw new Error(`Evidence description must be ${EVIDENCE_DESC_MIN}-${EVIDENCE_DESC_MAX} characters.`);
    }
    if (evidenceUrl) {
      if (!evidenceUrl.startsWith("https://")) {
        throw new Error("Evidence URL must be https:// (stronger source authentication)");
      }
      if (evidenceUrl.includes(" ")) throw new Error("Evidence URL must not contain spaces");
      try {
        const host = new URL(evidenceUrl).hostname.toLowerCase();
        if (!host || !host.includes(".") || host === "localhost" || host.startsWith("127.") || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("0.")) {
          throw new Error("Evidence URL host is not allowed");
        }
        if (host.startsWith("172.")) {
          const second = parseInt(host.split(".")[1], 10);
          if (16 <= second && second <= 31) throw new Error("Evidence URL host is not allowed");
        }
      } catch (e) {
        if (e.message.includes("not allowed") || e.message.includes("https://")) throw e;
        throw new Error("Evidence URL is not a valid https URL");
      }
    }
  }

  async fileDispute(args, account, provider) {
    this.validateFiling(args);
    const before = await this.totalDisputes();
    // The attached value IS the claimant stake (exact match enforced).
    await runWrite(await this.writeClient(account, provider), {
      functionName: "file_dispute",
      value: BigInt(args.amountWei),
      args: [
        args.category,
        args.title,
        args.description,
        args.respondent.trim(),
        BigInt(args.amountWei),
        args.evidenceDescription || "",
        args.evidenceUrl || "",
      ],
    });
    // Writes return only the tx hash; resolve the new id from the grown
    // count and verify the record really belongs to this claimant.
    const after = await this.totalDisputes();
    if (after <= before) throw new Error("File succeeded but no dispute appeared on-chain.");
    for (let id = after - 1; id >= before; id--) {
      const rec = await this.getDispute(id);
      if (sameAddress(rec.claimant, account)) return id;
    }
    throw new Error("Filed dispute could not be located on-chain — check My Disputes.");
  }

  async submitEvidence(id, description, url, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "submit_evidence",
      args: [Number(id), description, url || ""],
    });
  }

  /** Respondent locks an identical stake to defend the case. */
  async joinDispute(id, amountWei, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "join_dispute",
      args: [Number(id)],
      value: BigInt(amountWei),
    });
  }

  /** Signal that you are done submitting evidence and agree to close early. */
  async signalReady(id, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "signal_ready",
      args: [Number(id)],
    });
  }

  /** Permissionless default judgment once the evidence window passed. */
  async defaultJudgment(id, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "default_judgment",
      args: [Number(id)],
    });
  }

  /** Permissionless deterministic settlement after the appeal window. */
  async executeRuling(id, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "execute_ruling",
      args: [Number(id)],
    });
    return this.getDispute(id);
  }

  /** Triggers the ONE AI adjudication; validators fetch linked evidence
   * themselves. Resolves once FINALIZED with the fresh on-chain record. */
  async requestResolution(id, account, provider) {
    await runWrite(await this.writeClient(account, provider), {
      functionName: "request_resolution",
      args: [Number(id)],
    });
    return this.getDispute(id);
  }
}

export const client = new OpeaTechClient();
