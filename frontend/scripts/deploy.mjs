import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, createAccount } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");
function loadEnv(p) {
  try { return Object.fromEntries(readFileSync(p,"utf8").split("\n").filter(l=>l.includes("=")&&!l.trim().startsWith("#")).map(l=>[l.slice(0,l.indexOf("=")).trim(), l.slice(l.indexOf("=")+1).trim().replace(/^["']|["']$/g,"")])); } catch { return {}; }
}
const env = {...loadEnv(join(ROOT,".env")), ...loadEnv(join(ROOT,"frontend",".env")), ...process.env};
const pk = env.GENLAYER_PRIVATE_KEY || env.PRIVATE_KEY;
if (!pk) { console.error("Missing GENLAYER_PRIVATE_KEY in .env"); process.exit(1); }
const account = createAccount(pk);
const client = createClient({ chain: studionet, account });
const code = readFileSync(join(ROOT,"contracts","opeatech.py"), "utf8");
console.log("Deploying OpeaTech contract from", account.address, "code length", code.length);
const hash = await client.deployContract({ code, account });
console.log("Deploy tx:", hash);
import { TransactionStatus } from "genlayer-js/types";
const receipt = await client.waitForTransactionReceipt({ hash, status: TransactionStatus.FINALIZED, interval: 3000, retries: 60 });
console.log("Receipt:", JSON.stringify(receipt, (k,v)=>typeof v==="bigint"?v.toString():v, 2));
const addr = receipt.contractAddress || receipt.address || receipt.contract_address;
console.log("Deployed address:", addr);
