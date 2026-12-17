require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { Database } = require('node-sqlite3-wasm');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'csci2104_databases.db');
const BACKUP_PATH = path.join(DATA_DIR, 'leaderboard-backup.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const MAX_EXAM_SCORE = 40;
const EXAM_DURATION_SECONDS = 120 * 60;
const FINISH_GRACE_SECONDS = 20;
const SESSION_TTL_MS = (EXAM_DURATION_SECONDS + FINISH_GRACE_SECONDS + 300) * 1000;
const BACKUP_DEBOUNCE_MS = 2000;
const CLEANUP_INTERVAL_MS = 60 * 1000;

const ADMIN_SECRET = String(process.env.ADMIN_SECRET || 'bekswsz67-admin-secret-change-me');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS exam_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_name TEXT NOT NULL,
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

let backupTimer = null;
let backupInFlight = false;
let backupPending = false;

async function writeBackupNow() {
  if (backupInFlight) {
    backupPending = true;
    return;
  }
  backupInFlight = true;
  try {
    const attempts = db.all('SELECT * FROM exam_attempts ORDER BY id ASC');
    const feedbacks = db.all('SELECT * FROM feedbacks ORDER BY id ASC');
    const tmpPath = `${BACKUP_PATH}.${process.pid}.${Date.now()}.tmp`;
    const payload = JSON.stringify(
      { updatedAt: new Date().toISOString(), attempts, feedbacks },
      null,
      2
    );
    await fsp.writeFile(tmpPath, payload, 'utf8');
    await fsp.rename(tmpPath, BACKUP_PATH);
  } catch (_) {
    // Ошибки записи бэкапа не должны ронять основной сервер
  } finally {
    backupInFlight = false;
    if (backupPending) {
      backupPending = false;
      scheduleBackupSnapshot();
    }
  }
}

function scheduleBackupSnapshot() {
  if (backupTimer) return;
  backupTimer = setTimeout(() => {
    backupTimer = null;
    void writeBackupNow();
  }, BACKUP_DEBOUNCE_MS);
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
      const name = String(a.student_name || '').trim();
      if (!name) continue;
      ins.run([
        name,
        String(a.quiz_id || 'datebase-final-1-12'),
        String(a.question_ids_json || '[]'),
        Number(a.violations_count || 0),
        String(a.violation_reasons || '[]'),
        Number(a.disqualified || 0),
        Number(a.score || 0),
        Number(a.max_score || MAX_EXAM_SCORE),
        Number(a.percentage || 0),
        String(a.status || 'COMPLETED'),
        String(a.started_at || new Date().toISOString()),
        a.finished_at ? String(a.finished_at) : new Date().toISOString()
      ]);
    }
    ins.finalize();
  } catch (_) {
    // Игнорируем повреждённый бэкап при старте
  }
}

restoreFromBackupIfEmpty();

function nowIso() {
  return new Date().toISOString();
}

function parseValidId(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function isValidAdminSecret(candidate) {
  const provided = String(candidate ?? '');
  if (!provided || !ADMIN_SECRET) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(ADMIN_SECRET, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractAdminSecret(req) {
  const headerSecret = req.get('x-admin-secret');
  if (headerSecret !== undefined) return headerSecret;
  if (req.body && req.body.adminSecret !== undefined) return req.body.adminSecret;
  if (req.query && req.query.adminSecret !== undefined) return req.query.adminSecret;
  return '';
}

function requireAdmin(req, res, next) {
  if (!isValidAdminSecret(extractAdminSecret(req))) {
    return res.status(403).json({ error: 'Доступ запрещён: неверный ключ администратора' });
  }
  return next();
}

function insertAttemptAndFetch(params) {
  const ins = db.prepare(`
    INSERT INTO exam_attempts (
      student_name, quiz_id, question_ids_json, violations_count, violation_reasons,
      disqualified, score, max_score, percentage, status, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const runInfo = ins.run(params);
  ins.finalize();

  const rawId =
    typeof runInfo === 'number'
      ? runInfo
      : runInfo?.lastInsertRowid ?? runInfo?.lastID;
  const insertedId = parseValidId(rawId);

  if (insertedId) {
    const rows = db.all('SELECT * FROM exam_attempts WHERE id = ?', [insertedId]);
    if (rows.length) return rows[0];
  }

  const [studentName, , , , , , , , , , startedAt] = params;
  const fallbackRows = db.all(
    'SELECT * FROM exam_attempts WHERE student_name = ? AND started_at = ? ORDER BY id DESC LIMIT 1',
    [studentName, startedAt]
  );
  return fallbackRows[0] || null;
}

function buildQuestionBank() {
  const bank = [];
  let nextId = 1;
  const seenKeys = new Set();

  const addMcq = (text, opts, ans, code = '') => {
    const key = `MCQ:${text.trim()}:${code.trim()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    bank.push({ id: nextId++, type: 'MCQ', text, options: opts, answer: ans, code });
  };

  const addShort = (text, ans, code = '') => {
    const key = `SHORT:${text.trim()}:${code.trim()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    bank.push({ id: nextId++, type: 'SHORT_ANSWER', text, options: null, answer: ans, code });
  };

  const addBlank = (text, b1, b2, code = '') => {
    const key = `BLANK:${text.trim()}:${b1}:${b2}:${code.trim()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    bank.push({ id: nextId++, type: 'FILL_BLANK', text, options: null, answer: { b1, b2 }, code });
  };

  // --- MCQ (34 задачи с проверенной математикой и SQL-логикой) ---
  const mcqs = [
    {
      q: 'How many rows does this query return?',
      opts: { a: '2', b: '3', c: '5', d: '1' },
      ans: 'a',
      code:
        'Table order_items:\n' +
        'product_id | quantity\n' +
        '-----------+---------\n' +
        '         1 |       60\n' +
        '         1 |       70\n' +
        '         2 |       90\n' +
        '         2 |        5\n' +
        '         3 |      150\n\n' +
        'WITH product_sales AS (\n' +
        '  SELECT product_id, SUM(quantity) AS total_qty\n' +
        '  FROM order_items GROUP BY product_id\n' +
        '),\n' +
        'top_products AS (\n' +
        '  SELECT product_id, total_qty\n' +
        '  FROM product_sales WHERE total_qty > 100\n' +
        ')\n' +
        'SELECT * FROM top_products;'
    },
    {
      q: 'How many rows does this query return?',
      // Anna: 80 + 25 = 105 (> 100), Boris: 50 + 45 = 95, Dana: 120 (> 100) -> 2 строки
      opts: { a: '2', b: '1', c: '3', d: '4' },
      ans: 'a',
      code:
        'Table scores:\n' +
        'student | points\n' +
        '--------+-------\n' +
        'Anna    |     80\n' +
        'Anna    |     25\n' +
        'Boris   |     50\n' +
        'Boris   |     45\n' +
        'Dana    |    120\n\n' +
        'SELECT student\n' +
        'FROM scores\n' +
        'GROUP BY student\n' +
        'HAVING SUM(points) > 100;'
    },
    {
      q: 'How many rows does this query return?',
      // id=1 -> 2 заказа; id=2 -> 1 заказ; id=3 -> 0 заказов (LEFT JOIN оставит 1 строку с NULL); заказ с customer_id=99 не в users -> итого 4 строки
      opts: { a: '4', b: '3', c: '2', d: '6' },
      ans: 'a',
      code:
        'Table users (3 rows): id in {1, 2, 3}\n' +
        'Table orders (4 rows): customer_id in {1, 1, 2, 99}\n\n' +
        'SELECT u.id\n' +
        'FROM users u\n' +
        'LEFT JOIN orders o ON u.id = o.customer_id;'
    },
    {
      q: 'How many rows does this query return when filtering the right table in `WHERE` after a `LEFT JOIN`?',
      opts: { a: '1', b: '3', c: '4', d: '0' },
      ans: 'a',
      code:
        "Table users: (1, 'Ali'), (2, 'Bek'), (3, 'Dana')\n" +
        "Table orders: (10, 1, 'PAID'), (11, 2, 'CANCELLED')\n\n" +
        'SELECT u.name\n' +
        'FROM users u\n' +
        'LEFT JOIN orders o ON u.id = o.user_id\n' +
        "WHERE o.status = 'PAID';"
    },
    {
      q: 'What value does `total_out` have for `dept = \'IT\'`?',
      opts: { a: '150', b: '200', c: 'NULL', d: '50' },
      ans: 'a',
      code:
        'Table tx:\n' +
        'dept | amount\n' +
        '-----+-------\n' +
        'IT   |    100\n' +
        'IT   |     50\n' +
        'HR   |    200\n\n' +
        "SELECT dept, SUM(amount) OVER (PARTITION BY dept) AS total_out\n" +
        'FROM tx\n' +
        "WHERE dept = 'IT'\n" +
        'LIMIT 1;'
    },
    {
      q: 'What does `COUNT(val)` return on this table?',
      opts: { a: '2', b: '4', c: '3', d: '1' },
      ans: 'a',
      code:
        'Table t:\n' +
        'id | val\n' +
        '---+-----\n' +
        '1  | 10\n' +
        '2  | NULL\n' +
        '3  | 10\n' +
        '4  | NULL\n\n' +
        'SELECT COUNT(val) FROM t;'
    },
    {
      q: 'What does `COUNT(DISTINCT val)` return on the same table `t`?',
      opts: { a: '1', b: '2', c: '3', d: '4' },
      ans: 'a',
      code:
        'Table t:\n' +
        'id | val\n' +
        '---+-----\n' +
        '1  | 10\n' +
        '2  | NULL\n' +
        '3  | 10\n' +
        '4  | NULL\n\n' +
        'SELECT COUNT(DISTINCT val) FROM t;'
    },
    {
      q: 'What does `AVG(val)` return on this table?',
      // (10 + 20) / 2 = 15 (NULL игнорируется агрегатом AVG)
      opts: { a: '15', b: '10', c: 'NULL', d: '20' },
      ans: 'a',
      code:
        'Table t:\n' +
        'id | val\n' +
        '---+-----\n' +
        '1  | 10\n' +
        '2  | 20\n' +
        '3  | NULL\n\n' +
        'SELECT AVG(val) FROM t;'
    },
    {
      q: 'What does this expression evaluate to?',
      opts: { a: 'FALSE', b: 'NULL', c: 'TRUE', d: 'ERROR' },
      ans: 'a',
      code: 'SELECT (5 > 10) AND (NULL IS NULL);'
    },
    {
      q: 'What does this expression evaluate to?',
      opts: { a: 'NULL', b: 'TRUE', c: 'FALSE', d: 'ERROR' },
      ans: 'a',
      code: 'SELECT (5 < 10) AND (NULL = 5);'
    },
    {
      q: 'What does this expression evaluate to?',
      opts: { a: 'TRUE', b: 'NULL', c: 'FALSE', d: 'ERROR' },
      ans: 'a',
      code: 'SELECT (5 < 10) OR (NULL = 5);'
    },
    {
      q: 'What does `COALESCE(NULL, NULL, 0, 5)` return?',
      opts: { a: '0', b: 'NULL', c: '5', d: 'FALSE' },
      ans: 'a',
      code: 'SELECT COALESCE(NULL, NULL, 0, 5);'
    },
    {
      q: 'What does `NULLIF(12, 5)` return?',
      opts: { a: '12', b: 'NULL', c: '5', d: '0' },
      ans: 'a',
      code: 'SELECT NULLIF(12, 5);'
    },
    {
      q: 'What does `NULLIF(12, 12)` return?',
      opts: { a: 'NULL', b: '12', c: '0', d: 'TRUE' },
      ans: 'a',
      code: 'SELECT NULLIF(12, 12);'
    },
    {
      q: 'How many rows are returned by `CROSS JOIN` between `a` (3 rows) and `b` (4 rows)?',
      opts: { a: '12', b: '7', c: '1', d: '0' },
      ans: 'a',
      code: 'SELECT COUNT(*) FROM a CROSS JOIN b;'
    },
    {
      q: 'What is the maximum `rnk` value produced on these salaries using `RANK()`?',
      // [500 -> 1, 500 -> 1, 300 -> 3, 100 -> 4] -> максимум 4
      opts: { a: '4', b: '3', c: '2', d: '1' },
      ans: 'a',
      code:
        'salaries: [500, 500, 300, 100]\n\n' +
        'SELECT salary,\n' +
        '       RANK() OVER (ORDER BY salary DESC) AS rnk\n' +
        'FROM emp;'
    },
    {
      q: 'What is the maximum `drnk` value produced on `[500, 500, 300, 100]` using `DENSE_RANK()`?',
      // [500 -> 1, 500 -> 1, 300 -> 2, 100 -> 3] -> максимум 3
      opts: { a: '3', b: '4', c: '2', d: '1' },
      ans: 'a',
      code:
        'salaries: [500, 500, 300, 100]\n\n' +
        'SELECT salary,\n' +
        '       DENSE_RANK() OVER (ORDER BY salary DESC) AS drnk\n' +
        'FROM emp;'
    },
    {
      q: 'How many rows does this recursive CTE return?',
      // n=1 -> n=2 -> n=3 -> остановка (3 строки)
      opts: { a: '3', b: '4', c: '2', d: 'Infinite loop' },
      ans: 'a',
      code:
        'WITH RECURSIVE seq(n) AS (\n' +
        '  SELECT 1\n' +
        '  UNION ALL\n' +
        '  SELECT n + 1 FROM seq WHERE n < 3\n' +
        ')\n' +
        'SELECT COUNT(*) FROM seq;'
    },
    {
      q: 'Why can a `DELETE FROM parents WHERE id = 1` fail in PostgreSQL?',
      opts: {
        a: 'A child row references `parents(id = 1)` and the foreign key does not cascade or set NULL',
        b: 'DELETE is forbidden on tables that have an index',
        c: 'WHERE cannot filter on primary key columns',
        d: 'PostgreSQL requires TRUNCATE before DELETE'
      },
      ans: 'a'
    },
    {
      q: 'What does `ON DELETE CASCADE` on a foreign key do when a parent row is deleted?',
      opts: {
        a: 'Automatically deletes matching rows in the referencing child table',
        b: 'Sets foreign key columns in child rows to NULL',
        c: 'Blocks deletion and raises an exception',
        d: 'Copies the deleted row into an audit table'
      },
      ans: 'a'
    },
    {
      q: 'What does `ON DELETE SET NULL` do when a referenced parent row is deleted?',
      opts: {
        a: 'Sets the foreign key column in matching child rows to NULL',
        b: 'Deletes matching child rows',
        c: 'Aborts the transaction',
        d: 'Replaces NULL with 0'
      },
      ans: 'a'
    },
    {
      q: 'What distinguishes a `MATERIALIZED VIEW` from a regular `VIEW`?',
      opts: {
        a: 'It physically stores the query result on disk and requires a refresh to reflect newer base-table changes',
        b: 'It cannot contain JOIN or GROUP BY clauses',
        c: 'It is dropped automatically at the end of each session',
        d: 'It only works with a single column'
      },
      ans: 'a'
    },
    {
      q: 'In `CREATE VIEW ... WITH LOCAL CHECK OPTION`, what is verified when inserting or updating through the view?',
      opts: {
        a: 'Only the WHERE predicate of the current view',
        b: 'Every view in the entire inheritance chain regardless of its own option',
        c: 'All triggers across the schema',
        d: 'Only primary key uniqueness'
      },
      ans: 'a'
    },
    {
      q: 'Which default index structure is built when running `CREATE INDEX idx ON t(col)` without specifying `USING`?',
      opts: { a: 'B-tree', b: 'Hash', c: 'GIN', d: 'BRIN' },
      ans: 'a'
    },
    {
      q: 'Which index structure is best suited for multi-valued columns such as arrays or `jsonb` containment queries?',
      opts: { a: 'GIN', b: 'Hash', c: 'B-tree', d: 'Sequence' },
      ans: 'a'
    },
    {
      q: 'Which parameter mode allows a function to return a value without passing an initial value for that parameter?',
      opts: { a: 'OUT', b: 'IN', c: 'VARIADIC', d: 'CONSTANT' },
      ans: 'a'
    },
    {
      q: 'Which ACID property guarantees that committed changes survive a power loss or server crash?',
      opts: { a: 'Durability', b: 'Atomicity', c: 'Isolation', d: 'Consistency' },
      ans: 'a'
    },
    {
      q: 'Which ACID property means concurrent transactions do not interfere with each other’s intermediate state?',
      opts: { a: 'Isolation', b: 'Durability', c: 'Atomicity', d: 'Cardinality' },
      ans: 'a'
    },
    {
      q: 'After `ROLLBACK TO SAVEPOINT sp1;`, what happens to `sp1` and any savepoints created after `sp1`?',
      opts: {
        a: 'Savepoints created after `sp1` are destroyed, while `sp1` itself remains defined',
        b: 'The entire transaction is aborted immediately',
        c: 'All savepoints before `sp1` are also rolled back',
        d: 'Data is committed to disk'
      },
      ans: 'a'
    },
    {
      q: 'In what logical order does SQL evaluate `FROM`, `WHERE`, `GROUP BY`, `HAVING`, `SELECT`, and `ORDER BY`?',
      opts: {
        a: 'FROM -> WHERE -> GROUP BY -> HAVING -> SELECT -> ORDER BY',
        b: 'SELECT -> FROM -> WHERE -> GROUP BY -> HAVING -> ORDER BY',
        c: 'FROM -> GROUP BY -> WHERE -> SELECT -> HAVING -> ORDER BY',
        d: 'WHERE -> FROM -> HAVING -> GROUP BY -> ORDER BY -> SELECT'
      },
      ans: 'a'
    },
    {
      q: 'Why can you usually not reference a column alias defined in `SELECT` inside the `WHERE` clause of the same query block?',
      opts: {
        a: '`WHERE` is logically evaluated before `SELECT`',
        b: 'Aliases are only allowed in `DELETE` statements',
        c: '`WHERE` only accepts numeric literals',
        d: 'Aliases are deleted before `FROM` runs'
      },
      ans: 'a'
    },
    {
      q: 'What does `INTERSECT` return when combining two `SELECT` queries?',
      opts: {
        a: 'Distinct rows present in both result sets',
        b: 'All rows from the first query minus rows from the second',
        c: 'All rows from both queries including duplicates',
        d: 'The Cartesian product of both result sets'
      },
      ans: 'a'
    },
    {
      q: 'What does `EXCEPT` return when combining `query1 EXCEPT query2`?',
      opts: {
        a: 'Distinct rows returned by `query1` that do not appear in `query2`',
        b: 'Rows appearing in both `query1` and `query2`',
        c: 'All rows from `query2` only',
        d: 'The sum of numeric columns'
      },
      ans: 'a'
    },
    {
      q: 'Which statement removes all rows from a table quickly by deallocating data pages without scanning row-by-row like an unfiltered `DELETE`?',
      opts: { a: 'TRUNCATE', b: 'DROP', c: 'REVOKE', d: 'REINDEX' },
      ans: 'a'
    }
  ];

  // --- SHORT ANSWER (14 задач) ---
  const shorts = [
    {
      q: 'How many rows does this query return?',
      // A: 10+15=25 (>=15), B: 5 (<15), C: 40 (>=15) -> 2 строки
      ans: '2',
      code:
        'Table items:\n' +
        'cat | qty\n' +
        '----+----\n' +
        'A   | 10\n' +
        'A   | 15\n' +
        'B   |  5\n' +
        'C   | 40\n\n' +
        'SELECT cat FROM items GROUP BY cat HAVING SUM(qty) >= 15;'
    },
    {
      q: 'What number does this query return?',
      ans: '30',
      code:
        'Table nums:\n' +
        'v\n' +
        '----\n' +
        '10\n' +
        '20\n' +
        'NULL\n\n' +
        'SELECT COALESCE(SUM(v), 0) FROM nums;'
    },
    {
      q: 'How many rows does `t1` (2 rows) `CROSS JOIN` `t2` (5 rows) produce?',
      ans: '10'
    },
    {
      q: 'Which join type keeps every row from the first table and fills missing matches from the second table with NULLs?',
      ans: 'LEFT JOIN'
    },
    {
      q: 'Which join type returns only rows where the join condition matches in both tables?',
      ans: 'INNER JOIN'
    },
    {
      q: 'Which join type keeps unmatched rows from both left and right tables?',
      ans: 'FULL OUTER JOIN'
    },
    {
      q: 'Which join keyword matches tables by a common column name without writing `table.col = table.col`?',
      ans: 'USING'
    },
    {
      q: 'Which SQL keyword introduces a Common Table Expression?',
      ans: 'WITH'
    },
    {
      q: 'Which window function assigns 1, 2, 3... strictly without ties?',
      ans: 'ROW_NUMBER()'
    },
    {
      q: 'Which function returns the first non-null argument from a list of expressions?',
      ans: 'COALESCE'
    },
    {
      q: 'Which SQL command reverts changes inside a transaction back to a named savepoint?',
      ans: 'ROLLBACK TO SAVEPOINT'
    },
    {
      q: 'Which SQL sublanguage uses `CREATE`, `ALTER`, and `DROP`?',
      ans: 'DDL'
    },
    {
      q: 'Which SQL sublanguage uses `INSERT`, `UPDATE`, and `DELETE`?',
      ans: 'DML'
    },
    {
      q: 'Which SQL sublanguage uses `GRANT` and `REVOKE`?',
      ans: 'DCL'
    }
  ];

  // --- FILL IN THE BLANK (18 задач с проверенным порядком (1) и (2)) ---
  const blanks = [
    {
      q: 'Complete the query to list customers who have placed zero orders:',
      b1: 'LEFT JOIN',
      b2: 'IS NULL',
      code:
        'SELECT c.id, c.name\n' +
        'FROM customers c\n' +
        '(1) orders o ON o.customer_id = c.id\n' +
        'WHERE o.id (2);'
    },
    {
      q: 'Complete the grouped aggregation with a post-aggregation filter:',
      b1: 'GROUP BY',
      b2: 'HAVING',
      code:
        'SELECT dept_id, COUNT(*) AS cnt\n' +
        'FROM employees\n' +
        '(1) dept_id\n' +
        '(2) COUNT(*) > 3;'
    },
    {
      q: 'Complete the recursive CTE structure:',
      b1: 'WITH RECURSIVE',
      b2: 'UNION ALL',
      code:
        '(1) tree AS (\n' +
        '  SELECT id, parent_id FROM nodes WHERE parent_id IS NULL\n' +
        '  (2)\n' +
        '  SELECT n.id, n.parent_id FROM nodes n JOIN tree t ON n.parent_id = t.id\n' +
        ')\n' +
        'SELECT * FROM tree;'
    },
    {
      q: 'Complete the window function ranking query per department:',
      b1: 'OVER',
      b2: 'PARTITION BY',
      code:
        'SELECT name, dept, salary,\n' +
        '  DENSE_RANK() (1) ((2) dept ORDER BY salary DESC) AS dr\n' +
        'FROM staff;'
    },
    {
      q: 'Complete the savepoint rollback inside a transaction:',
      b1: 'SAVEPOINT',
      b2: 'ROLLBACK TO SAVEPOINT',
      code:
        'BEGIN;\n' +
        '(1) before_upd;\n' +
        'UPDATE accounts SET balance = 0;\n' +
        '(2) before_upd;\n' +
        'COMMIT;'
    },
    {
      q: 'Complete the `INSERT ... RETURNING` statement:',
      b1: 'INSERT INTO',
      b2: 'RETURNING',
      code: "(1) products(sku, price) VALUES ('A1', 19.99) (2) id;"
    },
    {
      q: 'Complete the foreign key definition on `order_items`:',
      b1: 'FOREIGN KEY',
      b2: 'REFERENCES',
      code:
        'CREATE TABLE order_items (\n' +
        '  order_id int,\n' +
        '  (1) (order_id) (2) orders(id) ON DELETE CASCADE\n' +
        ');'
    },
    {
      q: 'Complete the `CHECK` and `UNIQUE` constraints on `users`:',
      b1: 'UNIQUE',
      b2: 'CHECK',
      code:
        'CREATE TABLE users (\n' +
        '  id int PRIMARY KEY,\n' +
        '  email text (1),\n' +
        '  age int (2) (age >= 18)\n' +
        ');'
    },
    {
      q: 'Complete the index creation and materialized view refresh:',
      b1: 'CREATE INDEX',
      b2: 'REFRESH MATERIALIZED VIEW',
      code:
        '(1) idx_orders_created ON orders(created_at);\n' +
        '(2) sales_summary;'
    },
    {
      q: 'Complete the self-join on `employees` to match each worker with their manager:',
      b1: 'LEFT JOIN',
      b2: 'manager_id',
      code:
        'SELECT e.name AS worker, m.name AS manager\n' +
        'FROM employees e\n' +
        '(1) employees m ON e.(2) = m.id;'
    },
    {
      q: 'Complete the three-table join (`orders` -> `order_items` -> `products`):',
      b1: 'JOIN',
      b2: 'ON',
      code:
        'SELECT o.id, p.name\n' +
        'FROM orders o\n' +
        '(1) order_items oi (2) oi.order_id = o.id\n' +
        'JOIN products p ON p.id = oi.product_id;'
    },
    {
      q: 'Complete the `FULL OUTER JOIN` query using `COALESCE` to merge keys:',
      // В коде сначала стоит (1) COALESCE(...), а ниже (2) FULL OUTER JOIN
      b1: 'COALESCE',
      b2: 'FULL OUTER JOIN',
      code:
        'SELECT (1) (l.k, r.k) AS k, l.v AS left_v, r.v AS right_v\n' +
        'FROM left_tbl l\n' +
        '(2) right_tbl r ON l.k = r.k;'
    },
    {
      q: 'Complete the `ALTER TABLE` statement to add a column and drop a constraint:',
      b1: 'ADD COLUMN',
      b2: 'DROP CONSTRAINT',
      code:
        'ALTER TABLE accounts\n' +
        "  (1) currency char(3) DEFAULT 'KZT',\n" +
        '  (2) chk_old_limit;'
    },
    {
      q: 'Complete the `CREATE VIEW` and `DROP VIEW` statements:',
      b1: 'CREATE VIEW',
      b2: 'DROP VIEW',
      code:
        "(1) vip_customers AS SELECT id, name FROM customers WHERE tier = 'VIP';\n" +
        '(2) IF EXISTS vip_customers;'
    },
    {
      q: 'Complete the transaction start and commit statements:',
      b1: 'BEGIN',
      b2: 'COMMIT',
      code:
        '(1);\n' +
        'UPDATE inventory SET stock = stock - 1 WHERE id = 7;\n' +
        '(2);'
    },
    {
      q: 'Complete the `SELECT DISTINCT` and `ORDER BY` query:',
      b1: 'SELECT DISTINCT',
      b2: 'ORDER BY',
      code:
        '(1) country\n' +
        'FROM suppliers\n' +
        '(2) country ASC;'
    },
    {
      q: 'Complete the `CTE` and `JOIN` query for high-value customers:',
      b1: 'WITH',
      b2: 'JOIN',
      code:
        '(1) spend AS (\n' +
        '  SELECT customer_id, SUM(total) AS sum_total\n' +
        '  FROM orders GROUP BY customer_id\n' +
        ')\n' +
        'SELECT c.name, s.sum_total\n' +
        'FROM spend s\n' +
        '(2) customers c ON c.id = s.customer_id\n' +
        'WHERE s.sum_total > 500;'
    },
    {
      q: 'Complete the `JOIN ... USING` and `CROSS JOIN` examples:',
      b1: 'USING',
      b2: 'CROSS JOIN',
      code:
        'SELECT * FROM students JOIN grades (1) (student_id);\n' +
        'SELECT * FROM shirts (2) sizes;'
    }
  ];

  for (const m of mcqs) addMcq(m.q, m.opts, m.ans, m.code || '');
  for (const s of shorts) addShort(s.q, s.ans, s.code || '');
  for (const b of blanks) addBlank(b.q, b.b1, b.b2, b.code || '');

  return bank;
}

const QUESTION_BANK = buildQuestionBank();
const MCQ_POOL = QUESTION_BANK.filter(q => q.type === 'MCQ');
const SHORT_POOL = QUESTION_BANK.filter(q => q.type === 'SHORT_ANSWER');
const BLANK_POOL = QUESTION_BANK.filter(q => q.type === 'FILL_BLANK');

// Хранилище билетов в памяти: attemptId -> { questions, createdAt }
const activeAttemptQuestionMaps = new Map();

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function randomizeMcqOptions(question) {
  const keys = ['a', 'b', 'c', 'd'];
  const entries = keys
    .filter(k => question.options && Object.prototype.hasOwnProperty.call(question.options, k))
    .map(k => ({ oldKey: k, value: question.options[k] }));

  const shuffled = shuffleArray(entries);
  const nextOptions = {};
  let nextAnswer = question.answer;

  shuffled.forEach((item, index) => {
    const newKey = keys[index];
    nextOptions[newKey] = item.value;
    if (item.oldKey === question.answer) {
      nextAnswer = newKey;
    }
  });

  return {
    ...question,
    options: nextOptions,
    answer: nextAnswer
  };
}

function pickUniqueSlice(pool, count) {
  const seenInAttempt = new Set();
  const uniqueList = [];
  for (const q of shuffleArray(pool)) {
    const norm = `${String(q.text || '').trim().toLowerCase()}|${String(q.code || '').trim().toLowerCase()}`;
    if (seenInAttempt.has(q.id) || seenInAttempt.has(norm)) continue;
    seenInAttempt.add(q.id);
    seenInAttempt.add(norm);
    uniqueList.push(q.type === 'MCQ' ? randomizeMcqOptions(q) : { ...q });
    if (uniqueList.length === count) break;
  }
  return uniqueList;
}

function pickExamSet() {
  const mcqs = pickUniqueSlice(MCQ_POOL, 30);
  const shorts = pickUniqueSlice(SHORT_POOL, 10);
  const blanks = pickUniqueSlice(BLANK_POOL, 15);

  const ordered = [...mcqs, ...shorts, ...blanks];
  return ordered.map((q, idx) => ({
    ...q,
    number: idx + 1
  }));
}

function normalizeSqlAnswer(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*\)\s*$/g, '')
    .toUpperCase();
}

function scoreQuestion(q, userAnswer) {
  if (!q) return 0;

  if (q.type === 'MCQ') {
    return userAnswer === q.answer ? 0.5 : 0;
  }

  if (q.type === 'SHORT_ANSWER' || q.type === 'TEXT') {
    const got = normalizeSqlAnswer(userAnswer);
    const exp = normalizeSqlAnswer(q.answer);
    return got && got === exp ? 1 : 0;
  }

  if (q.type === 'FILL_BLANK') {
    const a = userAnswer || {};
    const exp = q.answer || {};
    const gotB1 = normalizeSqlAnswer(a.b1);
    const expB1 = normalizeSqlAnswer(exp.b1);
    const b1Ok = Boolean(gotB1) && gotB1 === expB1;

    const expB2 = normalizeSqlAnswer(exp.b2);
    if (!expB2) return b1Ok ? 1 : 0;

    const gotB2 = normalizeSqlAnswer(a.b2);
    const b2Ok = Boolean(gotB2) && gotB2 === expB2;

    if (b1Ok && b2Ok) return 1;
    if (b1Ok || b2Ok) return 0.5;
    return 0;
  }

  return 0;
}

function computeElapsedSeconds(startedAtIso, finishedAtIso = nowIso()) {
  const startMs = Date.parse(startedAtIso || '');
  const endMs = Date.parse(finishedAtIso || '');
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return 0;
  return Math.round((endMs - startMs) / 1000);
}

function cleanupExpiredSessions() {
  const nowMs = Date.now();
  for (const [attemptId, entry] of activeAttemptQuestionMaps.entries()) {
    const createdAtMs = typeof entry === 'number' ? entry : entry?.createdAt || 0;
    if (nowMs - createdAtMs > SESSION_TTL_MS) {
      activeAttemptQuestionMaps.delete(attemptId);
    }
  }

  try {
    const deadlineMs = nowMs - (EXAM_DURATION_SECONDS + FINISH_GRACE_SECONDS) * 1000;
    const staleRows = db.all("SELECT id, started_at FROM exam_attempts WHERE status = 'IN_PROGRESS'");
    for (const row of staleRows) {
      const startMs = Date.parse(row.started_at || '');
      if (!Number.isNaN(startMs) && startMs < deadlineMs) {
        const upd = db.prepare(`
          UPDATE exam_attempts
          SET score = 0, max_score = ?, percentage = 0, status = 'TIMEOUT', finished_at = ?
          WHERE id = ? AND status = 'IN_PROGRESS'
        `);
        upd.run([MAX_EXAM_SCORE, nowIso(), row.id]);
        upd.finalize();
        activeAttemptQuestionMaps.delete(row.id);
        scheduleBackupSnapshot();
      }
    }
  } catch (_) {
    // Игнорируем ошибки фоновой очистки
  }
}

setInterval(cleanupExpiredSessions, CLEANUP_INTERVAL_MS);

app.post('/api/attempts/start', (req, res) => {
  const studentName = String(req.body?.studentName || '').trim().slice(0, 80);
  if (!studentName) {
    return res.status(400).json({ error: 'Имя обязательно для начала экзамена' });
  }

  const quizId = String(req.body?.quizId || 'datebase-final-1-12').slice(0, 64);
  const selectedQuestions = pickExamSet();
  const startedAt = nowIso();

  const att = insertAttemptAndFetch([
    studentName,
    quizId,
    JSON.stringify(selectedQuestions.map(q => q.id)),
    0,
    '[]',
    0,
    0,
    MAX_EXAM_SCORE,
    0,
    'IN_PROGRESS',
    startedAt,
    null
  ]);

  if (!att) {
    return res.status(500).json({ error: 'Не удалось создать попытку экзамена' });
  }

  activeAttemptQuestionMaps.set(att.id, {
    questions: selectedQuestions,
    createdAt: Date.now()
  });
  scheduleBackupSnapshot();

  const safeQuestions = selectedQuestions.map(({ answer, ...rest }) => rest);

  return res.status(201).json({
    attempt: att,
    questions: safeQuestions,
    maxScore: MAX_EXAM_SCORE,
    durationSeconds: EXAM_DURATION_SECONDS
  });
});

app.post('/api/attempts/:id/violation', (req, res) => {
  const id = parseValidId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Некорректный ID попытки' });
  }

  const reason = String(req.body?.reason || 'Violation').slice(0, 120);
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id]);
  if (!rows.length) {
    return res.status(404).json({ error: 'Попытка не найдена' });
  }

  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') {
    return res.status(409).json({
      error: 'Попытка уже завершена',
      attempt: att,
      violationsCount: att.violations_count,
      autoFinished: true
    });
  }

  const nextCount = Number(att.violations_count || 0) + 1;
  let reasons = [];
  try {
    reasons = JSON.parse(att.violation_reasons || '[]');
  } catch (_) {
    reasons = [];
  }
  reasons.push({ reason, at: nowIso() });

  const reached = nextCount >= 3;
  const upd = db.prepare(`
    UPDATE exam_attempts
    SET violations_count = ?,
        violation_reasons = ?,
        disqualified = ?,
        score = ?,
        max_score = ?,
        percentage = 0,
        status = ?,
        finished_at = ?
    WHERE id = ? AND status = 'IN_PROGRESS'
  `);
  upd.run([
    nextCount,
    JSON.stringify(reasons),
    reached ? 1 : 0,
    reached ? 0 : att.score,
    MAX_EXAM_SCORE,
    reached ? 'DISQUALIFIED_VIOLATIONS' : 'IN_PROGRESS',
    reached ? nowIso() : null,
    id
  ]);
  upd.finalize();

  if (reached) {
    activeAttemptQuestionMaps.delete(id);
  }
  scheduleBackupSnapshot();

  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({
    attempt: updated,
    violationsCount: nextCount,
    autoFinished: reached
  });
});

app.post('/api/attempts/:id/finish', (req, res) => {
  const id = parseValidId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Некорректный ID попытки' });
  }

  const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {};
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id]);
  if (!rows.length) {
    return res.status(404).json({ error: 'Попытка не найдена' });
  }

  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') {
    return res.status(409).json({
      error: 'Попытка уже завершена или закрыта',
      attempt: att
    });
  }

  const finishedAt = nowIso();
  const elapsedSec = computeElapsedSeconds(att.started_at, finishedAt);
  activeAttemptQuestionMaps.delete(id);

  if (elapsedSec > EXAM_DURATION_SECONDS + FINISH_GRACE_SECONDS) {
    const updTimeout = db.prepare(`
      UPDATE exam_attempts
      SET score = 0,
          max_score = ?,
          percentage = 0,
          status = 'TIMEOUT',
          finished_at = ?
      WHERE id = ? AND status = 'IN_PROGRESS'
    `);
    updTimeout.run([MAX_EXAM_SCORE, finishedAt, id]);
    updTimeout.finalize();
    scheduleBackupSnapshot();

    const timedOut = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
    return res.json({
      attempt: timedOut,
      timedOut: true,
      elapsedSeconds: elapsedSec
    });
  }

  const cachedEntry = activeAttemptQuestionMaps.get(id);
  let qSet = Array.isArray(cachedEntry) ? cachedEntry : cachedEntry?.questions;
  if (!qSet) {
    let ids = [];
    try {
      ids = JSON.parse(att.question_ids_json || '[]');
    } catch (_) {
      ids = [];
    }
    qSet = ids.map(qid => QUESTION_BANK.find(x => x.id === qid)).filter(Boolean);
  }

  let totalScore = 0;
  for (const q of qSet) {
    totalScore += scoreQuestion(q, answers[q.id]);
  }

  const finalScore = Math.min(MAX_EXAM_SCORE, Math.round(totalScore * 2) / 2);
  const pct = Math.round((finalScore / MAX_EXAM_SCORE) * 100);

  const upd = db.prepare(`
    UPDATE exam_attempts
    SET score = ?,
        max_score = ?,
        percentage = ?,
        status = 'COMPLETED',
        finished_at = ?
    WHERE id = ? AND status = 'IN_PROGRESS'
  `);
  upd.run([finalScore, MAX_EXAM_SCORE, pct, finishedAt, id]);
  upd.finalize();
  scheduleBackupSnapshot();

  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({
    attempt: updated,
    elapsedSeconds: elapsedSec
  });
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
      score,
      max_score,
      percentage,
      status,
      disqualified,
      started_at,
      finished_at
    FROM exam_attempts
    WHERE status = 'COMPLETED'
      AND COALESCE(disqualified, 0) = 0
    ORDER BY id ASC
  `);

  const statsByUser = new Map();

  for (const r of rows) {
    const cleanName = String(r.student_name || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const durationSec = computeElapsedSeconds(r.started_at, r.finished_at);
    const scoreVal = Number(r.score || 0);
    const pctVal = Number(r.percentage || 0);

    const existing = statsByUser.get(key);
    if (!existing) {
      statsByUser.set(key, {
        id: r.id,
        student_name: cleanName,
        best_score: scoreVal,
        max_score: Number(r.max_score || MAX_EXAM_SCORE),
        best_percentage: pctVal,
        finished_at: r.finished_at,
        duration_seconds: durationSec,
        duration_minutes: Math.round((durationSec / 60) * 10) / 10,
        attempts_count: 1
      });
      continue;
    }

    existing.attempts_count += 1;
    const isBetterScore = scoreVal > existing.best_score;
    const isTieBetterSpeed =
      scoreVal === existing.best_score && durationSec < existing.duration_seconds;
    const isTieEarlierAttempt =
      scoreVal === existing.best_score &&
      durationSec === existing.duration_seconds &&
      r.id < existing.id;

    if (isBetterScore || isTieBetterSpeed || isTieEarlierAttempt) {
      existing.id = r.id;
      existing.student_name = cleanName;
      existing.best_score = scoreVal;
      existing.best_percentage = pctVal;
      existing.finished_at = r.finished_at;
      existing.duration_seconds = durationSec;
      existing.duration_minutes = Math.round((durationSec / 60) * 10) / 10;
    }
  }

  const sorted = Array.from(statsByUser.values())
    .sort((a, b) => {
      if (b.best_score !== a.best_score) return b.best_score - a.best_score;
      if (a.duration_seconds !== b.duration_seconds) return a.duration_seconds - b.duration_seconds;
      return a.id - b.id;
    })
    .slice(0, 30);

  return res.json({ leaderboard: sorted });
});

app.post('/api/admin/entries', requireAdmin, (req, res) => {
  const studentName = String(req.body?.studentName || '').trim().slice(0, 80);
  const score = Number(req.body?.score);
  if (!studentName || Number.isNaN(score) || score < 0 || score > MAX_EXAM_SCORE) {
    return res.status(400).json({ error: 'Укажите имя и балл от 0 до 40' });
  }
  const pct = Math.round((score / MAX_EXAM_SCORE) * 100);
  const ts = nowIso();

  const created = insertAttemptAndFetch([
    studentName,
    'admin-entry',
    '[]',
    0,
    '[]',
    0,
    score,
    MAX_EXAM_SCORE,
    pct,
    'COMPLETED',
    ts,
    ts
  ]);
  scheduleBackupSnapshot();

  return res.status(201).json({ ok: true, attempt: created });
});

app.delete('/api/admin/attempts/:id', requireAdmin, (req, res) => {
  const id = parseValidId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Некорректный ID записи' });
  }
  const del = db.prepare('DELETE FROM exam_attempts WHERE id = ?');
  del.run([id]);
  del.finalize();
  activeAttemptQuestionMaps.delete(id);
  scheduleBackupSnapshot();
  return res.json({ ok: true });
});

app.post('/api/admin/clear-leaderboard', requireAdmin, (req, res) => {
  db.exec('DELETE FROM exam_attempts');
  activeAttemptQuestionMaps.clear();
  scheduleBackupSnapshot();
  return res.json({ ok: true });
});

app.post('/api/feedback', (req, res) => {
  const { authorLabel, overallRating, usabilityRating, techIssues, comment } = req.body || {};
  const ov = Number(overallRating || 5);
  if (ov < 1 || ov > 5) {
    return res.status(400).json({ error: 'Оценка от 1 до 5' });
  }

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
  scheduleBackupSnapshot();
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
  console.log(
    `Server running at http://localhost:${PORT} | Phone (same Wi-Fi): http://${lanIp}:${PORT} | Bank size: ${QUESTION_BANK.length}`
  );
});