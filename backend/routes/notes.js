import express from "express";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();
router.use(requireAuth);

router.get(
  "/case/:caseId",
  asyncHandler(async (req, res) => {
    const rows = await getAll(
      "SELECT * FROM notes WHERE case_id = $1 ORDER BY created_at DESC",
      [req.params.caseId]
    );
    res.json(rows);
  })
);

router.post(
  "/case/:caseId",
  asyncHandler(async (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: "Note content is required" });
    const { rows } = await run(
      "INSERT INTO notes (case_id, content) VALUES ($1, $2) RETURNING *",
      [req.params.caseId, content]
    );
    res.status(201).json(rows[0]);
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM notes WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Note not found" });
    await run("DELETE FROM notes WHERE id = $1", [req.params.id]);
    res.json({ message: "Note deleted" });
  })
);

export default router;
