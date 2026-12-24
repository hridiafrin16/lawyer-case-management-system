import express from "express";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import {
  getOutstandingPayments,
  getPaymentStatus,
  getPaymentSummary,
} from "../services/automation.js";

const router = express.Router();
router.use(requireAuth);

router.get(
  "/summary",
  asyncHandler(async (req, res) => {
    res.json(await getPaymentSummary());
  })
);

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { client_id, case_id } = req.query;
    let sql = `SELECT payments.*, clients.name AS client_name, cases.case_number
               FROM payments
               JOIN clients ON payments.client_id = clients.id
               LEFT JOIN cases ON payments.case_id = cases.id
               WHERE 1=1`;
    const params = [];
    if (client_id) {
      params.push(client_id);
      sql += ` AND payments.client_id = $${params.length}`;
    }
    if (case_id) {
      params.push(case_id);
      sql += ` AND payments.case_id = $${params.length}`;
    }
    sql += " ORDER BY payments.created_at DESC";
    const status = String(req.query.status || "").toUpperCase();
    const rawRows = await getAll(sql, params);
    const rows = rawRows.map((payment) => ({
      ...payment,
      amount_due: Number(payment.amount_due || 0),
      amount_paid: Number(payment.amount_paid || 0),
      remaining: Number(payment.amount_due || 0) - Number(payment.amount_paid || 0),
      status: getPaymentStatus(payment),
    }));
    res.json(
      status && status !== "ALL"
        ? rows.filter((payment) => payment.status === status)
        : rows
    );
  })
);

router.get(
  "/due",
  asyncHandler(async (req, res) => {
    res.json(await getOutstandingPayments());
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { client_id, case_id, amount_due, amount_paid, payment_date, due_date, note } =
      req.body;
    if (!client_id || amount_due === undefined) {
      return res.status(400).json({ error: "client_id and amount_due are required" });
    }
    const { rows } = await run(
      `INSERT INTO payments (client_id, case_id, amount_due, amount_paid, payment_date, due_date, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        client_id,
        case_id || null,
        amount_due,
        amount_paid || 0,
        payment_date || null,
        due_date || null,
        note || null,
      ]
    );
    const payment = rows[0];
    res.status(201).json({
      ...payment,
      remaining: Number(payment.amount_due) - Number(payment.amount_paid),
      status: getPaymentStatus(payment),
    });
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM payments WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Payment record not found" });
    const { amount_due, amount_paid, payment_date, due_date, note } = req.body;
    const { rows } = await run(
      `UPDATE payments
       SET amount_due = $1, amount_paid = $2, payment_date = $3, due_date = $4, note = $5
       WHERE id = $6
       RETURNING *`,
      [
        amount_due ?? existing.amount_due,
        amount_paid ?? existing.amount_paid,
        payment_date ?? existing.payment_date,
        due_date === undefined ? existing.due_date : due_date,
        note ?? existing.note,
        req.params.id,
      ]
    );
    const payment = rows[0];
    res.json({
      ...payment,
      remaining: Number(payment.amount_due) - Number(payment.amount_paid),
      status: getPaymentStatus(payment),
    });
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM payments WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Payment record not found" });
    await run("DELETE FROM payments WHERE id = $1", [req.params.id]);
    res.json({ message: "Payment record deleted" });
  })
);

export default router;
