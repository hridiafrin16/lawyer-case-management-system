import express from "express";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import {
  calculateCaseAttention,
  getCasesNeedingAttention,
} from "../services/caseAttention.js";
import { getHearingReminders, getPaymentStatus } from "../services/automation.js";

const router = express.Router();
router.use(requireAuth);

const VALID_STATUSES = ["Running", "Pending", "Closed"];
const VALID_OUTCOMES = ["Not decided", "Won", "Lost", "Settled", "Withdrawn"];

function toIsoEventDate(value) {
  if (value instanceof Date) return value.toISOString();
  return value;
}

async function buildCaseTimeline(caseId) {
  const caseRecord = await getOne(
    "SELECT id, case_number, case_type, filed_date, created_at FROM cases WHERE id = $1",
    [caseId]
  );
  if (!caseRecord) return null;

  const events = [
    {
      id: `case-${caseRecord.id}`,
      event_type: "CASE_CREATED",
      event_date: toIsoEventDate(caseRecord.filed_date || caseRecord.created_at),
      title: caseRecord.filed_date ? "Case filed" : "Case created",
      description: `Case ${caseRecord.case_number} · ${caseRecord.case_type}`,
      metadata: {
        case_id: caseRecord.id,
        case_number: caseRecord.case_number,
        case_type: caseRecord.case_type,
        filed_date: caseRecord.filed_date,
      },
    },
  ];

  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

  const [hearings, documents, payments, notes] = await Promise.all([
    getAll(
      `SELECT id, hearing_date, hearing_time, purpose, outcome, next_hearing_date
       FROM hearings WHERE case_id = $1`,
      [caseId]
    ),
    getAll(
      `SELECT id, file_name, doc_type, uploaded_at
       FROM documents WHERE case_id = $1`,
      [caseId]
    ),
    getAll(
      `SELECT id, amount_due, amount_paid, payment_date, due_date, note, created_at
       FROM payments WHERE case_id = $1`,
      [caseId]
    ),
    getAll("SELECT id, content, created_at FROM notes WHERE case_id = $1", [caseId]),
  ]);

  for (const hearing of hearings) {
    const future = hearing.hearing_date > today;
    const details = [
      hearing.purpose && `Purpose: ${hearing.purpose}`,
      hearing.outcome && `Outcome: ${hearing.outcome}`,
      hearing.hearing_time && `Time: ${hearing.hearing_time}`,
      hearing.next_hearing_date && `Next hearing: ${hearing.next_hearing_date}`,
    ].filter(Boolean);
    events.push({
      id: `hearing-${hearing.id}`,
      event_type: "HEARING",
      event_date: toIsoEventDate(hearing.hearing_date),
      title: future ? "Next hearing" : "Hearing conducted",
      description: details.join(" · ") || "Hearing record",
      metadata: { ...hearing },
    });
  }

  for (const document of documents) {
    events.push({
      id: `document-${document.id}`,
      event_type: "DOCUMENT",
      event_date: toIsoEventDate(document.uploaded_at),
      title: "Document added",
      description: [document.file_name, document.doc_type].filter(Boolean).join(" · "),
      metadata: { ...document },
    });
  }

  for (const payment of payments) {
    const remaining = Number(payment.amount_due || 0) - Number(payment.amount_paid || 0);
    events.push({
      id: `payment-${payment.id}`,
      event_type: "PAYMENT",
      event_date: toIsoEventDate(payment.payment_date || payment.created_at),
      title: "Payment received",
      description: `Amount paid: BDT ${Number(payment.amount_paid || 0).toLocaleString()} · Remaining: BDT ${remaining.toLocaleString()}`,
      metadata: { ...payment, remaining },
    });
  }

  for (const note of notes) {
    events.push({
      id: `note-${note.id}`,
      event_type: "NOTE",
      event_date: toIsoEventDate(note.created_at),
      title: "Case note added",
      description: note.content,
      metadata: { ...note },
    });
  }

  events.sort((a, b) => {
    const aTime = Date.parse(String(a.event_date).replace(" ", "T"));
    const bTime = Date.parse(String(b.event_date).replace(" ", "T"));
    return (
      aTime - bTime ||
      a.event_type.localeCompare(b.event_type) ||
      a.id.localeCompare(b.id)
    );
  });
  return events;
}

function localDateString(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function daysBetweenDates(startDate, endDate) {
  const [startYear, startMonth, startDay] = startDate.split("-").map(Number);
  const [endYear, endMonth, endDay] = endDate.split("-").map(Number);
  return Math.round(
    (Date.UTC(endYear, endMonth - 1, endDay) -
      Date.UTC(startYear, startMonth - 1, startDay)) /
      86400000
  );
}

function briefValue(value) {
  if (value === null || value === undefined || String(value).trim() === "")
    return "Not available";
  return value;
}

function formatBriefAmount(value) {
  return `BDT ${Number(value || 0).toLocaleString("en-BD", {
    maximumFractionDigits: 2,
  })}`;
}

async function buildCaseBrief(caseId) {
  const row = await getOne(
    `SELECT cases.*, clients.id AS brief_client_id, clients.name AS client_name,
            clients.mobile AS client_mobile
     FROM cases JOIN clients ON cases.client_id = clients.id
     WHERE cases.id = $1`,
    [caseId]
  );
  if (!row) return null;

  const today = localDateString();
  const [
    allHearings,
    rawPaymentRows,
    docCountRow,
    recentDocuments,
    notes,
    timelineRes,
    attention,
  ] = await Promise.all([
    getAll(
      `SELECT id, hearing_date, hearing_time, purpose, outcome, next_hearing_date
       FROM hearings WHERE case_id = $1`,
      [caseId]
    ),
    getAll(
      `SELECT id, amount_due, amount_paid, payment_date, due_date, note, created_at
       FROM payments WHERE case_id = $1 ORDER BY created_at DESC`,
      [caseId]
    ),
    getOne("SELECT COUNT(*)::int AS count FROM documents WHERE case_id = $1", [
      caseId,
    ]),
    getAll(
      `SELECT id, file_name, doc_type, uploaded_at
       FROM documents WHERE case_id = $1 ORDER BY uploaded_at DESC, id DESC LIMIT 5`,
      [caseId]
    ),
    getAll(
      `SELECT id, content, created_at FROM notes
       WHERE case_id = $1 ORDER BY created_at DESC, id DESC LIMIT 5`,
      [caseId]
    ),
    buildCaseTimeline(caseId),
    calculateCaseAttention(caseId),
  ]);

  const byDateAscending = (a, b) =>
    a.hearing_date.localeCompare(b.hearing_date) ||
    String(a.hearing_time || "99:99").localeCompare(
      String(b.hearing_time || "99:99")
    );
  const latestHearing =
    allHearings
      .filter((hearing) => hearing.hearing_date <= today)
      .sort((a, b) => -byDateAscending(a, b))[0] || null;
  const upcomingHearing =
    allHearings
      .filter((hearing) => hearing.hearing_date > today)
      .sort(byDateAscending)[0] || null;
  const recordedNextDate = !upcomingHearing
    ? allHearings
        .map((hearing) => hearing.next_hearing_date)
        .filter((date) => date && date > today)
        .sort()[0]
    : null;
  const nextHearing =
    upcomingHearing ||
    (recordedNextDate
      ? {
          id: null,
          hearing_date: recordedNextDate,
          hearing_time: null,
          purpose: null,
          outcome: null,
          next_hearing_date: null,
        }
      : null);

  let upcomingStatus = "Not available";
  if (nextHearing) {
    const daysUntil = daysBetweenDates(today, nextHearing.hearing_date);
    upcomingStatus =
      daysUntil === 0
        ? "TODAY"
        : daysUntil === 1
          ? "TOMORROW"
          : daysUntil <= 7
            ? "UPCOMING"
            : "SCHEDULED";
    if (upcomingHearing?.id) {
      const reminders = await getHearingReminders();
      const reminder = [
        ...reminders.today,
        ...reminders.tomorrow,
        ...reminders.upcoming,
        ...reminders.overdue,
      ].find((item) => item.id === upcomingHearing.id);
      if (reminder?.reminderStatus) upcomingStatus = reminder.reminderStatus;
    }
  }

  const paymentRows = rawPaymentRows.map((payment) => ({
    ...payment,
    amount_due: Number(payment.amount_due || 0),
    amount_paid: Number(payment.amount_paid || 0),
    remaining: Number(payment.amount_due || 0) - Number(payment.amount_paid || 0),
    status: getPaymentStatus(payment),
  }));
  const totalDue = paymentRows.reduce((sum, payment) => sum + payment.amount_due, 0);
  const totalPaid = paymentRows.reduce((sum, payment) => sum + payment.amount_paid, 0);
  const remaining = paymentRows.reduce(
    (sum, payment) => sum + Math.max(0, payment.remaining),
    0
  );
  const paymentStatus =
    paymentRows.length === 0
      ? "Not available"
      : paymentRows.some((payment) => payment.status === "OVERDUE")
        ? "OVERDUE"
        : getPaymentStatus({ amount_due: totalDue, amount_paid: totalPaid });

  const documentTotal = docCountRow?.count ?? 0;
  const timeline = timelineRes || [];
  const recentActivity = timeline.slice(-5).reverse();

  const hearingDescription = (hearing) =>
    hearing
      ? `${briefValue(hearing.hearing_date)}${
          hearing.hearing_time ? ` at ${hearing.hearing_time}` : ""
        }${hearing.purpose ? ` — ${hearing.purpose}` : ""}${
          hearing.outcome ? ` — Outcome: ${hearing.outcome}` : ""
        }`
      : "Not available";
  const paymentDescription = paymentRows.length
    ? `Due: ${formatBriefAmount(totalDue)}; Paid: ${formatBriefAmount(
        totalPaid
      )}; Remaining: ${formatBriefAmount(remaining)}; Status: ${paymentStatus}`
    : "Not available";
  const documentDescription = documentTotal
    ? `${documentTotal} recorded: ${recentDocuments
        .map((document) => document.file_name)
        .join(", ")}`
    : "0 recorded; Not available";
  const activityDescription = recentActivity.length
    ? recentActivity
        .map(
          (event) =>
            `${event.event_date} — ${event.title}${
              event.description ? `: ${event.description}` : ""
            }`
        )
        .join("\n")
    : "Not available";
  const recommendationText = attention.recommendations.length
    ? attention.recommendations.map((item) => item.action).join("\n")
    : "Not available";
  const reasonText = attention.reasons.length
    ? attention.reasons.join("\n")
    : "Not available";
  const summary = [
    `Case ${briefValue(row.case_number)} is a ${briefValue(
      row.case_type
    )} case for client ${briefValue(row.client_name)}, currently marked as ${briefValue(
      row.status
    )}.`,
    `Court: ${briefValue(row.court_name)}\nJudge: ${briefValue(
      row.judge_name
    )}\nOpposite Party: ${briefValue(row.opposite_party)}\nFiled Date: ${briefValue(
      row.filed_date
    )}\nDescription: ${briefValue(row.description)}`,
    `Latest Hearing: ${hearingDescription(
      latestHearing
    )}\nNext Hearing: ${hearingDescription(
      nextHearing
    )}\nUpcoming Hearing Status: ${upcomingStatus}`,
    `Payment: ${paymentDescription}`,
    `Documents: ${documentDescription}`,
    `Recent Activity:\n${activityDescription}`,
    `Attention: ${attention.score} / 100 — ${attention.level}\nReasons:\n${reasonText}\nRecommended Actions:\n${recommendationText}`,
  ].join("\n\n");

  return {
    generated_at: new Date().toISOString(),
    case: {
      id: row.id,
      case_number: briefValue(row.case_number),
      case_type: briefValue(row.case_type),
      status: briefValue(row.status),
      filed_date: briefValue(row.filed_date),
      description: briefValue(row.description),
    },
    client: {
      id: row.brief_client_id,
      name: briefValue(row.client_name),
      mobile: briefValue(row.client_mobile),
    },
    court: {
      name: briefValue(row.court_name),
      judge: briefValue(row.judge_name),
      opposite_party: briefValue(row.opposite_party),
    },
    hearings: {
      latest: latestHearing
        ? {
            id: latestHearing.id,
            date: briefValue(latestHearing.hearing_date),
            time: briefValue(latestHearing.hearing_time),
            purpose: briefValue(latestHearing.purpose),
            outcome: briefValue(latestHearing.outcome),
          }
        : null,
      next: nextHearing
        ? {
            id: nextHearing.id,
            date: briefValue(nextHearing.hearing_date),
            time: briefValue(nextHearing.hearing_time),
            purpose: briefValue(nextHearing.purpose),
          }
        : null,
      upcoming_status: upcomingStatus,
      count: allHearings.length,
    },
    payments: {
      count: paymentRows.length,
      total_due: paymentRows.length ? totalDue : null,
      total_paid: paymentRows.length ? totalPaid : null,
      remaining: paymentRows.length ? remaining : null,
      status: paymentStatus,
      records: paymentRows,
    },
    documents: {
      total: documentTotal,
      recent: recentDocuments,
    },
    notes,
    timeline,
    recent_activity: recentActivity,
    attention,
    summary,
  };
}

function normalizeCasePayload(body, existing = {}) {
  const status = body.status ?? existing.status ?? "Running";
  const requestedOutcome = body.outcome ?? existing.outcome ?? "Not decided";
  const outcome = status === "Closed" ? requestedOutcome : "Not decided";
  const closedDate =
    status === "Closed" ? (body.closed_date ?? existing.closed_date ?? null) : null;

  if (!VALID_STATUSES.includes(status)) {
    return { error: "Invalid case status" };
  }
  if (!VALID_OUTCOMES.includes(outcome)) {
    return { error: "Invalid case outcome" };
  }

  return {
    status,
    outcome,
    closed_date: closedDate || null,
  };
}

// List / search / filter cases
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { q, status, case_type, court_name, client_id } = req.query;
    let sql = `
      SELECT cases.*, clients.name AS client_name, clients.mobile AS client_mobile
      FROM cases JOIN clients ON cases.client_id = clients.id
      WHERE 1=1
    `;
    const params = [];
    if (q) {
      params.push(`%${q}%`);
      const idx = params.length;
      sql += ` AND (cases.case_number ILIKE $${idx} OR clients.name ILIKE $${idx} OR cases.court_name ILIKE $${idx})`;
    }
    if (status) {
      params.push(status);
      sql += ` AND cases.status = $${params.length}`;
    }
    if (case_type) {
      params.push(case_type);
      sql += ` AND cases.case_type = $${params.length}`;
    }
    if (court_name) {
      params.push(`%${court_name}%`);
      sql += ` AND cases.court_name ILIKE $${params.length}`;
    }
    if (client_id) {
      params.push(client_id);
      sql += ` AND cases.client_id = $${params.length}`;
    }
    sql += ` ORDER BY cases.created_at DESC`;
    res.json(await getAll(sql, params));
  })
);

router.get(
  "/:id/brief",
  asyncHandler(async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) {
      return res.status(400).json({ error: "Invalid case ID" });
    }
    const brief = await buildCaseBrief(req.params.id);
    if (!brief) return res.status(404).json({ error: "Case not found" });
    res.json(brief);
  })
);

router.get(
  "/attention",
  asyncHandler(async (req, res) => {
    res.json(await getCasesNeedingAttention(5));
  })
);

router.get(
  "/:id/attention",
  asyncHandler(async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) {
      return res.status(400).json({ error: "Invalid case ID" });
    }
    const attention = await calculateCaseAttention(req.params.id);
    if (!attention) return res.status(404).json({ error: "Case not found" });
    res.json(attention);
  })
);

router.get(
  "/:id/timeline",
  asyncHandler(async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) {
      return res.status(400).json({ error: "Invalid case ID" });
    }
    const timeline = await buildCaseTimeline(req.params.id);
    if (!timeline) return res.status(404).json({ error: "Case not found" });
    res.json(timeline);
  })
);

router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) {
      return res.status(400).json({ error: "Invalid case ID" });
    }
    const c = await getOne(
      `SELECT cases.*, clients.name AS client_name, clients.mobile AS client_mobile
       FROM cases JOIN clients ON cases.client_id = clients.id WHERE cases.id = $1`,
      [req.params.id]
    );
    if (!c) return res.status(404).json({ error: "Case not found" });
    const [hearings, documents, notes, payments] = await Promise.all([
      getAll(
        "SELECT * FROM hearings WHERE case_id = $1 ORDER BY hearing_date DESC, hearing_time DESC",
        [req.params.id]
      ),
      getAll(
        "SELECT * FROM documents WHERE case_id = $1 ORDER BY uploaded_at DESC",
        [req.params.id]
      ),
      getAll(
        "SELECT * FROM notes WHERE case_id = $1 ORDER BY created_at DESC",
        [req.params.id]
      ),
      getAll(
        "SELECT * FROM payments WHERE case_id = $1 ORDER BY created_at DESC",
        [req.params.id]
      ),
    ]);
    res.json({ ...c, hearings, documents, notes, payments });
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const {
      case_number,
      client_id,
      case_type,
      court_name,
      judge_name,
      opposite_party,
      status,
      outcome,
      filed_date,
      closed_date,
      description,
    } = req.body;
    if (!case_number || !client_id || !case_type) {
      return res
        .status(400)
        .json({ error: "case_number, client_id and case_type are required" });
    }
    const normalized = normalizeCasePayload({ status, outcome, closed_date });
    if (normalized.error) return res.status(400).json({ error: normalized.error });

    try {
      const { rows } = await run(
        `INSERT INTO cases (case_number, client_id, case_type, court_name, judge_name, opposite_party, status, outcome, filed_date, closed_date, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          case_number,
          client_id,
          case_type,
          court_name || null,
          judge_name || null,
          opposite_party || null,
          normalized.status,
          normalized.outcome,
          filed_date || null,
          normalized.closed_date,
          description || null,
        ]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({ error: "Case number already exists" });
      }
      res.status(500).json({ error: "Failed to create case" });
    }
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM cases WHERE id = $1", [
      req.params.id,
    ]);
    if (!existing) return res.status(404).json({ error: "Case not found" });
    const fields = [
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
    ];
    const updated = {};
    fields.forEach((f) => (updated[f] = req.body[f] ?? existing[f]));
    const normalized = normalizeCasePayload(updated, existing);
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    updated.status = normalized.status;
    updated.outcome = normalized.outcome;
    updated.closed_date = normalized.closed_date;

    const { rows } = await run(
      `UPDATE cases
       SET case_number = $1, client_id = $2, case_type = $3, court_name = $4, judge_name = $5,
           opposite_party = $6, status = $7, outcome = $8, filed_date = $9, closed_date = $10, description = $11
       WHERE id = $12
       RETURNING *`,
      [
        updated.case_number,
        updated.client_id,
        updated.case_type,
        updated.court_name,
        updated.judge_name,
        updated.opposite_party,
        updated.status,
        updated.outcome,
        updated.filed_date,
        updated.closed_date,
        updated.description,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM cases WHERE id = $1", [
      req.params.id,
    ]);
    if (!existing) return res.status(404).json({ error: "Case not found" });
    await run("DELETE FROM cases WHERE id = $1", [req.params.id]);
    res.json({ message: "Case deleted" });
  })
);

export default router;
