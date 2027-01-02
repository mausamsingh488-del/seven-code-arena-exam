# Online Proctoring System

Online exam aur proctoring system jisme student ke browser mein camera/face detection (MediaPipe) aur screen share check chalta hai, aur exam timer, auto-save, scoring, multiple exams, violation limits aur admin report server (`Express 5` + `node:sqlite`) par manage hote hain.

> **Privacy Note:** Lagataar camera/screen ki video ya audio **record ya upload nahi hoti**. Face detection student ke browser mein (`@vladmandic/human`) chalta hai. Registered face wale students ke numeric **face embeddings** identity match ke liye server par bheje jaate hain (sirf active parent consent hone par hi register hota hai). Exam start verify fail hone ya lagataar 3 mid-exam mismatches par sirf **admin review** ke liye ek compressed JPEG snapshot save hota hai (**auto-fail nahi hota**). Admin face data aur snapshots kabhi bhi delete kar sakta hai.

### Main Features

- Role-based login (`admin` / `student`) with 5-attempt lockout (5 min, per `username + IP`), server-side `POST /api/logout`, aur student ke liye single active login (`"Doosri jagah se login"` log)
- Consent screen + **Parent consent record** (parent ka naam, tareeka, tareekh aur wapas lene ka option — bina active consent ke exam nahi khulta; bilingual draft: [docs/PARENT_CONSENT_FORM.md](docs/PARENT_CONSENT_FORM.md))
- Server-side timer (time khatam hone par saved answers se automatic score), auto-save, question palette & mark for review
- Har student ko questions aur options random order mein + attempt start par frozen question snapshot
- Screen share (`Entire Screen`) + `@vladmandic/human` camera & face verification (admin ke saamne 3–5 sample register — parent consent zaroori; exam se pehle random liveness `blink + head turn`; exam ke beech har 10s match; mismatch par log + snapshot **admin review** ke liye, **auto-fail nahi**)
- Multiple exams: title, duration (minutes), violation limit (`0` = auto-submit band, par violations count hote hain), question limit (`0` = saare sawaal), **class/batch visibility** (`Sabhi batches` ya chuna hua batch), chalu/band toggle
- Admin tools: **sawaal edit** (existing attempts snapshot safe), **CSV se students import** (auto-batch + row error report), aur **password reset** (purane tokens band, data/consent safe)
- `/api/questions` student ko tabhi milta hai jab attempt shuru ho chuka ho (admin ko chhod kar)
- Violation limit warning, 4s burst dedupe, last saved answers se server-side auto-submit
- Admin report + CSV download (safe escaping): violations count auto-submit counter ke barabar, logs time `Asia/Kolkata` (IST) mein, purane logs delete nahi hote aur `user_id` se deleted accounts ke logs naye same-naam account se alag rehte hain

---

## Requirements

- **Node.js 24+** (`node:sqlite` aur `node:test` built-in use hote hain)
- Modern browser (Chrome / Edge recommended) — camera aur screen share ke liye
- Production hosting par **HTTPS zaroori hai** (camera aur `getDisplayMedia` sirf `localhost` ya HTTPS par kaam karte hain)

---

## Local Setup

1. Project folder mein jao aur build chalao (backend + frontend dependencies install aur React build dono):

```bash
npm run build
```

2. Server start karo:

```bash
npm start
```

3. Browser mein kholo: `http://localhost:5000`

### Development mode (alag terminals mein, optional)

```bash
# Terminal 1 (backend)
cd backend
node server.js

# Terminal 2 (frontend with Vite HMR, /api proxy to port 5000)
cd frontend
npm run dev
```

---

## Admin aur Student Banana

### Tareeka 1: CLI script (`create-user.js`)

`backend/` folder se:

```bash
cd backend
node create-user.js <username> <strong-password> admin
node create-user.js <student-name> <strong-password> student
```

### Tareeka 2: Environment variables (online hosting ke liye recommended)

Server startup par agar `ADMIN_USER` aur `ADMIN_PASS` set hon, to `db.js` automatically admin account bana/update kar deta hai. Isi tarah `DEMO_USER` aur `DEMO_PASS` se ek student account ban sakta hai.

> **Important:** Password ya secret kabhi code ya git mein mat likho.

---

## Environment Variables (Settings)

| Variable | Default | Kaam |
|---|---|---|
| `PORT` | `5000` | Server port (hosting platform khud set karta hai) |
| `DB_PATH` | `exam.db` (`backend/exam.db`) | SQLite database file ka path (production mein persistent disk path dein, e.g. `/data/exam.db`) |
| `SNAPSHOT_DIR` | `<DB_DIR>/snapshots` | Admin-only mismatch snapshots folder (`express.static` se bahar, persistent disk par rakhein) |
| `BACKUP_DIR` | `backups/` *(ya `<DB_DIR>/backups`)* | Automatic daily SQLite backup folder (`frontend/public` aur `frontend/dist` ke bahar, gitignored) |
| `BACKUP_KEEP` | `7` | Kitne latest automatic daily backups rakhne hain (purane automatic backups delete ho jate hain) |
| `FACE_MATCH_THRESHOLD` | `0.50` | `@vladmandic/human` exact similarity threshold (`0.1`–`0.99`, Admin Threshold Test tool se calibrate karein) |
| `TRUST_PROXY` | *(off)* | `1` set karein agar app Render/Railway reverse proxy ke peeche ho (real client IP `username + IP` lockout ke liye) |
| `ADMIN_USER` | *(none)* | Startup par admin username seed/update karne ke liye |
| `ADMIN_PASS` | *(none)* | Admin password (8+ strong characters) |
| `DEMO_USER` | *(none)* | Optional student username seed/update karne ke liye |
| `DEMO_PASS` | *(none)* | Optional student password |

> **Tip:** Deploy karne ke baad agar aap `ADMIN_PASS` badalna na chahein ya database mein alag users manage karein, to `ADMIN_USER`/`ADMIN_PASS` sirf zaroorat par set rakhein (kyunki `seedUser` har restart par `INSERT OR REPLACE` karta hai).

---

## Tests Chalana

```bash
npm test
```

- `backend/test.js` built-in `node:test` use karta hai (koi extra library nahi) — **29 automated tests** (12 suites) cover karte hain: login/lockout (`username + IP`), logout token delete, single active login, 401/403, parent consent gate/withdraw/delete, camera/face gate + admin chhoot, `@vladmandic/human` face register (parent consent required)/liveness/match/3-mismatch review (auto-fail nahi)/snapshot auth & traversal/delete, classes/batches + exam isolation + delete protection, sawaal edit, CSV student import, password reset, daily automatic backup/7-day retention/restore test, `/api/questions` start guard, answer hiding, random question/option order + `question_limit`, frozen question snapshot, save/submit/late auto-scoring, multiple exams, violation limit (`0` par counting ON, auto-submit OFF), dedupe/auto-submit, report/reset sync, deleted account log isolation (`user_id`), IST log time aur idempotent migration.
- Test apna alag temporary `DB_PATH` (`os.tmpdir()`), alag port aur random passwords use karta hai.
- Asli `backend/exam.db` ko **bilkul touch nahi karta**, aur kaam khatam hone par temporary folder delete kar deta hai.

---

## Deployment Steps (HTTPS + Persistent Disk)

SQLite (`exam.db`) ek local file database hai, isliye **Free/ephemeral filesystem par deploy mat karo** (redeploy ya restart par saara data udd jayega). Aisi hosting chuno jo **HTTPS** aur **Persistent Disk/Volume** de.

### Verified Hosting Plans (Official Docs se check kiya gaya, Dec 2026)

1. **Render** ([render.com/pricing](https://render.com/pricing), [render.com/docs/disks](https://render.com/docs/disks))
   - **Web Service Starter:** **$7 / month** (0.5 CPU, 512 MB RAM)
   - **Persistent Disk:** **$0.25 / GB / month** (Free plan par Persistent Disk **available nahi** hai)
   - Automatic HTTPS: **Yes**
   - Total estimate (1 GB disk ke saath): ~**$7.25 / month**

2. **Railway** ([railway.com/pricing](https://railway.com/pricing), [docs.railway.com](https://docs.railway.com))
   - **Hobby Plan:** **$5 / month minimum** (is mein $5 monthly usage credit included hai)
   - **Persistent Volume:** **~$0.15 / GB / month** (`$0.00000006 / GB-sec`)
   - Compute metered usage: RAM **~$10 / GB-month**, CPU **~$20 / vCPU-month**, Egress **$0.05 / GB** (agar total usage $5 credit se kam rahe to bill $5/month hi rehta hai; zyada hone par extra metered usage lagta hai)
   - Automatic HTTPS: **Yes**

*(Plan ya price kharidne se pehle provider ke official pricing page par dubara confirm kar lena.)*

### Render par deploy karne ke steps

1. GitHub repo push karo (pehle confirm karo ki `exam.db`, `.env`, aur passwords git mein nahi hain).
2. Render Dashboard → **New → Web Service** → GitHub repo connect karo.
3. Plan chuno: **Starter ($7/mo)** (Free plan par disk attach nahi hota).
4. Settings:
   - **Runtime:** Node (Node 24+ — `package.json` mein `"engines": { "node": ">=24" }` already set hai)
   - **Build Command:** `npm run build`
   - **Start Command:** `npm start`
5. **Disks** section mein persistent disk attach karo:
   - **Mount Path:** `/data`
   - **Size:** `1 GB` (SQLite exam database ke liye kaafi hai)
6. **Environment Variables** set karo:
   - `DB_PATH` = `/data/exam.db`
   - `ADMIN_USER` = `<apna-admin-naam>`
   - `ADMIN_PASS` = `<strong-random-password>`
   - *(Optional)* `DEMO_USER` / `DEMO_PASS`
   - `PORT` Render khud set karta hai.
7. **Deploy** karo → Render aapko `https://...onrender.com` URL dega (HTTPS enabled).
8. Deploy ke baad login karke admin se exam, duration, violation limit, questions aur students set karo.

### Railway par deploy karne ke steps

1. Railway → **New Project → Deploy from GitHub repo**.
2. Service → **Volumes** → `/data` par volume mount karo.
3. **Variables** set karo: `DB_PATH=/data/exam.db`, `ADMIN_USER`, `ADMIN_PASS`.
4. Build/Start command: `npm run build` aur `npm start`.
5. **Settings → Networking → Generate Domain** se HTTPS URL enable karo.

---

## Database Backup aur Restore

Server startup par aur har ghante check karke **roz 1 automatic backup** (`exam-auto-YYYY-MM-DD.db`, IST date) `VACUUM INTO` + `PRAGMA integrity_check` ke saath banata hai aur **latest 7 automatic backups** rakhta hai. Backup folder `frontend/public` aur `frontend/dist` ke bahar hota hai aur `.gitignore` mein hai.

```bash
npm run backup          # aaj ka backup (agar pehle se nahi hai)
npm run backup:verify   # latest backup ko temp folder mein restore karke integrity + row counts test karo
node backend/backup.js --list     # automatic backups list
node backend/backup.js --force    # aaj ka backup turant overwrite karke banao
```

### Live server chalte hue safe manual backup (`VACUUM INTO`)

Node 24 ke `node:sqlite` se bina server band kiye consistent backup le sakte ho (`backend/` folder se):

```bash
cd backend
node -e "const { DatabaseSync } = require('node:sqlite'); const src = process.env.DB_PATH || 'exam.db'; const out = 'exam-backup-' + new Date().toISOString().slice(0, 10) + '.db'; const db = new DatabaseSync(src); db.exec(\"VACUUM INTO '\" + out + \"'\"); db.close(); console.log('Backup saved:', out);"
```

*(PowerShell mein quotes ke jhanjhat se bachne ke liye `create-user.js` ki tarah chhoti backup script chalayein ya server band karke copy lein.)*

### Server band karke simple copy backup

1. Server band karo.
2. `exam.db` (ya `/data/exam.db`) ki copy safe jagah save karo (hosting dashboard / S3 / laptop).
3. Restore karne ke liye server band karke backup file ko `DB_PATH` wali jagah par rakh do, phir server start karo.

> Backup files ko **kabhi git mein commit mat karo** (`.gitignore` mein `*.db` aur `backups/` already ignored hain).

---

## Security & Git Checklist

- `.gitignore` (root + `backend/` + `frontend/`) mein `exam.db`, `*.db`, `*.sqlite`, `.env`, `.env.*`, `backups/`, `snapshots/`, `backend/snapshots/`, `frontend/public/models/`, `node_modules/` aur `frontend/dist/` ignored hain.
- **Browser spoofing limitations (honesty note):** Server-side matching aur single-use liveness challenge casual proxy/photo attacks rokte hain, par technical student API request intercept karke purana valid embedding bhej sakta hai, virtual webcam (OBS/deepfake) chala sakta hai, ya camera frame ke bahar se madad le sakta hai. Isliye face mismatch par **auto-fail nahi** — snapshots aur logs **human admin review** ke liye save hote hain.
- Database migration (`backend/db.js`) idempotent aur transaction-safe hai — purane `questions`, `attempts`, aur `logs` delete nahi hote, balki `"JavaScript Test"` exam mein jud jate hain.
- **Note:** Purane commit `44a3b63` ke `backend/test.js` mein ek test password tha jo ab `c0ffaa4` se hata diya gaya hai. Agar wahi password kahin asli account mein use ho raha ho to usse zaroor badal dein.
