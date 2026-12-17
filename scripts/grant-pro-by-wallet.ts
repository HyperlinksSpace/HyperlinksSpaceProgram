/**
 * One-shot / ops: grant Pro by registration wallet address.
 * Complimentary founder grant — does not write a paid sale row.
 * Usage:
 *   npx tsx scripts/grant-pro-by-wallet.ts <wallet> [months]
 */
import {
  findUsernamesByWalletAddress,
} from "../database/wallets.js";
import { syncAiFreeQuotaPro } from "../database/aiFreeQuota.js";
import { computeProExpiresAtIso } from "../shared/proExpiry.js";

async function main() {
  const wallet = (process.argv[2] ?? "").trim();
  const months = Math.max(1, Math.trunc(Number(process.argv[3]) || 1));
  if (!wallet) {
    console.error("Usage: npx tsx scripts/grant-pro-by-wallet.ts <wallet> [months]");
    process.exit(1);
  }
  const usernames = await findUsernamesByWalletAddress(wallet);
  if (usernames.length === 0) {
    console.error("wallet_not_found", wallet);
    process.exit(2);
  }
  const expiresAt = computeProExpiresAtIso({ months });
  for (const username of usernames) {
    await syncAiFreeQuotaPro({ username, expiresAt });
    console.log(
      JSON.stringify({
        ok: true,
        username,
        expiresAt,
        months,
        countedAsSale: false,
      }),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
