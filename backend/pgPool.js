import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, ".env") });

let pool = null;

export function parsePostgresConnectionConfig(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("SUPABASE_DATABASE_URL environment variable is not set.");
  }

  let protocol = "postgresql://";
  let rest = trimmed;
  if (trimmed.startsWith("postgresql://")) {
    rest = trimmed.slice("postgresql://".length);
  } else if (trimmed.startsWith("postgres://")) {
    protocol = "postgres://";
    rest = trimmed.slice("postgres://".length);
  } else {
    throw new Error("SUPABASE_DATABASE_URL must start with postgresql:// or postgres://");
  }

  const lastAtIdx = rest.lastIndexOf("@");
  if (lastAtIdx === -1) {
    throw new Error("SUPABASE_DATABASE_URL is missing credentials separator (@).");
  }

  const userInfo = rest.slice(0, lastAtIdx);
  const hostAndDb = rest.slice(lastAtIdx + 1);

  const firstColonIdx = userInfo.indexOf(":");
  const rawUser = firstColonIdx >= 0 ? userInfo.slice(0, firstColonIdx) : userInfo;
  const rawPassword = firstColonIdx >= 0 ? userInfo.slice(firstColonIdx + 1) : "";

  const decodeSafe = (val) => {
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  };

  const user = decodeSafe(rawUser);
  const password = decodeSafe(rawPassword);

  const parsedHostUrl = new URL(`${protocol}${hostAndDb}`);
  const host = parsedHostUrl.hostname;
  const port = Number(parsedHostUrl.port || 5432);
  const database = parsedHostUrl.pathname.replace(/^\//, "") || "postgres";

  return {
    user,
    password,
    host,
    port,
    database,
    ssl: { rejectUnauthorized: false },
  };
}

export function getPostgresConnectionSummary() {
  const raw = process.env.SUPABASE_DATABASE_URL?.trim() || "";
  if (!raw) {
    return {
      exists: false,
      user: null,
      host: null,
      port: null,
      database: null,
      hasPassword: false,
      passwordLength: 0,
    };
  }
  const cfg = parsePostgresConnectionConfig(raw);
  return {
    exists: true,
    user: cfg.user,
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    hasPassword: cfg.password.length > 0,
    passwordLength: cfg.password.length,
  };
}

export function getPostgresPool() {
  if (pool) return pool;
  const cfg = parsePostgresConnectionConfig(process.env.SUPABASE_DATABASE_URL);
  pool = new Pool(cfg);
  return pool;
}

export async function closePostgresPool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
