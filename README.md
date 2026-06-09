# 🎫 نظام تذاكر الدعم الفني

## تشغيل المشروع

### المتطلبات
- Node.js 18+

### خطوات التشغيل

```bash
# 1. فك الضغط وادخل المجلد
cd helpdesk

# 2. تثبيت الحزم
npm install

# 3. تشغيل السيرفر
node server.js
```

ثم افتح المتصفح على: **http://localhost:3000**

---

## تغيير البورت

```bash
PORT=8080 node server.js
```

---

## هيكل المشروع

```
helpdesk/
├── server.js          ← السيرفر (Express + SQLite)
├── package.json
├── public/
│   └── index.html     ← الفرونت إند
└── data/
    └── tickets.db     ← قاعدة البيانات (بتتعمل تلقائي)
```

---

## API Endpoints

| Method | Path | الوظيفة |
|--------|------|---------|
| GET | /api/tickets | جلب كل التذاكر |
| POST | /api/tickets | إنشاء تذكرة جديدة |
| PATCH | /api/tickets/:id/status | تحديث الحالة |
| POST | /api/tickets/:id/notes | إضافة ملاحظة داخلية |
| POST | /api/tickets/:id/replies | إضافة رد للمستخدم |
| GET | /api/stats | إحصائيات |

---

## على السيرفر (Linux)

```bash
# تثبيت PM2 عشان السيرفر يفضل شغال
npm install -g pm2
pm2 start server.js --name helpdesk
pm2 save
pm2 startup
```
