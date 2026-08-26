/**
 * OpeaTech LIVE end-to-end acceptance run — ZERO simulations.
 *
 * Drives the real deployed contract on Studionet with real transactions:
 * real stakes leave two wallets, REAL GenLayer validators fetch the REAL
 * evidence page, real LLMs rule under comparative consensus, and the
 * recorded payouts are read back from chain. This is the no-mock proof that
 * complements the (simulated-externals) pytest suite.
 *
 * Required configuration — either process env or repo-root .env:
 *   GENLAYER_PRIVATE_KEY              claimant's funded private key
 *   GENLAYER_RESPONDENT_PRIVATE_KEY   respondent's funded private key
 *   EVIDENCE_URL                      public page whose content decides the
 *                                     case — e.g. a raw GitHub file whose
 *                                     text clearly admits non-payment on
 *                                     the respondent's side
 *   OPEATECH_CONTRACT_ADDRESS         deployed v2.5 contract (falls back to
 *                                     frontend/.env VITE_GENLAYER_CONTRACT_ADDRESS)
 * Optional:
 *   AMOUNT_GEN                        stake per side in whole GEN (default 1)
 *
 * Usage:  node scripts/e2e-live.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createClient, createAccount } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = join(__dirname, "..");
const ROOT_DIR = join(FRONTEND_DIR, "..");

function loadDotEnv(path) {
  try {
    const out = {};
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const k = t.slice(0, t.indexOf("=")).trim();
      const v = t.slice(t.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
      if (!(k in out)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

const rootEnv = loadDotEnv(join(ROOT_DIR, ".env"));
const feEnv = loadDotEnv(join(FRONTEND_DIR, ".env"));

function requireEnv(key, fallbacks = []) {
  const v = process.env[key] ?? rootEnv[key] ?? fallbacks.find(Boolean);
  if (!v) {
    console.error(`\nMissing ${key}. Add it to the repo-root .env (gitignored):\n` +
      `  ${key}=...\n`);
    process.exit(1);
  }
  return v;
}

const CONTRACT_ADDRESS =
  process.env.OPEATECH_CONTRACT_ADDRESS ?? rootEnv.OPEATECH_CONTRACT_ADDRESS ??
  feEnv.VITE_GENLAYER_CONTRACT_ADDRESS ?? "";
if (!/^0x[0-9a-fA-F]{40}$/.test(CONTRACT_ADDRESS)) {
  console.error("Missing/invalid contract address (OPEATECH_CONTRACT_ADDRESS).");
  process.exit(1);
}

const CLAIMANT_KEY = requireEnv("GENLAYER_PRIVATE_KEY");
const RESPONDENT_KEY = requireEnv("GENLAYER_RESPONDENT_PRIVATE_KEY");
const EVIDENCE_URL = requireEnv("EVIDENCE_URL", ["https://example.com/non-payment-admission"]);
if (!EVIDENCE_URL.startsWith("https://")) {
  console.error("EVIDENCE_URL must be https:// — stronger source authentication (http blocked).");
  process.exit(1);
}
const AMOUNT_WEI = BigInt(process.env.AMOUNT_GEN || "1") * 10n ** 18n;

const claimant = createAccount(CLAIMANT_KEY);
const respondent = createAccount(RESPONDENT_KEY);
if (claimant.address.toLowerCase() === respondent.address.toLowerCase()) {
  console.error("Claimant and respondent keys must differ (the contract enforces this too).");
  process.exit(1);
}

const base = () => ({ chain: studionet });

async function write(client, functionName, args, value = 0n, label) {
  process.stdout.write(`[${label}] sending ${functionName}…`);
  const hash = await client.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value,
  });
  await client.waitForTransactionReceipt({
    hash,
    status: TransactionStatus.FINALIZED,
    interval: 5000,
    retries: 240, // consensus + live page fetches can take minutes
  });
  console.log(` ok (${hash.slice(0, 18)}…)`);
}

async function read(functionName, args = []) {
  // Fresh client each time: pure reads need no account.
  const c = createClient(base());
  return c.readContract({ address: CONTRACT_ADDRESS, functionName, args });
}

const fmtGen = (wei) => `${Number(BigInt(wei ?? 0n)) / 1e18} GEN`;

async function main() {
  console.log(`OpeaTech live E2E\n  contract : ${CONTRACT_ADDRESS}\n  claimant : ${claimant.address}\n  respondent: ${respondent.address}\n  stake    : ${fmtGen(AMOUNT_WEI)} each\n  evidence : ${EVIDENCE_URL}\n`);

  // 0. Preflight: reachable + v2.5 shape.
  const cfg = await read("view_config");
  if (!cfg || cfg.evidence_window_seconds === undefined) {
    throw new Error("view_config lacks evidence_window_seconds — this is not the v2.5 contract.");
  }

  const before = Number(await read("get_total_disputes"));
  const expectedId = before; // ids are sequential

  // 1. Claimant files and locks the stake.
  await write(
    createClient({ ...base(), account: claimant }),
    "file_dispute",
    ["freelance",
     "Live E2E: unpaid audit invoice",
     "Acceptance run: the linked evidence page contains an admission of non-payment by the respondent.",
     respondent.address,
     AMOUNT_WEI,
     "The linked source is authoritative for this run.",
     EVIDENCE_URL],
    AMOUNT_WEI,
    "file"
  );

  // 2. Respondent joins and locks the matching stake.
  await write(
    createClient({ ...base(), account: respondent }),
    "join_dispute",
    [expectedId],
    AMOUNT_WEI,
    "join"
  );

  // 3. Both parties signal ready to close the evidence window early
  // (steward: full window enforced unless bilateral agreement).
  await write(createClient({ ...base(), account: claimant }), "signal_ready", [expectedId], 0n, "ready-claimant");
  await write(createClient({ ...base(), account: respondent }), "signal_ready", [expectedId], 0n, "ready-respondent");

  // 4. The ONE ruling — validators fetch EVIDENCE_URL themselves (prompt-isolated).
  await write(
    createClient({ ...base(), account: claimant }),
    "request_resolution",
    [expectedId],
    0n,
    "resolve"
  );

  const rec = await read("get_dispute", [expectedId]);
  console.log(`\n[verdict] ${rec.verdict}\n[reasoning] ${rec.reasoning}\n`);
  if (!["CLAIMANT_WINS", "RESPONDENT_WINS", "SPLIT_DECISION", "DISMISSED"].includes(rec.verdict)) {
    throw new Error("On-chain verdict outside the allowed set.");
  }

  // 5. Immediate permissionless settlement.
  await write(createClient({ ...base(), account: claimant }), "execute_ruling", [expectedId], 0n, "execute");

  const fin = await read("get_dispute", [expectedId]);
  const sc = BigInt(fin.claimant_stake_wei), sr = BigInt(fin.respondent_stake_wei);
  const expectC = rec.verdict === "CLAIMANT_WINS" ? sc + sr : rec.verdict === "RESPONDENT_WINS" ? 0n : sc;
  const expectR = rec.verdict === "CLAIMANT_WINS" ? 0n : rec.verdict === "RESPONDENT_WINS" ? sc + sr : sr;
  console.log(`[payouts] claimant ${fmtGen(fin.payout_claimant_wei)} / respondent ${fmtGen(fin.payout_respondent_wei)} (recorded on-chain)`);
  if (BigInt(fin.payout_claimant_wei) !== expectC || BigInt(fin.payout_respondent_wei) !== expectR) {
    throw new Error(`Payout legs mismatch expectation for ${rec.verdict}`);
  }
  if (!fin.executed) throw new Error("executed flag not set.");

  console.log("\nLIVE E2E PASSED — real fetch-based ruling, immediate settlement, correct payout legs.");
}

main().catch((err) => {
  console.error("\nLIVE E2E FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
