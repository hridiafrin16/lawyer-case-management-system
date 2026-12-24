import express from "express";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { getHearingReminders } from "../services/automation.js";

const router = express.Router();
router.use(requireAuth);

router.get(
  "/reminders",
  asyncHandler(async (req, res) => {
    res.json(await getHearingReminders());
  })
);

router.get(
  "/overdue",
  asyncHandler(async (req, res) => {
    const reminders = await getHearingReminders();
    res.json(reminders.overdue);
  })
);

function todayStr() {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
function tomorrowStr() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
function dateAfterDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function normalizeHearingTime(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const match = text.match(/^(\d{1,2}):([0-5]\d)/);
  if (!match) return text;
  const hours = Number(match[1]);
  if (hours > 23) return text;
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
}

// Today's hearing schedule
router.get(
  "/today",
  asyncHandler(async (req, res) => {
    const rows = await getAll(
      `SELECT hearings.*, cases.case_number, cases.court_name, clients.name AS client_name
       FROM hearings
       JOIN cases ON hearings.case_id = cases.id
       JOIN clients ON cases.client_id = clients.id
       WHERE hearings.hearing_date = $1
       ORDER BY hearings.hearing_date, (hearings.hearing_time IS NULL), hearings.hearing_time`,
      [todayStr()]
    );
    res.json(rows);
  })
);

// Tomorrow's hearings (reminder feed)
router.get(
  "/tomorrow",
  asyncHandler(async (req, res) => {
    const rows = await getAll(
      `SELECT hearings.*, cases.case_number, cases.court_name, clients.name AS client_name
       FROM hearings
       JOIN cases ON hearings.case_id = cases.id
       JOIN clients ON cases.client_id = clients.id
       WHERE hearings.hearing_date = $1
       ORDER BY hearings.hearing_date, (hearings.hearing_time IS NULL), hearings.hearing_time`,
      [tomorrowStr()]
    );
    res.json(rows);
  })
);

// Upcoming hearings (calendar view feed) - next N days
router.get(
  "/upcoming",
  asyncHandler(async (req, res) => {
    const days = parseInt(req.query.days || "30", 10);
    const endDate = dateAfterDays(
      Number.isFinite(days) ? Math.max(0, Math.min(days, 3650)) : 30
    );
    const rows = await getAll(
      `SELECT hearings.*, cases.case_number, cases.court_name, clients.name AS client_name
       FROM hearings
       JOIN cases ON hearings.case_id = cases.id
       JOIN clients ON cases.client_id = clients.id
       WHERE hearings.hearing_date BETWEEN $1 AND $2
       ORDER BY hearings.hearing_date, (hearings.hearing_time IS NULL), hearings.hearing_time`,
      [todayStr(), endDate]
    );
    res.json(rows);
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { case_id, hearing_date, hearing_time, purpose, outcome, next_hearing_date } =
      req.body;
    if (!case_id || !hearing_date) {
      return res.status(400).json({ error: "case_id and hearing_date are required" });
    }
    const normalizedHearingTime = normalizeHearingTime(hearing_time);
    const { rows } = await run(
      `INSERT INTO hearings (case_id, hearing_date, hearing_time, purpose, outcome, next_hearing_date)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        case_id,
        hearing_date,
        normalizedHearingTime ?? null,
        purpose || null,
        outcome || null,
        next_hearing_date || null,
      ]
    );
    res.status(201).json(rows[0]);
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM hearings WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Hearing not found" });
    const { hearing_date, hearing_time, purpose, outcome, next_hearing_date } = req.body;
    const normalizedHearingTime = normalizeHearingTime(hearing_time);
    const { rows } = await run(
      `UPDATE hearings
       SET hearing_date = $1, hearing_time = $2, purpose = $3, outcome = $4, next_hearing_date = $5
       WHERE id = $6
       RETURNING *`,
      [
        hearing_date ?? existing.hearing_date,
        normalizedHearingTime === undefined ? existing.hearing_time : normalizedHearingTime,
        purpose ?? existing.purpose,
        outcome ?? existing.outcome,
        next_hearing_date ?? existing.next_hearing_date,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM hearings WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Hearing not found" });
    await run("DELETE FROM hearings WHERE id = $1", [req.params.id]);
    res.json({ message: "Hearing deleted" });
  })
);

export default router;
