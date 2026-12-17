/**
 * Grant Pro on production Neon (uses DATABASE_URL_PROD from .env).
 * Complimentary founder grant — does not write a paid sale row.
 * Usage:
 *   npx tsx scripts/grant-pro-prod.ts --username <user> [months]
 *   npx tsx scripts/grant-pro-prod.ts --wallet <UQ...> [months]
 */
import dotenv from "dotenv";
import { neon } from "@neondatabase/serverless";
import { computeProExpiresAtIso } from "../shared/proExpiry.js";

dotenv.config({ path: ".env" });

function normalizeUsername(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
}

async function main() {
  const url = (process.env.DATABASE_URL_PROD || process.env.DATABASE_URL || "").trim();
  if (!url) {
    console.error("DATABASE_URL_PROD / DATABASE_URL missing");
    process.exit(1);
  }
  const sql = neon(url);

  const args = process.argv.slice(2);
  let mode: "wallet" | "username" | null = null;
  let target = "";
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--wallet" || a === "--username") {
      mode = a === "--wallet" ? "wallet" : "username";
      target = args[++i] ?? "";
      continue;
    }
    rest.push(a);
  }
  // Legacy positional wallet
  if (!mode && rest[0] && rest[0].startsWith("UQ")) {
    mode = "wallet";
    target = rest.shift()!;
  }
  if (!mode || !target.trim()) {
    console.error(
      "Usage: npx tsx scripts/grant-pro-prod.ts --username <user> | --wallet <UQ> [months]",
    );
    process.exit(1);
  }

  const months = Math.max(1, Math.trunc(Number(rest[0]) || 1));

  console.log("db_host", new URL(url).hostname);

  let usernames: string[] = [];
  if (mode === "username") {
    usernames = [normalizeUsername(target)];
  } else {
    const rows = (await sql`
      SELECT DISTINCT telegram_username
      FROM wallets
      WHERE lower(wallet_address) = lower(${target.trim()})
      ORDER BY telegram_username ASC
      LIMIT 50
    `) as Array<{ telegram_username?: unknown }>;
    usernames = rows.map((r) => normalizeUsername(r.telegram_username)).filter(Boolean);
  }

  console.log("usernames", usernames);
  if (usernames.length === 0) {
    console.error("no users found");
    process.exit(2);
  }

  const expiresAt = computeProExpiresAtIso({ months });

  for (const username of usernames) {
    await sql`
      INSERT INTO user_ai_free_quota (username, tokens_used, pro_expires_at, updated_at)
      VALUES (${username}, 0, ${expiresAt}, NOW())
      ON CONFLICT (username) DO UPDATE SET
        pro_expires_at = CASE
          WHEN user_ai_free_quota.pro_expires_at IS NULL THEN EXCLUDED.pro_expires_at
          WHEN user_ai_free_quota.pro_expires_at > EXCLUDED.pro_expires_at
            THEN user_ai_free_quota.pro_expires_at
          ELSE EXCLUDED.pro_expires_at
        END,
        updated_at = NOW()
    `;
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

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
