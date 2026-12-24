import path from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import {
  closePostgresPool,
  getPostgresConnectionSummary,
  getPostgresPool,
} from "../pgPool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SOURCE_PATH = path.resolve(__dirname, "..", "case_system.db");

const TABLES_IN_ORDER = [
  {
    name: "users",
    columns: ["id", "name", "email", "password_hash", "role", "created_at"],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "name", "email", "role"],
  },
  {
    name: "clients",
    columns: ["id", "name", "mobile", "address", "national_id", "created_at"],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "name"],
  },
  {
    name: "cases",
    columns: [
      "id",
      "case_number",
      "client_id",
      "case_type",
      "court_name",
      "judge_name",
      "opposite_party",
      "status",
      "outcome",
      "filed_date",
      "closed_date",
      "description",
      "created_at",
    ],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "case_number", "client_id", "status"],
  },
  {
    name: "hearings",
    columns: [
      "id",
      "case_id",
      "hearing_date",
      "hearing_time",
      "purpose",
      "outcome",
      "next_hearing_date",
      "created_at",
    ],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "case_id", "hearing_date"],
  },
  {
    name: "documents",
    columns: [
      "id",
      "case_id",
      "file_name",
      "stored_name",
      "doc_type",
      "uploaded_at",
    ],
    timestampColumns: ["uploaded_at"],
    sampleColumns: ["id", "case_id", "file_name"],
  },
  {
    name: "notes",
    columns: ["id", "case_id", "content", "created_at"],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "case_id"],
  },
  {
    name: "payments",
    columns: [
      "id",
      "client_id",
      "case_id",
      "amount_due",
      "amount_paid",
      "payment_date",
      "due_date",
      "note",
      "created_at",
    ],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "client_id", "case_id", "amount_due", "amount_paid"],
  },
  {
    name: "audit_log",
    columns: ["id", "user_id", "action", "entity", "entity_id", "created_at"],
    timestampColumns: ["created_at"],
    sampleColumns: ["id", "action"],
  },
];

function toUtcIsoTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
    return `${str.replace(" ", "T")}Z`;
  }
  return str;
}

async function runMigration() {
  const isDryRun = process.argv.includes("--dry-run");
  const isConfirmed = process.argv.includes("--confirm");

  if (!isDryRun && !isConfirmed) {
    console.log("Safety guard: no changes made.");
    console.log("Use --dry-run to validate source and destination without inserting:");
    console.log("  node scripts/migrate-sqlite-to-supabase.mjs --dry-run");
    console.log("Use --confirm to execute the one-time migration:");
    console.log("  node scripts/migrate-sqlite-to-supabase.mjs --confirm");
    process.exit(0);
  }

  const summary = getPostgresConnectionSummary();
  console.log("PostgreSQL target summary:", JSON.stringify(summary));
  if (!summary.exists) {
    console.error("ERROR: SUPABASE_DATABASE_URL is not set in backend/.env.");
    process.exit(1);
  }

  const sqlitePath = process.env.SQLITE_SOURCE_PATH?.trim() || DEFAULT_SOURCE_PATH;
  console.log(`Opening SQLite source (read-only): ${sqlitePath}`);
  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });

  const pool = getPostgresPool();
  const client = await pool.connect();

  try {
    // Gather source counts (read-only)
    const sourceCounts = {};
    for (const table of TABLES_IN_ORDER) {
      const row = sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table.name}`).get();
      sourceCounts[table.name] = row.c;
    }
    console.log("SQLite source counts:", JSON.stringify(sourceCounts));

    // Check destination tables exist and are empty
    const destCountsBefore = {};
    for (const table of TABLES_IN_ORDER) {
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS count FROM public.${table.name}`
      );
      destCountsBefore[table.name] = rows[0].count;
      if (rows[0].count > 0) {
        throw new Error(
          `Destination table public.${table.name} is not empty (${rows[0].count} rows). Aborting safely without modifying data.`
        );
      }
    }
    console.log("Supabase destination counts (before):", JSON.stringify(destCountsBefore));

    if (isDryRun) {
      console.log("[DRY RUN] Source DB, destination connectivity, all 8 tables, and emptiness verified. No rows were inserted.");
      return;
    }

    await client.query("BEGIN");

    // Insert in FK-safe order preserving original IDs
    for (const table of TABLES_IN_ORDER) {
      const selectSql = `SELECT ${table.columns.join(", ")} FROM ${table.name} ORDER BY id ASC`;
      const sourceRows = sqlite.prepare(selectSql).all();

      if (sourceRows.length === 0) {
        console.log(`Skipping ${table.name}: 0 rows`);
        continue;
      }

      const placeholders = table.columns.map((_, idx) => `$${idx + 1}`).join(", ");
      const insertSql = `INSERT INTO public.${table.name} (${table.columns.join(", ")}) VALUES (${placeholders})`;

      for (const row of sourceRows) {
        const values = table.columns.map((col) =>
          table.timestampColumns.includes(col) ? toUtcIsoTimestamp(row[col]) : row[col]
        );
        await client.query(insertSql, values);
      }

      console.log(`Inserted ${sourceRows.length} row(s) into public.${table.name}`);
    }

    // Reset PostgreSQL identity sequences
    for (const table of TABLES_IN_ORDER) {
      await client.query(
        `SELECT setval(
          pg_get_serial_sequence('public.${table.name}', 'id'),
          COALESCE((SELECT MAX(id) FROM public.${table.name}), 1),
          (SELECT COUNT(*) > 0 FROM public.${table.name})
        )`
      );
    }

    // Verify row counts match SQLite
    const targetCounts = {};
    for (const table of TABLES_IN_ORDER) {
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS count FROM public.${table.name}`
      );
      targetCounts[table.name] = rows[0].count;
      if (targetCounts[table.name] !== sourceCounts[table.name]) {
        throw new Error(
          `Row count mismatch on ${table.name}: expected ${sourceCounts[table.name]}, got ${targetCounts[table.name]}`
        );
      }
    }

    // Verify foreign-key integrity
    const fkChecks = [
      {
        label: "cases.client_id -> clients.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.cases c LEFT JOIN public.clients cl ON c.client_id = cl.id WHERE cl.id IS NULL",
      },
      {
        label: "hearings.case_id -> cases.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.hearings h LEFT JOIN public.cases c ON h.case_id = c.id WHERE c.id IS NULL",
      },
      {
        label: "documents.case_id -> cases.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.documents d LEFT JOIN public.cases c ON d.case_id = c.id WHERE c.id IS NULL",
      },
      {
        label: "notes.case_id -> cases.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.notes n LEFT JOIN public.cases c ON n.case_id = c.id WHERE c.id IS NULL",
      },
      {
        label: "payments.client_id -> clients.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.payments p LEFT JOIN public.clients cl ON p.client_id = cl.id WHERE cl.id IS NULL",
      },
      {
        label: "payments.case_id -> cases.id",
        sql: "SELECT COUNT(*)::int AS orphans FROM public.payments p LEFT JOIN public.cases c ON p.case_id = c.id WHERE p.case_id IS NOT NULL AND c.id IS NULL",
      },
    ];

    for (const check of fkChecks) {
      const { rows } = await client.query(check.sql);
      if (rows[0].orphans > 0) {
        throw new Error(
          `Foreign key integrity check failed (${check.label}): ${rows[0].orphans} orphan(s)`
        );
      }
    }

    // Verify representative records from populated tables
    const samples = {};
    for (const table of TABLES_IN_ORDER) {
      if (targetCounts[table.name] === 0) continue;
      const { rows } = await client.query(
        `SELECT ${table.sampleColumns.join(", ")} FROM public.${table.name} ORDER BY id ASC LIMIT 1`
      );
      samples[table.name] = rows[0] ?? null;
    }

    await client.query("COMMIT");
    console.log("Migration committed successfully.");
    console.log("Verified counts:", JSON.stringify(targetCounts));
    console.log("Representative records:", JSON.stringify(samples));
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error if no transaction active
    }
    console.error("Migration failed (transaction rolled back):", err.message);
    process.exitCode = 1;
  } finally {
    sqlite.close();
    client.release();
    await closePostgresPool();
  }
}

runMigration();
