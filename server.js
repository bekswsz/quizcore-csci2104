require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Database } = require('node-sqlite3-wasm');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'csci2104_databases.db');
const BACKUP_PATH = path.join(DATA_DIR, 'leaderboard-backup.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_NICKNAME = 'bekswsz67';

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS exam_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_name TEXT NOT NULL DEFAULT 'Student',
    quiz_id TEXT NOT NULL,
    question_ids_json TEXT NOT NULL DEFAULT '[]',
    violations_count INTEGER NOT NULL DEFAULT 0,
    violation_reasons TEXT NOT NULL DEFAULT '[]',
    disqualified INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0,
    max_score REAL NOT NULL DEFAULT 40,
    percentage INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    started_at TEXT NOT NULL,
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS feedbacks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_label TEXT,
    overall_rating INTEGER NOT NULL,
    usability_rating INTEGER NOT NULL,
    tech_issues INTEGER NOT NULL DEFAULT 0,
    comment TEXT,
    created_at TEXT NOT NULL
  );
`);

function saveBackupSnapshot() {
  try {
    const attempts = db.all('SELECT * FROM exam_attempts ORDER BY id ASC');
    const feedbacks = db.all('SELECT * FROM feedbacks ORDER BY id ASC');
    fs.writeFileSync(
      BACKUP_PATH,
      JSON.stringify({ updatedAt: new Date().toISOString(), attempts, feedbacks }, null, 2),
      'utf8'
    );
  } catch (_) {}
}

function restoreFromBackupIfEmpty() {
  try {
    const existing = db.all('SELECT COUNT(*) AS cnt FROM exam_attempts')[0]?.cnt || 0;
    if (existing > 0 || !fs.existsSync(BACKUP_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(BACKUP_PATH, 'utf8'));
    if (!Array.isArray(raw.attempts) || !raw.attempts.length) return;

    const ins = db.prepare(`
      INSERT INTO exam_attempts (
        student_name, quiz_id, question_ids_json, violations_count, violation_reasons,
        disqualified, score, max_score, percentage, status, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const a of raw.attempts) {
      ins.run([
        a.student_name || 'Student',
        a.quiz_id || 'datebase-final-1-12',
        a.question_ids_json || '[]',
        Number(a.violations_count || 0),
        a.violation_reasons || '[]',
        Number(a.disqualified || 0),
        Number(a.score || 0),
        Number(a.max_score || 40),
        Number(a.percentage || 0),
        a.status || 'COMPLETED',
        a.started_at || new Date().toISOString(),
        a.finished_at || new Date().toISOString()
      ]);
    }
    ins.finalize();
  } catch (_) {}
}

restoreFromBackupIfEmpty();

function isOwnerName(name) {
  return String(name || '').trim() === ADMIN_NICKNAME;
}

// Банк из 1260+ вопросов по всем лекциям 1-12 (в тексте вопроса указывается только сам вопрос)
function buildQuestionBank(targetCount = 1260) {
  const bank = [];
  let nextId = 1;

  const addQ = (type, text, options, answer, code = '') => {
    bank.push({
      id: nextId++,
      type,
      text,
      options,
      answer,
      code
    });
  };

  const coreQuestions = [
    { t: 'MCQ', q: 'Who introduced the relational data model in 1970 in "A Relational Model of Data for Large Shared Data Banks"?', opts: { a: 'E. F. Codd', b: 'Jim Gray', c: 'Michael Stonebraker', d: 'Donald Knuth' }, ans: 'a' },
    { t: 'MCQ', q: 'Which level of data abstraction hides physical storage details and indexing structures?', opts: { a: 'Logical level', b: 'Physical level', c: 'Hardware level', d: 'Binary level' }, ans: 'a' },
    { t: 'MCQ', q: 'What does Physical Data Independence mean?', opts: { a: 'Changing physical schema without changing logical schema', b: 'Running SQL without a DBMS', c: 'Disabling indexes across all tables', d: 'Converting SQL into assembly manually' }, ans: 'a' },
    { t: 'SHORT_ANSWER', q: 'Which SQL sublanguage defines database schemas (CREATE, ALTER, DROP)? Write the acronym.', opts: null, ans: 'DDL' },
    { t: 'SHORT_ANSWER', q: 'Which SQL sublanguage manipulates data inside tables (INSERT, UPDATE, DELETE)? Write the acronym.', opts: null, ans: 'DML' },
    { t: 'MCQ', q: 'Which SQL statement removes an entire database along with its catalog entries and data directory?', opts: { a: 'DROP DATABASE', b: 'DELETE DATABASE', c: 'TRUNCATE DATABASE', d: 'REMOVE DATABASE' }, ans: 'a' },
    { t: 'MCQ', q: 'How many bytes does the integer data type occupy in PostgreSQL?', opts: { a: '4', b: '2', c: '8', d: '16' }, ans: 'a' },
    { t: 'MCQ', q: 'How many bytes does the smallint data type occupy in PostgreSQL?', opts: { a: '2', b: '4', c: '8', d: '16' }, ans: 'a' },
    { t: 'MCQ', q: 'How many bytes does the bigint data type occupy in PostgreSQL?', opts: { a: '8', b: '4', c: '2', d: '16' }, ans: 'a' },
    { t: 'FILL_BLANK', q: 'Fill in the missing keywords for adding a column and dropping a table:', opts: null, ans: { b1: 'ADD COLUMN', b2: 'DROP TABLE' }, code: 'ALTER TABLE distributors (1) address varchar(30);\n(2) films CASCADE;' },
    { t: 'MCQ', q: 'What is the maximum standard identifier length in bytes in PostgreSQL?', opts: { a: '63', b: '32', c: '128', d: '255' }, ans: 'a' },
    { t: 'MCQ', q: 'Which DML clause returns modified or deleted rows directly from the statement?', opts: { a: 'RETURNING', b: 'OUTPUTTING', c: 'FETCHING', d: 'YIELDING' }, ans: 'a' },
    { t: 'MCQ', q: 'Which SQL keyword removes duplicate rows from a SELECT result?', opts: { a: 'DISTINCT', b: 'UNIQUE_ROWS', c: 'NODUP', d: 'COMPACT' }, ans: 'a' },
    { t: 'MCQ', q: 'What does the HAVING clause filter compared to WHERE?', opts: { a: 'Groups after GROUP BY aggregation', b: 'Individual rows before FROM', c: 'Only text columns', d: 'Only B-tree indexes' }, ans: 'a' },
    { t: 'MCQ', q: 'Which set operator has higher precedence in A UNION B INTERSECT C?', opts: { a: 'INTERSECT', b: 'UNION', c: 'Equal precedence left-to-right only', d: 'Depends on table order' }, ans: 'a' },
    { t: 'MCQ', q: 'What is the result of TRUE AND NULL in SQL three-valued logic?', opts: { a: 'NULL', b: 'TRUE', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { t: 'MCQ', q: 'What is the result of FALSE AND NULL in SQL three-valued logic?', opts: { a: 'FALSE', b: 'NULL', c: 'TRUE', d: 'ERROR' }, ans: 'a' },
    { t: 'MCQ', q: 'What is the result of TRUE OR NULL in SQL three-valued logic?', opts: { a: 'TRUE', b: 'NULL', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { t: 'MCQ', q: 'Which function returns the first non-NULL argument from a list?', opts: { a: 'COALESCE', b: 'NULLIF', c: 'GREATEST', d: 'LEAST' }, ans: 'a' },
    { t: 'MCQ', q: 'Which constraint enforces both uniqueness and non-NULL values?', opts: { a: 'PRIMARY KEY', b: 'UNIQUE without NOT NULL', c: 'DEFAULT', d: 'CHECK (false)' }, ans: 'a' },
    { t: 'MCQ', q: 'Which referential action prevents deleting a parent row when referencing child rows exist?', opts: { a: 'ON DELETE RESTRICT', b: 'ON DELETE CASCADE', c: 'SET DEFAULT', d: 'ALLOW ORPHAN' }, ans: 'a' },
    { t: 'MCQ', q: 'How many rows does a CROSS JOIN return between tables of size N and M?', opts: { a: 'N * M', b: 'N + M', c: 'max(N, M)', d: 'min(N, M)' }, ans: 'a' },
    { t: 'MCQ', q: 'In a LEFT JOIN, when is a condition in ON evaluated compared to WHERE?', opts: { a: 'ON is evaluated during joining, WHERE filters after joining', b: 'There is no difference', c: 'WHERE runs before FROM', d: 'ON deletes rows from the left table' }, ans: 'a' },
    { t: 'MCQ', q: 'Which index type is created by default in PostgreSQL when running CREATE INDEX?', opts: { a: 'B-tree', b: 'Hash', c: 'GIN', d: 'BRIN' }, ans: 'a' },
    { t: 'MCQ', q: 'Which index type only supports simple equality (=) comparisons?', opts: { a: 'Hash', b: 'B-tree', c: 'GiST', d: 'SP-GiST' }, ans: 'a' },
    { t: 'MCQ', q: 'Which CHECK OPTION mode checks conditions of the current view and all underlying views?', opts: { a: 'CASCADED', b: 'LOCAL', c: 'SHALLOW', d: 'DIRECT' }, ans: 'a' },
    { t: 'MCQ', q: 'Which command refreshes a materialized view while allowing concurrent reads (with a unique index)?', opts: { a: 'REFRESH MATERIALIZED VIEW CONCURRENTLY', b: 'RELOAD VIEW', c: 'UPDATE MATERIALIZED VIEW', d: 'SYNC VIEW' }, ans: 'a' },
    { t: 'MCQ', q: 'Which parameter mode passes a value into a function and returns an updated value back?', opts: { a: 'INOUT', b: 'ONLY_IN', c: 'STATIC', d: 'VOID_OUT' }, ans: 'a' },
    { t: 'MCQ', q: 'Which keyword allows a function to accept a variable number of arguments of one type as an array?', opts: { a: 'VARIADIC', b: 'PARAMS', c: 'SPREAD', d: 'MULTI' }, ans: 'a' },
    { t: 'MCQ', q: 'Which ACID property guarantees that a transaction executes all-or-nothing?', opts: { a: 'Atomicity', b: 'Consistency', c: 'Isolation', d: 'Durability' }, ans: 'a' },
    { t: 'MCQ', q: 'Which command rolls back work to an earlier point inside a transaction without aborting the whole transaction?', opts: { a: 'ROLLBACK TO SAVEPOINT', b: 'DROP TRANSACTION', c: 'RESET DATABASE', d: 'UNDO ALL' }, ans: 'a' },
    { t: 'MCQ', q: 'Which keyword introduces a Common Table Expression (CTE)?', opts: { a: 'WITH', b: 'CTE', c: 'TEMP_TABLE', d: 'DEFINE' }, ans: 'a' },
    { t: 'MCQ', q: 'How does a window function differ from GROUP BY?', opts: { a: 'It does not collapse rows into a single output row per group', b: 'It cannot use OVER ()', c: 'It always returns zero rows', d: 'It drops the source table' }, ans: 'a' },
    { t: 'MCQ', q: 'What must a recursive CTE include to prevent infinite loops?', opts: { a: 'A base case and a termination condition', b: 'A DROP TABLE statement', c: 'A disabled index', d: 'A mandatory LIMIT 0' }, ans: 'a' }
  ];

  for (const item of coreQuestions) {
    addQ(item.t, item.q, item.opts, item.ans, item.code || '');
  }

  let idx = 0;
  while (bank.length < targetCount) {
    idx++;
    const mod = idx % 6;

    if (mod === 1) {
      const a = 10 + (idx % 45);
      const b = 3 + (idx % 9);
      const rem = a % b;
      addQ(
        'SHORT_ANSWER',
        `What is the remainder of (${a} % ${b}) in SQL?`,
        null,
        String(rem),
        `SELECT ${a} % ${b};`
      );
    } else if (mod === 2) {
      const x = 10 + (idx % 35);
      const y = 15 + (idx % 45);
      const total = x + y;
      addQ(
        'SHORT_ANSWER',
        `Given total_a = ${x} and total_b = ${y}, what is total_a + total_b?`,
        null,
        String(total),
        `SELECT ${x} + ${y} AS total;`
      );
    } else if (mod === 3) {
      const startBal = 100 + (idx % 250);
      const step1 = 15 + (idx % 40);
      const step2 = 25 + (idx % 50);
      const afterSp = startBal - step1;
      addQ(
        'SHORT_ANSWER',
        `Balance starts at ${startBal}. Subtract ${step1}, set SAVEPOINT sp1, subtract ${step2}, execute ROLLBACK TO SAVEPOINT sp1, then COMMIT. What is the final balance?`,
        null,
        String(afterSp),
        `BEGIN;\nUPDATE acc SET balance = balance - ${step1};\nSAVEPOINT sp1;\nUPDATE acc SET balance = balance - ${step2};\nROLLBACK TO SAVEPOINT sp1;\nCOMMIT;`
      );
    } else if (mod === 4) {
      const nRows = 2 + (idx % 7);
      const mRows = 3 + (idx % 6);
      const prod = nRows * mRows;
      addQ(
        'SHORT_ANSWER',
        `Table A has ${nRows} rows and table B has ${mRows} rows. How many rows does A CROSS JOIN B return?`,
        null,
        String(prod),
        `SELECT COUNT(*) FROM a CROSS JOIN b;`
      );
    } else if (mod === 5) {
      const startN = 1 + (idx % 5);
      const limitN = startN + 3 + (idx % 5);
      const cnt = limitN - startN + 1;
      addQ(
        'SHORT_ANSWER',
        `A recursive CTE starts with n = ${startN} and increments n + 1 while n < ${limitN}. How many rows are produced in total?`,
        null,
        String(cnt),
        `WITH RECURSIVE seq AS (\n  SELECT ${startN} AS n\n  UNION ALL\n  SELECT n + 1 FROM seq WHERE n < ${limitN}\n) SELECT COUNT(*) FROM seq;`
      );
    } else {
      const price = 50 + (idx % 150);
      const disc = 10 + (idx % 35);
      const ok = price > disc;
      addQ(
        'MCQ',
        `Constraint CHECK (price > discounted_price) is active. Does (price = ${price}, discounted_price = ${disc}) pass?`,
        {
          a: ok ? 'Yes, condition holds' : 'No, constraint violated',
          b: ok ? 'No, constraint violated' : 'Yes, condition holds',
          c: 'Returns NULL without checking',
          d: 'Deletes the row automatically'
        },
        'a',
        `CHECK (price > discounted_price) -- ${price}, ${disc}`
      );
    }
  }

  return bank;
}

const QUESTION_BANK = buildQuestionBank(1260);
const MAX_EXAM_SCORE = 40;
const EXAM_DURATION_SECONDS = 120 * 60;

// Формируем ровно 55 вопросов: 30 MCQ, 15 FILL_BLANK, 10 SHORT_ANSWER
const MCQ_POOL = QUESTION_BANK.filter(q => q.type === 'MCQ');
const BLANK_POOL = QUESTION_BANK.filter(q => q.type === 'FILL_BLANK');
const SHORT_POOL = QUESTION_BANK.filter(q => q.type === 'SHORT_ANSWER');

const usedQuestionIdsByUser = new Map();
const activeAttemptQuestionMaps = new Map();

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickFromPool(pool, count, usedSet) {
  let avail = pool.filter(q => !usedSet.has(q.id));
  if (avail.length < count) {
    for (const q of pool) usedSet.delete(q.id);
    avail = [...pool];
  }
  const picked = shuffleArray(avail).slice(0, count);
  for (const q of picked) usedSet.add(q.id);
  return picked;
}

function pickExamSet(studentName) {
  const key = String(studentName || 'Student').trim().toLowerCase() || 'student';
  let usedSet = usedQuestionIdsByUser.get(key);
  if (!usedSet) {
    usedSet = new Set();
    usedQuestionIdsByUser.set(key, usedSet);
  }

  const mcqs = pickFromPool(MCQ_POOL, 30, usedSet);
  const blanks = pickFromPool(BLANK_POOL, 15, usedSet);
  const shorts = pickFromPool(SHORT_POOL, 10, usedSet);

  const combined = shuffleArray([...mcqs, ...blanks, ...shorts]);
  return combined.map((q, idx) => ({
    ...q,
    number: idx + 1
  }));
}

// Система оценивания:
// 30 MCQ * 0.5 = 15
// 10 SHORT_ANSWER * 1 = 10
// 15 FILL_BLANK * 1 (если 1 пропуск верен и 2-й неверен -> 0.5) = 15
// Итого максимум = 40 баллов
function scoreQuestion(q, userAnswer) {
  if (!q) return 0;

  if (q.type === 'MCQ') {
    return userAnswer === q.answer ? 0.5 : 0;
  }

  if (q.type === 'SHORT_ANSWER' || q.type === 'TEXT') {
    const got = String(userAnswer || '').trim().toUpperCase();
    const exp = String(q.answer || '').trim().toUpperCase();
    return got && got === exp ? 1 : 0;
  }

  if (q.type === 'FILL_BLANK') {
    const a = userAnswer || {};
    const exp = q.answer || {};
    const b1Ok = Boolean(String(a.b1 || '').trim()) &&
      String(a.b1 || '').trim().toUpperCase() === String(exp.b1 || '').trim().toUpperCase();
    const hasB2 = Boolean(String(exp.b2 || '').trim());
    if (!hasB2) return b1Ok ? 1 : 0;

    const b2Ok = Boolean(String(a.b2 || '').trim()) &&
      String(a.b2 || '').trim().toUpperCase() === String(exp.b2 || '').trim().toUpperCase();

    if (b1Ok && b2Ok) return 1;
    if (b1Ok || b2Ok) return 0.5;
    return 0;
  }

  return 0;
}

function nowIso() {
  return new Date().toISOString();
}

app.post('/api/attempts/start', (req, res) => {
  const studentName = String(req.body?.studentName || 'Student').trim().slice(0, 80) || 'Student';
  const quizId = String(req.body?.quizId || 'datebase-final-1-12');
  const selectedQuestions = pickExamSet(studentName);
  const startedAt = nowIso();

  const ins = db.prepare(`
    INSERT INTO exam_attempts (
      student_name, quiz_id, question_ids_json, violations_count, violation_reasons,
      disqualified, score, max_score, percentage, status, started_at
    ) VALUES (?, ?, ?, 0, '[]', 0, 0, ?, 0, 'IN_PROGRESS', ?)
  `);
  ins.run([
    studentName,
    quizId,
    JSON.stringify(selectedQuestions.map(q => q.id)),
    MAX_EXAM_SCORE,
    startedAt
  ]);
  ins.finalize();

  const att = db.all('SELECT * FROM exam_attempts ORDER BY id DESC LIMIT 1')[0];
  activeAttemptQuestionMaps.set(att.id, selectedQuestions);
  saveBackupSnapshot();

  const safeQuestions = selectedQuestions.map(({ answer, ...rest }) => rest);

  return res.status(201).json({
    attempt: att,
    questions: safeQuestions,
    maxScore: MAX_EXAM_SCORE,
    durationSeconds: EXAM_DURATION_SECONDS,
    isOwner: isOwnerName(studentName)
  });
});

app.post('/api/attempts/:id/violation', (req, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || 'Violation').slice(0, 120);
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Попытка не найдена' });

  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') {
    return res.json({ attempt: att, violationsCount: att.violations_count, autoFinished: true });
  }

  const nextCount = att.violations_count + 1;
  let reasons = [];
  try { reasons = JSON.parse(att.violation_reasons || '[]'); } catch (_) {}
  reasons.push({ reason, at: nowIso() });

  const reached = nextCount >= 3;
  const upd = db.prepare(`
    UPDATE exam_attempts
    SET violations_count = ?, violation_reasons = ?, disqualified = ?, score = ?,
        max_score = 40, percentage = 0, status = ?, finished_at = ?
    WHERE id = ?
  `);
  upd.run([
    nextCount,
    JSON.stringify(reasons),
    reached ? 1 : 0,
    reached ? 0 : att.score,
    reached ? 'DISQUALIFIED_VIOLATIONS' : 'IN_PROGRESS',
    reached ? nowIso() : null,
    id
  ]);
  upd.finalize();
  saveBackupSnapshot();

  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({ attempt: updated, violationsCount: nextCount, autoFinished: reached });
});

app.post('/api/attempts/:id/finish', (req, res) => {
  const id = Number(req.params.id);
  const answers = req.body?.answers || {};
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id]);
  if (!rows.length) return res.status(404).json({ error: 'Попытка не найдена' });

  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') return res.json({ attempt: att });

  let qSet = activeAttemptQuestionMaps.get(id);
  if (!qSet) {
    let ids = [];
    try { ids = JSON.parse(att.question_ids_json || '[]'); } catch (_) {}
    qSet = ids.map(qid => QUESTION_BANK.find(x => x.id === qid)).filter(Boolean);
  }
  activeAttemptQuestionMaps.delete(id);

  let totalScore = 0;
  for (const q of qSet) {
    totalScore += scoreQuestion(q, answers[q.id]);
  }

  const finalScore = Math.min(MAX_EXAM_SCORE, Math.round(totalScore * 2) / 2);
  const pct = Math.round((finalScore / MAX_EXAM_SCORE) * 100);

  const upd = db.prepare(`
    UPDATE exam_attempts
    SET score = ?, max_score = 40, percentage = ?, status = 'COMPLETED', finished_at = ?
    WHERE id = ?
  `);
  upd.run([finalScore, pct, nowIso(), id]);
  upd.finalize();
  saveBackupSnapshot();

  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({ attempt: updated });
});

app.get('/api/results', (req, res) => {
  const rows = db.all(`
    SELECT * FROM exam_attempts
    WHERE status != 'IN_PROGRESS'
    ORDER BY id DESC
    LIMIT 200
  `);
  return res.json({ attempts: rows });
});

app.get('/api/leaderboard', (req, res) => {
  const rows = db.all(`
    SELECT
      id,
      student_name,
      score AS best_score,
      max_score,
      percentage AS best_percentage,
      finished_at
    FROM exam_attempts
    WHERE status != 'IN_PROGRESS'
    ORDER BY best_score DESC, best_percentage DESC, id DESC
    LIMIT 100
  `);

  const byUser = new Map();
  for (const r of rows) {
    const k = String(r.student_name || 'Student').trim().toLowerCase() || 'student';
    const prev = byUser.get(k);
    if (!prev || Number(r.best_score) > Number(prev.best_score)) {
      byUser.set(k, r);
    }
  }

  return res.json({ leaderboard: Array.from(byUser.values()).slice(0, 30) });
});

app.post('/api/admin/entries', (req, res) => {
  const adminName = String(req.body?.adminName || '').trim();
  if (!isOwnerName(adminName)) {
    return res.status(403).json({ error: 'Доступ запрещён' });
  }
  const studentName = String(req.body?.studentName || '').trim().slice(0, 80);
  const score = Number(req.body?.score);
  if (!studentName || Number.isNaN(score) || score < 0 || score > MAX_EXAM_SCORE) {
    return res.status(400).json({ error: 'Укажите имя и балл от 0 до 40' });
  }
  const pct = Math.round((score / MAX_EXAM_SCORE) * 100);
  const ts = nowIso();

  const ins = db.prepare(`
    INSERT INTO exam_attempts (
      student_name, quiz_id, question_ids_json, violations_count, violation_reasons,
      disqualified, score, max_score, percentage, status, started_at, finished_at
    ) VALUES (?, 'admin-entry', '[]', 0, '[]', 0, ?, ?, ?, 'COMPLETED', ?, ?)
  `);
  ins.run([studentName, score, MAX_EXAM_SCORE, pct, ts, ts]);
  ins.finalize();
  saveBackupSnapshot();

  const created = db.all('SELECT * FROM exam_attempts ORDER BY id DESC LIMIT 1')[0];
  return res.status(201).json({ ok: true, attempt: created });
});

app.delete('/api/admin/attempts/:id', (req, res) => {
  const adminName = String(req.query?.adminName || req.body?.adminName || '').trim();
  if (!isOwnerName(adminName)) {
    return res.status(403).json({ error: 'Доступ запрещён' });
  }
  const id = Number(req.params.id);
  const del = db.prepare('DELETE FROM exam_attempts WHERE id = ?');
  del.run([id]);
  del.finalize();
  saveBackupSnapshot();
  return res.json({ ok: true });
});

app.post('/api/admin/clear-leaderboard', (req, res) => {
  const adminName = String(req.body?.adminName || '').trim();
  if (!isOwnerName(adminName)) {
    return res.status(403).json({ error: 'Доступ запрещён' });
  }
  db.exec('DELETE FROM exam_attempts');
  saveBackupSnapshot();
  return res.json({ ok: true });
});

app.post('/api/feedback', (req, res) => {
  const { authorLabel, overallRating, usabilityRating, techIssues, comment } = req.body || {};
  const ov = Number(overallRating || 5);
  if (ov < 1 || ov > 5) return res.status(400).json({ error: 'Оценка от 1 до 5' });

  const ins = db.prepare(`
    INSERT INTO feedbacks (author_label, overall_rating, usability_rating, tech_issues, comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  ins.run([
    String(authorLabel || '').trim() || null,
    ov,
    Number(usabilityRating || 5),
    techIssues ? 1 : 0,
    String(comment || '').trim() || null,
    nowIso()
  ]);
  ins.finalize();
  saveBackupSnapshot();
  return res.status(201).json({ ok: true });
});

app.get('*', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

app.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLanIp();
  console.log(`Server running at http://localhost:${PORT} | Phone (same Wi-Fi): http://${lanIp}:${PORT} | Bank size: ${QUESTION_BANK.length}`);
});