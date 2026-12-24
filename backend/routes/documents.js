import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { asyncHandler, getAll, getOne, run } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { selectDocumentsDirectory } from "../storagePaths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localUploadsDir = path.join(__dirname, "..", "uploads");
const uploadDir = selectDocumentsDirectory(process.env.DOCUMENTS_DIR, localUploadsDir);
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${unique}${path.extname(file.originalname)}`);
  },
});

const allowedExt = [".pdf", ".doc", ".docx", ".jpg", ".jpeg", ".png", ".gif"];
const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExt.includes(ext)) cb(null, true);
    else cb(new Error("Unsupported file type"));
  },
});

const router = express.Router();
router.use(requireAuth);

router.get(
  "/case/:caseId",
  asyncHandler(async (req, res) => {
    const rows = await getAll(
      "SELECT * FROM documents WHERE case_id = $1 ORDER BY uploaded_at DESC",
      [req.params.caseId]
    );
    res.json(rows);
  })
);

router.post(
  "/case/:caseId",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const { doc_type } = req.body;
    const { rows } = await run(
      `INSERT INTO documents (case_id, file_name, stored_name, doc_type)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [req.params.caseId, req.file.originalname, req.file.filename, doc_type || "General"]
    );
    res.status(201).json(rows[0]);
  })
);

router.get(
  "/download/:id",
  asyncHandler(async (req, res) => {
    const doc = await getOne("SELECT * FROM documents WHERE id = $1", [req.params.id]);
    if (!doc) return res.status(404).json({ error: "Document not found" });
    res.download(path.join(uploadDir, doc.stored_name), doc.file_name);
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const doc = await getOne("SELECT * FROM documents WHERE id = $1", [req.params.id]);
    if (!doc) return res.status(404).json({ error: "Document not found" });
    const filePath = path.join(uploadDir, doc.stored_name);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    await run("DELETE FROM documents WHERE id = $1", [req.params.id]);
    res.json({ message: "Document deleted" });
  })
);

export default router;
