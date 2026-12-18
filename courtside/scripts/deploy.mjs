#!/usr/bin/env node
/**
 * Deploy the site: apply the database migrations it hasn't had yet, then
 * build and publish. `npm run deploy` runs this.
 *
 *   node scripts/deploy.mjs              migrations on the live database, then deploy
 *   node scripts/deploy.mjs --dry-run    say what would be applied; change nothing
 *   node scripts/deploy.mjs --local      migrations on the local database only (wrangler dev); no deploy
 *   node scripts/deploy.mjs --no-deploy  migrations only
 *
 * Migrations are the .sql files in migrations/, applied in name order
 * (they start with a date), each once. Which have run is kept in the
 * database itself, in `_migrations`, so it doesn't matter which machine
 * deploys.
 *
 * Migrations from before this script were run by hand and some can't run
 * twice (ALTER TABLE ... ADD COLUMN). A migration that fails only because
 * its change is already there ("duplicate column", "already exists") is
 * recorded as applied; any other failure stops here, before the deploy,
 * so new code never goes out over a database it doesn't fit.
 *
 * The account comes from CLOUDFLARE_ACCOUNT_ID, else the one below.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DB = "vme-site";
const ACCOUNT = "b171c56022b69ba063253a0aae303c6d";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const local = args.has("--local");
const deploy = !local && !dryRun && !args.has("--no-deploy");
const where = local ? "--local" : "--remote";

process.env.CLOUDFLARE_ACCOUNT_ID ||= ACCOUNT;

/** A tool from node_modules, run by this same Node (no shell, so no
 *  quoting trouble on Windows). */
const tool = (path) => (toolArgs, opts) => run(process.execPath, [join(root, "node_modules", path), ...toolArgs], opts);
const wrangler = tool("wrangler/bin/wrangler.js");
const tsc = tool("typescript/bin/tsc");
const vite = tool("vite/bin/vite.js");

/** Run a command in the project folder; its output, or throw with it. */
function run(cmd, cmdArgs, { quiet = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, encoding: "utf8", stdio: quiet ? "pipe" : "inherit" });
  if (r.status !== 0) {
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    const err = new Error(`${cmdArgs.slice(1, 4).join(" ")} failed (exit ${r.status})`);
    err.output = out;
    throw err;
  }
  return r.stdout ?? "";
}

/** One SQL statement on the database; its rows. */
function sql(command) {
  const out = wrangler(["d1", "execute", DB, where, "--json", "--command", command], { quiet: true });
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  return parsed[0]?.results ?? [];
}

const ALREADY = /duplicate column|already exists/i;

function main() {
  const files = readdirSync(join(root, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  console.log(`Database ${DB} (${local ? "local" : "live"}): ${files.length} migration file(s).`);
  if (!dryRun) {
    sql("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL, note TEXT)");
  }
  let applied = new Set();
  try {
    applied = new Set(sql("SELECT name FROM _migrations").map((r) => r.name));
  } catch (e) {
    if (!dryRun) throw e; // no table yet: in a dry run, nothing has been recorded
  }
  const todo = files.filter((f) => !applied.has(f));
  if (!todo.length) console.log("  Nothing new.");

  for (const f of todo) {
    if (dryRun) {
      console.log(`  would apply ${f}`);
      continue;
    }
    let note = null;
    try {
      wrangler(["d1", "execute", DB, where, "--file", `migrations/${f}`], { quiet: true });
      console.log(`  applied ${f}`);
    } catch (e) {
      if (!ALREADY.test(e.output ?? "")) {
        console.error(`  ${f} FAILED - stopping before the deploy.\n${(e.output ?? "").trim()}`);
        process.exit(1);
      }
      note = "already in place";
      console.log(`  ${f}: already in place, recorded`);
    }
    sql(`INSERT INTO _migrations (name, applied_at, note) VALUES ('${f.replace(/'/g, "''")}', ${Date.now()}, ${note ? `'${note}'` : "NULL"})`);
  }

  if (!deploy) {
    console.log(dryRun ? "Dry run: nothing changed." : "Migrations done; not deploying.");
    return;
  }
  console.log("Building and deploying the site...");
  // What `npm run build` does.
  tsc(["-b"]);
  vite(["build"]);
  wrangler(["pages", "deploy"]);
}

try {
  main();
} catch (e) {
  console.error(e.message);
  if (e.output) console.error(e.output.trim());
  process.exit(1);
}
