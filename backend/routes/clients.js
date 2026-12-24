import express from "express";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();
router.use(requireAuth);

// List / search clients
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { q } = req.query;
    let rows;
    if (q) {
      const pattern = `%${q}%`;
      rows = await getAll(
        "SELECT * FROM clients WHERE name ILIKE $1 OR mobile ILIKE $2 ORDER BY name",
        [pattern, pattern]
      );
    } else {
      rows = await getAll("SELECT * FROM clients ORDER BY name");
    }
    res.json(rows);
  })
);

router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const client = await getOne("SELECT * FROM clients WHERE id = $1", [req.params.id]);
    if (!client) return res.status(404).json({ error: "Client not found" });
    const cases = await getAll(
      "SELECT * FROM cases WHERE client_id = $1 ORDER BY created_at DESC",
      [req.params.id]
    );
    res.json({ ...client, cases });
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const mobile = typeof req.body.mobile === "string" ? req.body.mobile.trim() : "";
    const address = typeof req.body.address === "string" ? req.body.address.trim() : "";
    const nationalIdValue =
      typeof req.body.national_id === "string" ? req.body.national_id.trim() : "";
    if (!name || !mobile) {
      return res.status(400).json({ error: "Name and mobile number are required" });
    }
    const nationalId = nationalIdValue || null;
    if (nationalId) {
      const existingNationalId = await getOne(
        "SELECT id FROM clients WHERE national_id = $1",
        [nationalId]
      );
      if (existingNationalId) {
        return res.status(409).json({ error: "A client with this National ID already exists." });
      }
    }
    try {
      const { rows } = await run(
        "INSERT INTO clients (name, mobile, address, national_id) VALUES ($1, $2, $3, $4) RETURNING *",
        [name, mobile, address || null, nationalId]
      );
      res.status(201).json(rows[0]);
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({ error: "A client with this National ID already exists." });
      }
      throw error;
    }
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM clients WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Client not found" });
    const { name, mobile, address, national_id } = req.body;
    const { rows } = await run(
      "UPDATE clients SET name = $1, mobile = $2, address = $3, national_id = $4 WHERE id = $5 RETURNING *",
      [
        name ?? existing.name,
        mobile ?? existing.mobile,
        address ?? existing.address,
        national_id ?? existing.national_id,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const existing = await getOne("SELECT * FROM clients WHERE id = $1", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Client not found" });
    await run("DELETE FROM clients WHERE id = $1", [req.params.id]);
    res.json({ message: "Client deleted" });
  })
);

export default router;
