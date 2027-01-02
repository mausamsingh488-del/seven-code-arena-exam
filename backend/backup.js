const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const AUTO_PREFIX = "exam-auto-";
const DEFAULT_KEEP = 7;

function getISTDateString(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(now));
  const get = (t) => parts.find((p) => p.type === t)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function resolveDefaultDbPath() {
  return path.resolve(process.env.DB_PATH || path.join(__dirname, "exam.db"));
}

function resolveDefaultBackupDir(dbPath = resolveDefaultDbPath()) {
  if (process.env.BACKUP_DIR) return path.resolve(process.env.BACKUP_DIR);
  const localBackendDb = path.resolve(__dirname, "exam.db");
  if (path.resolve(dbPath) === localBackendDb) {
    return path.resolve(__dirname, "../backups");
  }
  return path.join(path.dirname(path.resolve(dbPath)), "backups");
}

function assertSafeBackupDir(backupDir) {
  const resolved = path.resolve(backupDir);
  const forbiddenRoots = [
    path.resolve(__dirname, "../frontend/public"),
    path.resolve(__dirname, "../frontend/dist"),
  ];
  for (const root of forbiddenRoots) {
    if (resolved === root || resolved.startsWith(root + path.sep)) {
      throw new Error(`Backup directory public/dist folder ke andar allowed nahi hai: ${resolved}`);
    }
  }
  return resolved;
}

function checkIntegrity(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get();
    return row?.integrity_check === "ok";
  } finally {
    db.close();
  }
}

function getTableCounts(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    const counts = {};
    for (const t of tables) {
      counts[t] = db.prepare(`SELECT COUNT(*) as c FROM "${t.replace(/"/g, '""')}"`).get().c;
    }
    return counts;
  } finally {
    db.close();
  }
}

function listAutoBackups(backupDir) {
  const dir = assertSafeBackupDir(backupDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(AUTO_PREFIX) && name.endsWith(".db"))
    .sort()
    .reverse()
    .map((name) => {
      const fullPath = path.join(dir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, sizeBytes: stat.size, mtime: stat.mtime.toISOString() };
    });
}

function pruneBackups(backupDir, keep = DEFAULT_KEEP) {
  const all = listAutoBackups(backupDir);
  const removed = [];
  for (const item of all.slice(keep)) {
    fs.unlinkSync(item.fullPath);
    removed.push(item.name);
  }
  return removed;
}

function runBackup({
  dbPath = resolveDefaultDbPath(),
  backupDir = resolveDefaultBackupDir(dbPath),
  keep = Number(process.env.BACKUP_KEEP) || DEFAULT_KEEP,
  dateStr = getISTDateString(),
  force = false,
} = {}) {
  const safeDir = assertSafeBackupDir(backupDir);
  const srcDb = path.resolve(dbPath);
  if (!fs.existsSync(srcDb)) {
    throw new Error(`Database file nahi mili: ${srcDb}`);
  }
  fs.mkdirSync(safeDir, { recursive: true });

  const fileName = `${AUTO_PREFIX}${dateStr}.db`;
  const target = path.join(safeDir, fileName);

  if (fs.existsSync(target) && !force) {
    const removed = pruneBackups(safeDir, keep);
    return { skipped: true, fileName, fullPath: target, removed, totalKept: listAutoBackups(safeDir).length };
  }

  const tmpTarget = `${target}.tmp-${process.pid}-${Date.now()}`;
  const db = new DatabaseSync(srcDb);
  try {
    db.exec(`VACUUM INTO '${tmpTarget.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }

  if (!checkIntegrity(tmpTarget)) {
    fs.unlinkSync(tmpTarget);
    throw new Error("Backup integrity check fail hua");
  }

  if (fs.existsSync(target)) fs.unlinkSync(target);
  fs.renameSync(tmpTarget, target);

  const removed = pruneBackups(safeDir, keep);
  const stat = fs.statSync(target);
  return {
    skipped: false,
    fileName,
    fullPath: target,
    sizeBytes: stat.size,
    removed,
    totalKept: listAutoBackups(safeDir).length,
  };
}

function restoreBackupTo(backupFile, targetDbPath) {
  const src = path.resolve(backupFile);
  const dst = path.resolve(targetDbPath);
  if (!fs.existsSync(src)) throw new Error(`Backup file nahi mili: ${src}`);
  if (!checkIntegrity(src)) throw new Error(`Backup file corrupt hai: ${src}`);

  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let safetyCopy = null;
  if (fs.existsSync(dst)) {
    safetyCopy = `${dst}.pre-restore-${Date.now()}.bak`;
    fs.copyFileSync(dst, safetyCopy);
  }
  fs.copyFileSync(src, dst);
  if (!checkIntegrity(dst)) throw new Error("Restore ke baad integrity check fail hua");
  return { restoredTo: dst, safetyCopy, counts: getTableCounts(dst) };
}

function verifyRestore(backupFile) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "proctor-restore-test-"));
  try {
    const tmpTarget = path.join(tmpDir, "restored.db");
    const result = restoreBackupTo(backupFile, tmpTarget);
    return { ok: true, backupFile: path.resolve(backupFile), counts: result.counts };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dbPath = resolveDefaultDbPath();
  const backupDir = resolveDefaultBackupDir(dbPath);

  if (args.includes("--list")) {
    const items = listAutoBackups(backupDir).map(({ name, sizeBytes, mtime }) => ({ name, sizeBytes, mtime }));
    console.log(JSON.stringify({ keep: Number(process.env.BACKUP_KEEP) || DEFAULT_KEEP, backups: items }, null, 2));
  } else if (args.includes("--verify")) {
    const idx = args.indexOf("--verify");
    const explicit = args[idx + 1] && !args[idx + 1].startsWith("--") ? args[idx + 1] : null;
    const latest = explicit || listAutoBackups(backupDir)[0]?.fullPath;
    if (!latest) {
      console.error("Koi automatic backup nahi mila verify karne ke liye.");
      process.exit(1);
    }
    const res = verifyRestore(latest);
    console.log("Restore test OK:", path.basename(res.backupFile), JSON.stringify(res.counts));
  } else {
    const force = args.includes("--force");
    const res = runBackup({ dbPath, backupDir, force });
    console.log(
      res.skipped
        ? `Aaj ka backup pehle se hai: ${res.fileName} (kept: ${res.totalKept})`
        : `Backup saved: ${res.fileName} (${res.sizeBytes} bytes, kept: ${res.totalKept}, removed: ${res.removed.length})`
    );
  }
}

module.exports = {
  AUTO_PREFIX,
  DEFAULT_KEEP,
  getISTDateString,
  resolveDefaultDbPath,
  resolveDefaultBackupDir,
  assertSafeBackupDir,
  checkIntegrity,
  getTableCounts,
  listAutoBackups,
  pruneBackups,
  runBackup,
  restoreBackupTo,
  verifyRestore,
};
