import {
  closePostgresPool,
  getPostgresConnectionSummary,
  getPostgresPool,
} from "../pgPool.js";

async function testConnection() {
  const summary = getPostgresConnectionSummary();
  console.log("Connection config summary:", JSON.stringify(summary));

  if (!summary.exists) {
    console.error(
      "ERROR: SUPABASE_DATABASE_URL is missing. Set it in backend/.env before running this check."
    );
    process.exit(1);
  }

  const pool = getPostgresPool();
  try {
    const info = await pool.query(
      "SELECT current_database() AS database_name, NOW() AS server_time"
    );
    console.log("PostgreSQL connection OK:", JSON.stringify(info.rows[0]));

    const tables = [
      "users",
      "clients",
      "cases",
      "hearings",
      "payments",
      "documents",
      "notes",
      "audit_log",
    ];
    const counts = {};
    for (const table of tables) {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.${table}`
      );
      counts[table] = res.rows[0].count;
    }
    console.log("Supabase table counts:", JSON.stringify(counts));
  } catch (err) {
    console.error("PostgreSQL connection failed:", err.message);
    process.exitCode = 1;
  } finally {
    await closePostgresPool();
  }
}

testConnection();
