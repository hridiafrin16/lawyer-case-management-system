import express from "express";
import { asyncHandler, getAll, getOne } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { getHearingReminders, getPaymentSummary } from "../services/automation.js";

const router = express.Router();
router.use(requireAuth);

router.get(
  "/summary",
  asyncHandler(async (req, res) => {
    const [
      totalRow,
      runningRow,
      pendingRow,
      closedRow,
      clientsRow,
      documentsRow,
      outcomeTotals,
      durationTotals,
      paymentSummary,
      hearingReminders,
    ] = await Promise.all([
      getOne("SELECT COUNT(*)::int AS c FROM cases"),
      getOne("SELECT COUNT(*)::int AS c FROM cases WHERE status = 'Running'"),
      getOne("SELECT COUNT(*)::int AS c FROM cases WHERE status = 'Pending'"),
      getOne("SELECT COUNT(*)::int AS c FROM cases WHERE status = 'Closed'"),
      getOne("SELECT COUNT(*)::int AS c FROM clients"),
      getOne("SELECT COUNT(*)::int AS c FROM documents"),
      getOne(
        `SELECT
         COALESCE(SUM(CASE WHEN outcome = 'Won' THEN 1 ELSE 0 END), 0)::int AS won,
         COALESCE(SUM(CASE WHEN outcome = 'Lost' THEN 1 ELSE 0 END), 0)::int AS lost
         FROM cases
         WHERE status = 'Closed'`
      ),
      getOne(
        `SELECT AVG(closed_date::date - filed_date::date) AS "avgDuration"
         FROM cases
         WHERE status = 'Closed'
           AND filed_date IS NOT NULL
           AND filed_date != ''
           AND closed_date IS NOT NULL
           AND closed_date != ''`
      ),
      getPaymentSummary(),
      getHearingReminders(),
    ]);

    const wonCases = Number(outcomeTotals?.won || 0);
    const lostCases = Number(outcomeTotals?.lost || 0);
    const decidedCases = wonCases + lostCases;
    const successRate =
      decidedCases === 0 ? 0 : Math.round((wonCases / decidedCases) * 100);
    const avgDuration = Math.round(Number(durationTotals?.avgDuration || 0));

    res.json({
      totalCases: totalRow?.c ?? 0,
      runningCases: runningRow?.c ?? 0,
      pendingCases: pendingRow?.c ?? 0,
      closedCases: closedRow?.c ?? 0,
      totalClients: clientsRow?.c ?? 0,
      totalDocuments: documentsRow?.c ?? 0,
      successRate,
      avgDuration,
      totalDue: paymentSummary.totalDue,
      totalPaid: paymentSummary.totalPaid,
      totalOutstanding: paymentSummary.totalOutstanding,
      hearingToday: hearingReminders.counts.today,
      hearingTomorrow: hearingReminders.counts.tomorrow,
      upcomingHearings: hearingReminders.counts.upcoming,
      overdueHearings: hearingReminders.counts.overdue,
      paidPayments: paymentSummary.paidCount,
      partialPayments: paymentSummary.partialCount,
      duePayments: paymentSummary.dueCount,
      overduePayments: paymentSummary.overdueCount,
    });
  })
);

router.get(
  "/monthly-cases",
  asyncHandler(async (req, res) => {
    const rows = await getAll(
      `SELECT to_char(created_at, 'YYYY-MM') AS month, COUNT(*)::int AS count
       FROM cases
       GROUP BY month
       ORDER BY month DESC
       LIMIT 12`
    );
    res.json(rows);
  })
);

router.get(
  "/due-payments",
  asyncHandler(async (req, res) => {
    const summary = await getPaymentSummary();
    res.json(summary.outstandingPayments);
  })
);

export default router;
