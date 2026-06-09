const express  = require("express");
const { DatabaseSync } = require("node:sqlite");
const path    = require("path");
const fs      = require("fs");
const crypto  = require("crypto");

const app  = express();
const PORT = process.env.PORT || 3000;

const dataDir = path.join(__dirname, "data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

let db;
try {
  db = new DatabaseSync(path.join(dataDir, "tickets.db"));
} catch (err) {
  console.error("❌ فشل فتح قاعدة البيانات:", err.message);
  process.exit(1);
}

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT,
      title TEXT NOT NULL, desc TEXT NOT NULL, category TEXT,
      priority INTEGER DEFAULT 0, status INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL, userId INTEGER, resolvedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS ticket_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_num INTEGER DEFAULT 0
    );
    INSERT OR IGNORE INTO ticket_counter (id, last_num) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ticketId TEXT NOT NULL,
      text TEXT NOT NULL, at TEXT NOT NULL, FOREIGN KEY(ticketId) REFERENCES tickets(id)
    );
    CREATE TABLE IF NOT EXISTS replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ticketId TEXT NOT NULL,
      text TEXT NOT NULL, from_name TEXT NOT NULL, at TEXT NOT NULL,
      FOREIGN KEY(ticketId) REFERENCES tickets(id)
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, salt TEXT NOT NULL,
      email TEXT DEFAULT '',
      role TEXT DEFAULT 'user', createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY, userId INTEGER NOT NULL, createdAt TEXT NOT NULL,
      FOREIGN KEY(userId) REFERENCES users(id)
    );
  `);

  try { db.exec("ALTER TABLE tickets ADD COLUMN userId INTEGER"); } catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN email TEXT DEFAULT ''"); } catch(_) {}
  try { db.exec("ALTER TABLE tickets ADD COLUMN resolvedAt TEXT"); } catch(_) {}
  try { db.exec("INSERT OR IGNORE INTO ticket_counter (id, last_num) VALUES (1, 0)"); } catch(_) {}

  // Seed default admin if none exists
  const adminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin'").get().c;
  if (adminCount === 0) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync("admin123", salt, 64).toString("hex");
    db.prepare("INSERT INTO users (username, password_hash, salt, email, role, createdAt) VALUES (?, ?, ?, ?, 'admin', ?)")
      .run("admin", hash, salt, "admin@helpdesk.local", new Date().toISOString());
    console.log("✅ Default admin created: admin / admin123");
  }
} catch (err) {
  console.error("❌ فشل إنشاء الجداول:", err.message);
  process.exit(1);
}

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function requireAuth(role) {
  return (req, res, next) => {
    const auth  = req.headers["authorization"] || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: "غير مصرح — يجب تسجيل الدخول" });
    try {
      const row = db.prepare(
        "SELECT u.id, u.username, u.role, u.email FROM tokens t JOIN users u ON t.userId = u.id WHERE t.token = ?"
      ).get(token);
      if (!row) return res.status(401).json({ error: "الجلسة منتهية، سجّل الدخول من جديد" });
      if (role === "admin" && row.role !== "admin")
        return res.status(403).json({ error: "ليس لديك صلاحية الأدمن" });
      req.user = row;
      next();
    } catch (err) {
      res.status(500).json({ error: "خطأ في التحقق: " + err.message });
    }
  };
}

const requireAdmin = requireAuth("admin");
const requireUser  = requireAuth("any");

function getFullTicket(id) {
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
  if (!ticket) return null;
  ticket.notes   = db.prepare("SELECT * FROM notes   WHERE ticketId = ? ORDER BY id ASC").all(id);
  ticket.replies = db.prepare("SELECT * FROM replies WHERE ticketId = ? ORDER BY id ASC").all(id);
  return ticket;
}

// ── Public: Register regular user ──
app.post("/api/user/register", (req, res) => {
  try {
    const { username, email, password } = req.body;
    if (!username || !password || !email)
      return res.status(400).json({ error: "الاسم والبريد الإلكتروني وكلمة المرور مطلوبين" });
    if (password.length < 6)
      return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل" });
    if (db.prepare("SELECT id FROM users WHERE username = ?").get(username))
      return res.status(400).json({ error: "اسم المستخدم موجود بالفعل" });
    if (db.prepare("SELECT id FROM users WHERE email = ?").get(email))
      return res.status(400).json({ error: "البريد الإلكتروني مستخدم بالفعل" });
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(password, salt, 64).toString("hex");
    db.prepare("INSERT INTO users (username, password_hash, salt, email, role, createdAt) VALUES (?, ?, ?, ?, 'user', ?)")
      .run(username, hash, salt, email, new Date().toISOString());
    res.json({ message: "تم إنشاء الحساب بنجاح" });
  } catch (err) {
    res.status(500).json({ error: "فشل إنشاء الحساب: " + err.message });
  }
});

// ── Login (admin + user) ──
app.post("/api/auth/login", (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ error: "اسم المستخدم وكلمة المرور مطلوبين" });
    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
    if (!user) return res.status(401).json({ error: "اسم المستخدم أو كلمة المرور غلط" });
    const hash = crypto.scryptSync(password, user.salt, 64).toString("hex");
    if (hash !== user.password_hash)
      return res.status(401).json({ error: "اسم المستخدم أو كلمة المرور غلط" });
    const token = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT INTO tokens (token, userId, createdAt) VALUES (?, ?, ?)").run(
      token, user.id, new Date().toISOString()
    );
    res.json({ token, username: user.username, role: user.role, email: user.email || "" });
  } catch (err) {
    res.status(500).json({ error: "فشل تسجيل الدخول: " + err.message });
  }
});

app.post("/api/auth/logout", (req, res) => {
  const auth  = req.headers["authorization"] || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (token) db.prepare("DELETE FROM tokens WHERE token = ?").run(token);
  res.json({ message: "تم تسجيل الخروج" });
});

app.get("/api/auth/me", requireUser, (req, res) => res.json(req.user));

// ── Admin: List users ──
app.get("/api/admin/users", requireAdmin, (req, res) => {
  try {
    const users = db.prepare(
      "SELECT id, username, email, role, createdAt FROM users ORDER BY createdAt DESC"
    ).all();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: "فشل جلب المستخدمين: " + err.message });
  }
});

// ── Admin: Create user ──
app.post("/api/admin/users", requireAdmin, (req, res) => {
  try {
    const { username, email, password, role } = req.body;
    if (!username || !password)
      return res.status(400).json({ error: "اسم المستخدم وكلمة المرور مطلوبين" });
    if (password.length < 6)
      return res.status(400).json({ error: "كلمة المرور يجب أن تكون 6 أحرف على الأقل" });
    const userRole = ["admin","user"].includes(role) ? role : "user";
    if (db.prepare("SELECT id FROM users WHERE username = ?").get(username))
      return res.status(400).json({ error: "اسم المستخدم موجود بالفعل" });
    if (email && db.prepare("SELECT id FROM users WHERE email = ?").get(email))
      return res.status(400).json({ error: "البريد الإلكتروني مستخدم بالفعل" });
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(password, salt, 64).toString("hex");
    const r = db.prepare(
      "INSERT INTO users (username, password_hash, salt, email, role, createdAt) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(username, hash, salt, email || "", userRole, new Date().toISOString());
    res.json({ id: r.lastInsertRowid, username, email: email||"", role: userRole, createdAt: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: "فشل إنشاء المستخدم: " + err.message });
  }
});

// ── Admin: Delete user ──
app.delete("/api/admin/users/:id", requireAdmin, (req, res) => {
  try {
    const userId = parseInt(req.params.id);
    if (userId === req.user.id)
      return res.status(400).json({ error: "لا يمكنك حذف حسابك الحالي" });
    db.prepare("DELETE FROM tokens WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    res.json({ message: "تم حذف المستخدم" });
  } catch (err) {
    res.status(500).json({ error: "فشل حذف المستخدم: " + err.message });
  }
});

// ── Tickets ──
app.get("/api/tickets", requireAdmin, (req, res) => {
  try {
    const tickets = db.prepare("SELECT * FROM tickets ORDER BY createdAt DESC").all();
    if (tickets.length === 0) return res.json([]);
    const ids = tickets.map(t => t.id);
    const ph  = ids.map(() => "?").join(",");
    const allNotes   = db.prepare(`SELECT * FROM notes   WHERE ticketId IN (${ph}) ORDER BY id ASC`).all(...ids);
    const allReplies = db.prepare(`SELECT * FROM replies WHERE ticketId IN (${ph}) ORDER BY id ASC`).all(...ids);
    const notesMap = {}, repliesMap = {};
    for (const n of allNotes)   (notesMap[n.ticketId]   = notesMap[n.ticketId]   || []).push(n);
    for (const r of allReplies) (repliesMap[r.ticketId] = repliesMap[r.ticketId] || []).push(r);
    res.json(tickets.map(t => ({ ...t, notes: notesMap[t.id]||[], replies: repliesMap[t.id]||[] })));
  } catch (err) {
    res.status(500).json({ error: "فشل تحميل التذاكر: " + err.message });
  }
});

// User: own tickets
app.get("/api/user/tickets", requireUser, (req, res) => {
  try {
    const tickets = db.prepare("SELECT * FROM tickets WHERE userId = ? ORDER BY createdAt DESC").all(req.user.id);
    if (tickets.length === 0) return res.json([]);
    const ids = tickets.map(t => t.id);
    const ph  = ids.map(() => "?").join(",");
    const allReplies = db.prepare(`SELECT * FROM replies WHERE ticketId IN (${ph}) ORDER BY id ASC`).all(...ids);
    const repliesMap = {};
    for (const r of allReplies) (repliesMap[r.ticketId] = repliesMap[r.ticketId] || []).push(r);
    res.json(tickets.map(t => ({ ...t, notes:[], replies: repliesMap[t.id]||[] })));
  } catch (err) {
    res.status(500).json({ error: "فشل تحميل تذاكرك: " + err.message });
  }
});

app.post("/api/tickets", (req, res) => {
  try {
    const auth  = req.headers["authorization"] || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    let userId = null;
    if (token) {
      const row = db.prepare("SELECT u.id FROM tokens t JOIN users u ON t.userId = u.id WHERE t.token = ?").get(token);
      if (row) userId = row.id;
    }
    const { name, email, title, desc, category, priority } = req.body;
    if (!name || !title || !desc)
      return res.status(400).json({ error: "البيانات ناقصة (الاسم والعنوان والوصف مطلوبين)" });
    // Sequential ID
    db.prepare("UPDATE ticket_counter SET last_num = last_num + 1 WHERE id = 1").run();
    const counter = db.prepare("SELECT last_num FROM ticket_counter WHERE id = 1").get().last_num;
    const id = "TKT-" + String(counter).padStart(4, "0");
    db.prepare(`INSERT INTO tickets (id,name,email,title,desc,category,priority,status,createdAt,userId) VALUES (?,?,?,?,?,?,?,0,?,?)`)
      .run(id, name, email||"", title, desc, category||"عام", priority!=null?priority:0, new Date().toISOString(), userId);
    res.json(getFullTicket(id));
  } catch (err) {
    res.status(500).json({ error: "فشل حفظ التذكرة: " + err.message });
  }
});

app.patch("/api/tickets/:id/status", requireAdmin, (req, res) => {
  try {
    const { status } = req.body;
    if (status===undefined) return res.status(400).json({ error: "الحالة مطلوبة" });
    const resolvedStatuses = [2, 3]; // resolved or closed
    const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(req.params.id);
    if (!ticket) return res.status(404).json({ error: "التذكرة مش موجودة" });
    let resolvedAt = ticket.resolvedAt;
    if (resolvedStatuses.includes(status) && !resolvedAt) {
      resolvedAt = new Date().toISOString();
    } else if (!resolvedStatuses.includes(status)) {
      resolvedAt = null; // re-opened
    }
    db.prepare("UPDATE tickets SET status = ?, resolvedAt = ? WHERE id = ?").run(status, resolvedAt, req.params.id);
    const updated = getFullTicket(req.params.id);
    if (!updated) return res.status(404).json({ error: "التذكرة مش موجودة" });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: "فشل تحديث الحالة: " + err.message });
  }
});

app.post("/api/tickets/:id/notes", requireAdmin, (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: "النص مطلوب" });
    db.prepare("INSERT INTO notes (ticketId, text, at) VALUES (?, ?, ?)").run(
      req.params.id, text, new Date().toISOString()
    );
    res.json(getFullTicket(req.params.id));
  } catch (err) {
    res.status(500).json({ error: "فشل إضافة الملاحظة: " + err.message });
  }
});

app.post("/api/tickets/:id/replies", requireAdmin, (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: "الرد مطلوب" });
    db.prepare("INSERT INTO replies (ticketId, text, from_name, at) VALUES (?, ?, ?, ?)").run(
      req.params.id, text, req.user.username, new Date().toISOString()
    );
    res.json(getFullTicket(req.params.id));
  } catch (err) {
    res.status(500).json({ error: "فشل إضافة الرد: " + err.message });
  }
});

app.get("/api/stats", requireAdmin, (req, res) => {
  try {
    res.json({
      total:      db.prepare("SELECT COUNT(*) as c FROM tickets").get().c,
      open:       db.prepare("SELECT COUNT(*) as c FROM tickets WHERE status=0").get().c,
      inProgress: db.prepare("SELECT COUNT(*) as c FROM tickets WHERE status=1").get().c,
      resolved:   db.prepare("SELECT COUNT(*) as c FROM tickets WHERE status=2").get().c,
      closed:     db.prepare("SELECT COUNT(*) as c FROM tickets WHERE status=3").get().c,
    });
  } catch (err) {
    res.status(500).json({ error: "فشل جلب الإحصائيات: " + err.message });
  }
});

app.use((err, req, res, _next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "خطأ غير متوقع: " + err.message });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`\n✅ Server running at http://localhost:${PORT}`);
  console.log(`   Default admin: admin / admin123\n`);
});
