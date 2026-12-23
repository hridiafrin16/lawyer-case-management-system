import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import db from "../db.js";
import { requireAuth, JWT_SECRET } from "../middleware/auth.js";

const router = express.Router();

router.post("/login", (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: "Incorrect email or password" });
  }
  const token = jwt.sign(
    { id: user.id, name: user.name, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: "12h" }
  );
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

router.post("/change-password", requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: "Current and new password are required" });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters" });
  }
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(401).json({ error: "Current password is incorrect" });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, user.id);
  res.json({ message: "Password changed successfully" });
});

router.get("/me", requireAuth, (req, res) => {
  const user = db
    .prepare("SELECT id, name, email, role FROM users WHERE id = ?")
    .get(req.user.id);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }
  res.json({ user });
});

router.put("/me", requireAuth, (req, res) => {
  const rawName = req.body?.name;
  if (typeof rawName !== "string") {
    return res.status(400).json({ error: "Name is required" });
  }
  const trimmedName = rawName.trim();
  if (!trimmedName) {
    return res.status(400).json({ error: "Name cannot be empty" });
  }
  if (trimmedName.length > 100) {
    return res.status(400).json({ error: "Name must be 100 characters or fewer" });
  }

  const existing = db
    .prepare("SELECT id FROM users WHERE id = ?")
    .get(req.user.id);
  if (!existing) {
    return res.status(404).json({ error: "User not found" });
  }

  db.prepare("UPDATE users SET name = ? WHERE id = ?").run(
    trimmedName,
    req.user.id
  );
  const updatedUser = db
    .prepare("SELECT id, name, email, role FROM users WHERE id = ?")
    .get(req.user.id);

  res.json({
    message: "Profile updated successfully",
    user: updatedUser,
  });
});

export default router;
