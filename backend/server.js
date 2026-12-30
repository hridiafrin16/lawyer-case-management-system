import express from "express";
import cors from "cors";
import "dotenv/config";
import { initDatabase } from "./db.js";

import authRoutes from "./routes/auth.js";
import clientRoutes from "./routes/clients.js";
import caseRoutes from "./routes/cases.js";
import hearingRoutes from "./routes/hearings.js";
import documentRoutes from "./routes/documents.js";
import paymentRoutes from "./routes/payments.js";
import noteRoutes from "./routes/notes.js";
import reportRoutes from "./routes/reports.js";

const app = express();
const defaultAllowedOrigins = [
  "http://localhost:5173",
  "https://name-lawyer-case-management-frontend.onrender.com",
];
const envAllowedOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const allowedOrigins = Array.from(
  new Set([...defaultAllowedOrigins, ...envAllowedOrigins])
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
  })
);
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/clients", clientRoutes);
app.use("/api/cases", caseRoutes);
app.use("/api/hearings", hearingRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/notes", noteRoutes);
app.use("/api/reports", reportRoutes);

app.get("/api/health", (req, res) => res.json({ status: "ok" }));

// Basic error handler (e.g. multer file errors, async route errors)
app.use((err, req, res, next) => {
  console.error(err);
  res.status(400).json({ error: err.message || "Something went wrong" });
});

const PORT = Number(process.env.PORT) || 4000;

await initDatabase();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Case management API listening on port ${PORT}`);
});
