import bcrypt from "bcryptjs";
import { getPostgresPool } from "./pgPool.js";

const pool = getPostgresPool();

export async function query(sql, params = []) {
  return pool.query(sql, params);
}

export async function getOne(sql, params = []) {
  const { rows } = await pool.query(sql, params);
  return rows[0] ?? null;
}

export async function getAll(sql, params = []) {
  const { rows } = await pool.query(sql, params);
  return rows;
}

export async function run(sql, params = []) {
  const result = await pool.query(sql, params);
  return {
    rows: result.rows,
    rowCount: result.rowCount ?? 0,
  };
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export async function initDatabase() {
  const countRow = await getOne("SELECT COUNT(*)::int AS c FROM public.users");
  if ((countRow?.c ?? 0) === 0) {
    const hash = bcrypt.hashSync("admin123", 10);
    await run(
      "INSERT INTO public.users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)",
      ["Advocate", "admin@example.com", hash, "advocate"]
    );
    console.log("Seeded default user -> email: admin@example.com  password: admin123");
  }
}

export default {
  query,
  getOne,
  getAll,
  run,
  asyncHandler,
  initDatabase,
};
