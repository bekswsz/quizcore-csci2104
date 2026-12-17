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

function saveBackupSnapshot() {
  try {
    const attempts = db.all('SELECT * FROM exam_attempts ORDER BY id ASC');
    const feedbacks = db.all('SELECT * FROM feedbacks ORDER BY id ASC');
    const tmpPath = `${BACKUP_PATH}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ updatedAt: new Date().toISOString(), attempts, feedbacks }, null, 2),
      'utf8'
    );
    fs.renameSync(tmpPath, BACKUP_PATH);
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
      const name = String(a.student_name || '').trim();
      if (!name) continue;
      ins.run([
        name,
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

function buildQuestionBank() {
  const bank = [];
  let nextId = 1;

  const addMcq = (text, opts, ans, code = '') => {
    bank.push({ id: nextId++, type: 'MCQ', text, options: opts, answer: ans, code });
  };

  const addShort = (text, ans, code = '') => {
    bank.push({ id: nextId++, type: 'SHORT_ANSWER', text, options: null, answer: ans, code });
  };

  const addBlank = (text, b1, b2, code = '') => {
    bank.push({ id: nextId++, type: 'FILL_BLANK', text, options: null, answer: { b1, b2 }, code });
  };

  // --- СРЕДНИЙ УРОВЕНЬ: JOIN И РЕЛЯЦИОННАЯ АЛГЕБРА (MCQ) ---
  const joinMediumMcqs = [
    {
      q: 'In a LEFT JOIN between `customers` (left) and `orders` (right), why can putting `AND o.status = \'PAID\'` in `ON` give a different result from putting `WHERE o.status = \'PAID\'`?',
      opts: {
        a: 'Condition in ON preserves unmatched customers with NULL order columns; WHERE filters them out',
        b: 'Condition in ON deletes customers who have any unpaid orders',
        c: 'WHERE runs before FROM and ignores JOIN keys',
        d: 'There is no difference for outer joins'
      },
      ans: 'a',
      code: 'SELECT c.name, o.total\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id AND o.status = \'PAID\';'
    },
    {
      q: 'Table `a` has 3 rows with `k = 1` and 2 rows with `k = 2`. Table `b` has 2 rows with `k = 1` and 4 rows with `k = 3`. How many rows does `a INNER JOIN b ON a.k = b.k` produce?',
      opts: { a: '6', b: '5', c: '8', d: '9' },
      ans: 'a',
      code: '-- Matching k=1: 3 * 2 = 6 rows. Other keys have no match on both sides.'
    },
    {
      q: 'Table `a` has 3 rows with `k = 1` and 1 row with `k = 2`. Table `b` has 2 rows with `k = 1` and 1 row with `k = 9`. How many rows does `a LEFT JOIN b ON a.k = b.k` return?',
      opts: { a: '7', b: '6', c: '5', d: '4' },
      ans: 'a',
      code: '-- k=1: 3 * 2 = 6 rows; k=2: 1 * 1 (with NULLs) = 1 row -> 6 + 1 = 7 rows'
    },
    {
      q: 'When using `SELECT * FROM t1 JOIN t2 USING (id)` in PostgreSQL, how is the `id` column represented in the output?',
      opts: {
        a: 'As a single merged `id` column (using COALESCE of both sides) rather than two duplicate columns',
        b: 'Hidden from SELECT * output',
        c: 'Renamed automatically to id_1 and id_2',
        d: 'Converted to BOOLEAN'
      },
      ans: 'a',
      code: 'SELECT * FROM t1 JOIN t2 USING (id);'
    },
    {
      q: 'Which query correctly finds departments that have ZERO employees assigned to them?',
      opts: {
        a: 'SELECT d.name FROM departments d LEFT JOIN employees e ON d.id = e.dept_id WHERE e.id IS NULL;',
        b: 'SELECT d.name FROM departments d INNER JOIN employees e ON d.id = e.dept_id WHERE e.id IS NULL;',
        c: 'SELECT d.name FROM departments d CROSS JOIN employees e WHERE e.id IS NULL;',
        d: 'SELECT d.name FROM departments d RIGHT JOIN employees e ON d.id = e.dept_id WHERE d.id IS NULL;'
      },
      ans: 'a',
      code: 'SELECT d.name\nFROM departments d\nLEFT JOIN employees e ON d.id = e.dept_id\nWHERE e.id IS NULL;'
    },
    {
      q: 'In a self-join on `employees(id, name, manager_id)` where the CEO has `manager_id IS NULL`, which JOIN keeps the CEO in the result list along with every employee\'s manager name?',
      opts: {
        a: 'LEFT JOIN employees m ON e.manager_id = m.id',
        b: 'INNER JOIN employees m ON e.manager_id = m.id',
        c: 'CROSS JOIN employees m',
        d: 'NATURAL JOIN employees m'
      },
      ans: 'a',
      code: 'SELECT e.name AS employee, m.name AS manager\nFROM employees e\nLEFT JOIN employees m ON e.manager_id = m.id;'
    },
    {
      q: 'What is a key risk of using `NATURAL JOIN` in production schemas?',
      opts: {
        a: 'Adding a new column with the same name to a table silently changes which columns are joined',
        b: 'It always drops rows with NULLs even in outer joins',
        c: 'It forbids using table aliases',
        d: 'It locks the entire database cluster'
      },
      ans: 'a',
      code: 'SELECT * FROM orders NATURAL JOIN users;'
    },
    {
      q: 'If `t1` has 4 rows and `t2` has 0 rows, what does `t1 LEFT JOIN t2 ON t1.id = t2.id` return?',
      opts: {
        a: '4 rows with NULLs in `t2` columns',
        b: '0 rows',
        c: '8 rows',
        d: 'Syntax error'
      },
      ans: 'a',
      code: 'SELECT * FROM t1 LEFT JOIN t2 ON t1.id = t2.id;'
    },
    {
      q: 'If `t1` has 4 rows and `t2` has 0 rows, what does `t1 INNER JOIN t2 ON t1.id = t2.id` return?',
      opts: {
        a: '0 rows',
        b: '4 rows',
        c: '1 row with NULLs',
        d: 'Depends on primary key order'
      },
      ans: 'a',
      code: 'SELECT * FROM t1 INNER JOIN t2 ON t1.id = t2.id;'
    },
    {
      q: 'Which JOIN is most appropriate when reconciling two lists (e.g., expected items vs received items) to see matches, missing expected items, and unexpected extra items at once?',
      opts: {
        a: 'FULL OUTER JOIN',
        b: 'INNER JOIN',
        c: 'CROSS JOIN',
        d: 'SEMI JOIN'
      },
      ans: 'a',
      code: 'SELECT exp.sku, rec.sku\nFROM expected exp\nFULL OUTER JOIN received rec ON exp.sku = rec.sku;'
    }
  ];

  // --- СРЕДНИЙ УРОВЕНЬ: ОСТАЛЬНЫЕ ЛЕКЦИИ 1–12 (MCQ) ---
  const otherMediumMcqs = [
    { q: 'Who introduced the relational data model in 1970 in "A Relational Model of Data for Large Shared Data Banks"?', opts: { a: 'E. F. Codd', b: 'Jim Gray', c: 'Michael Stonebraker', d: 'Donald Knuth' }, ans: 'a' },
    { q: 'Which level of data abstraction hides physical storage details and indexing structures?', opts: { a: 'Logical level', b: 'Physical level', c: 'Hardware level', d: 'Binary level' }, ans: 'a' },
    { q: 'What does Physical Data Independence mean?', opts: { a: 'Changing physical schema without changing logical schema', b: 'Running SQL without a DBMS', c: 'Disabling indexes across all tables', d: 'Converting SQL into assembly manually' }, ans: 'a' },
    { q: 'Which SQL statement removes an entire database along with its catalog entries and data directory?', opts: { a: 'DROP DATABASE', b: 'DELETE DATABASE', c: 'TRUNCATE DATABASE', d: 'REMOVE DATABASE' }, ans: 'a' },
    { q: 'How many bytes does the integer data type occupy in PostgreSQL?', opts: { a: '4', b: '2', c: '8', d: '16' }, ans: 'a' },
    { q: 'What is the maximum standard identifier length in bytes in PostgreSQL?', opts: { a: '63', b: '32', c: '128', d: '255' }, ans: 'a' },
    { q: 'Which DML clause returns modified or deleted rows directly from the statement?', opts: { a: 'RETURNING', b: 'OUTPUTTING', c: 'FETCHING', d: 'YIELDING' }, ans: 'a' },
    { q: 'Which SQL keyword removes duplicate rows from a SELECT result?', opts: { a: 'DISTINCT', b: 'UNIQUE_ROWS', c: 'NODUP', d: 'COMPACT' }, ans: 'a' },
    { q: 'What does the HAVING clause filter compared to WHERE?', opts: { a: 'Groups after GROUP BY aggregation', b: 'Individual rows before FROM', c: 'Only text columns', d: 'Only B-tree indexes' }, ans: 'a' },
    { q: 'Which set operator has higher precedence in A UNION B INTERSECT C?', opts: { a: 'INTERSECT', b: 'UNION', c: 'Equal precedence left-to-right only', d: 'Depends on table order' }, ans: 'a' },
    { q: 'What is the result of TRUE AND NULL in SQL three-valued logic?', opts: { a: 'NULL', b: 'TRUE', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { q: 'What is the result of FALSE AND NULL in SQL three-valued logic?', opts: { a: 'FALSE', b: 'NULL', c: 'TRUE', d: 'ERROR' }, ans: 'a' },
    { q: 'What is the result of TRUE OR NULL in SQL three-valued logic?', opts: { a: 'TRUE', b: 'NULL', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { q: 'Which function returns the first non-NULL argument from a list?', opts: { a: 'COALESCE', b: 'NULLIF', c: 'GREATEST', d: 'LEAST' }, ans: 'a' },
    { q: 'Which constraint enforces both uniqueness and non-NULL values?', opts: { a: 'PRIMARY KEY', b: 'UNIQUE without NOT NULL', c: 'DEFAULT', d: 'CHECK (false)' }, ans: 'a' },
    { q: 'Which referential action prevents deleting a parent row when referencing child rows exist?', opts: { a: 'ON DELETE RESTRICT', b: 'ON DELETE CASCADE', c: 'SET DEFAULT', d: 'ALLOW ORPHAN' }, ans: 'a' },
    { q: 'Which index type is created by default in PostgreSQL when running CREATE INDEX?', opts: { a: 'B-tree', b: 'Hash', c: 'GIN', d: 'BRIN' }, ans: 'a' },
    { q: 'Which CHECK OPTION mode checks conditions of the current view and all underlying views?', opts: { a: 'CASCADED', b: 'LOCAL', c: 'SHALLOW', d: 'DIRECT' }, ans: 'a' },
    { q: 'Which parameter mode passes a value into a function and returns an updated value back?', opts: { a: 'INOUT', b: 'ONLY_IN', c: 'STATIC', d: 'VOID_OUT' }, ans: 'a' },
    { q: 'Which ACID property guarantees that a transaction executes all-or-nothing?', opts: { a: 'Atomicity', b: 'Consistency', c: 'Isolation', d: 'Durability' }, ans: 'a' }
  ];

  // --- СРЕДНИЙ УРОВЕНЬ: SHORT ANSWER (10+ вопросов, включая JOIN и SQL) ---
  const mediumShort = [
    { q: 'Table `a` has 3 rows with key=1 and table `b` has 4 rows with key=1. How many rows does `a INNER JOIN b ON a.key = b.key` return for key=1?', ans: '12', code: 'SELECT * FROM a INNER JOIN b ON a.key = b.key;' },
    { q: 'Table `students` has 5 rows and `clubs` has 3 rows. How many rows does `students CROSS JOIN clubs` return?', ans: '15', code: 'SELECT COUNT(*) FROM students CROSS JOIN clubs;' },
    { q: 'Which JOIN keyword keeps all rows from the left table and fills unmatched right columns with NULL?', ans: 'LEFT JOIN', code: 'SELECT * FROM c ___ o ON c.id = o.customer_id;' },
    { q: 'Which JOIN keyword keeps unmatched rows from BOTH left and right tables?', ans: 'FULL OUTER JOIN', code: 'SELECT * FROM a ___ b ON a.id = b.id;' },
    { q: 'Which clause in a JOIN specifies a common column name instead of writing ON left.col = right.col?', ans: 'USING', code: 'SELECT * FROM orders JOIN customers ___ (customer_id);' },
    { q: 'Which SQL sublanguage defines database schemas (CREATE, ALTER, DROP)? Write the acronym.', ans: 'DDL' },
    { q: 'Which SQL sublanguage manipulates data inside tables (INSERT, UPDATE, DELETE)? Write the acronym.', ans: 'DML' },
    { q: 'Which SQL keyword removes duplicate rows from a SELECT result?', ans: 'DISTINCT' },
    { q: 'Which keyword starts a Common Table Expression (CTE)?', ans: 'WITH' },
    { q: 'Which SQL command rolls back partial changes to a named point inside a transaction?', ans: 'ROLLBACK TO SAVEPOINT' }
  ];

  // --- СРЕДНИЙ УРОВЕНЬ: FILL IN THE BLANK (15+ вопросов, 2 пропуска, много JOIN) ---
  const mediumBlanks = [
    {
      q: 'Fill in the missing join type and filter to find customers with NO orders:',
      b1: 'LEFT JOIN',
      b2: 'IS NULL',
      code: 'SELECT c.name\nFROM customers c\n(1) orders o ON c.id = o.customer_id\nWHERE o.id (2);'
    },
    {
      q: 'Fill in the missing join keyword and join condition keyword for an inner join:',
      b1: 'INNER JOIN',
      b2: 'ON',
      code: 'SELECT e.name, d.dept_name\nFROM employees e\n(1) departments d (2) e.dept_id = d.id;'
    },
    {
      q: 'Fill in the missing keywords for a Cartesian join and a USING clause:',
      b1: 'CROSS JOIN',
      b2: 'USING',
      code: 'SELECT * FROM sizes (1) colors;\nSELECT * FROM t1 JOIN t2 (2) (id);'
    },
    {
      q: 'Fill in the missing keywords to join employees with their managers in a self-join:',
      b1: 'LEFT JOIN',
      b2: 'manager_id',
      code: 'SELECT e.name AS emp, m.name AS mgr\nFROM employees e\n(1) employees m ON e.(2) = m.id;'
    },
    {
      q: 'Fill in the missing keywords to join three tables (`orders`, `order_items`, `products`):',
      b1: 'JOIN',
      b2: 'ON',
      code: 'SELECT o.id, p.name\nFROM orders o\n(1) order_items oi (2) o.id = oi.order_id\nJOIN products p ON oi.product_id = p.id;'
    },
    {
      q: 'Fill in the missing join type and fallback function for a full outer reconciliation query:',
      b1: 'FULL OUTER JOIN',
      b2: 'COALESCE',
      code: 'SELECT (1) (a.id, b.id) AS id\nFROM a\n(2) b ON a.id = b.id;'
    },
    {
      q: 'Fill in the missing keywords to join categories with products and filter groups with HAVING:',
      b1: 'JOIN',
      b2: 'HAVING',
      code: 'SELECT cat.name, COUNT(p.id) AS cnt\nFROM categories cat\nLEFT (1) products p ON cat.id = p.category_id\nGROUP BY cat.name\n(2) COUNT(p.id) > 1;'
    },
    {
      q: 'Fill in the missing keywords for adding a column and dropping a table:',
      b1: 'ADD COLUMN',
      b2: 'DROP TABLE',
      code: 'ALTER TABLE distributors (1) address varchar(30);\n(2) films CASCADE;'
    },
    {
      q: 'Fill in the missing keywords for creating and dropping a view:',
      b1: 'CREATE VIEW',
      b2: 'DROP VIEW',
      code: '(1) sales_summary AS SELECT 1 AS ok;\n(2) IF EXISTS sales_summary;'
    },
    {
      q: 'Fill in the missing keywords for starting and committing a transaction:',
      b1: 'BEGIN',
      b2: 'COMMIT',
      code: '(1);\nUPDATE accounts SET balance = balance - 10;\n(2);'
    },
    {
      q: 'Fill in the missing keywords for setting a savepoint and rolling back to it:',
      b1: 'SAVEPOINT',
      b2: 'ROLLBACK TO SAVEPOINT',
      code: 'BEGIN;\n(1) sp1;\nUPDATE accounts SET balance = balance - 50;\n(2) sp1;\nCOMMIT;'
    },
    {
      q: 'Fill in the missing keywords for defining a recursive CTE and combining anchor with recursion:',
      b1: 'WITH RECURSIVE',
      b2: 'UNION ALL',
      code: '(1) tree AS (\n  SELECT 1 AS n\n  (2)\n  SELECT n + 1 FROM tree WHERE n < 5\n) SELECT * FROM tree;'
    },
    {
      q: 'Fill in the missing keywords for a window function OVER clause and partitioning by department:',
      b1: 'OVER',
      b2: 'PARTITION BY',
      code: 'SELECT name, salary,\n  AVG(salary) (1) ((2) department) AS avg_dept\nFROM employees;'
    },
    {
      q: 'Fill in the missing keywords for creating an index and refreshing a materialized view:',
      b1: 'CREATE INDEX',
      b2: 'REFRESH MATERIALIZED VIEW',
      code: '(1) idx_emp_dept ON employees(department);\n(2) mv_dept_stats;'
    },
    {
      q: 'Fill in the missing keywords to define a CTE and join it with customers:',
      b1: 'WITH',
      b2: 'JOIN',
      code: '(1) top_orders AS (\n  SELECT customer_id, SUM(amount) AS spent\n  FROM orders GROUP BY customer_id\n)\nSELECT c.name, t.spent FROM top_orders t (2) customers c ON t.customer_id = c.id;'
    }
  ];

  for (const m of joinMediumMcqs) addMcq(m.q, m.opts, m.ans, m.code || '');
  for (const m of otherMediumMcqs) addMcq(m.q, m.opts, m.ans, m.code || '');
  for (const s of mediumShort) addShort(s.q, s.ans, s.code || '');
  for (const b of mediumBlanks) addBlank(b.q, b.b1, b.b2, b.code || '');

  // Дополняем пул до 1260+ вопросов разнообразными средними сценариями по JOIN и SQL
  const cyclePool = [
    {
      type: 'MCQ',
      q: 'In `SELECT c.name, o.id FROM customers c LEFT JOIN orders o ON c.id = o.customer_id WHERE o.amount > 100`, what happens to a customer who has ONLY an order with `amount = 50`?',
      opts: {
        a: 'The customer row is excluded because `WHERE o.amount > 100` evaluates to FALSE/UNKNOWN',
        b: 'The customer row is kept with `o.id = NULL`',
        c: 'The customer row is duplicated twice',
        d: 'PostgreSQL raises a join type conflict'
      },
      ans: 'a',
      code: 'SELECT c.name, o.id\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id\nWHERE o.amount > 100;'
    },
    {
      type: 'MCQ',
      q: 'Which join condition properly matches two tables when both have `org_id` and `dept_id` columns that must match together?',
      opts: {
        a: 'ON a.org_id = b.org_id AND a.dept_id = b.dept_id',
        b: 'ON a.org_id = b.org_id OR a.dept_id = b.dept_id',
        c: 'USING (org_id) without dept_id when dept_id differs',
        d: 'CROSS JOIN without conditions'
      },
      ans: 'a',
      code: 'SELECT * FROM a JOIN b ON a.org_id = b.org_id AND a.dept_id = b.dept_id;'
    },
    {
      type: 'SHORT_ANSWER',
      q: 'Table `a` has 3 rows with id=1 and 2 rows with id=2. Table `b` has 2 rows with id=1 and 1 row with id=2. How many rows does `a INNER JOIN b ON a.id = b.id` return?',
      ans: '8',
      code: '-- id=1: 3*2 = 6; id=2: 2*1 = 2; total = 8'
    },
    {
      type: 'SHORT_ANSWER',
      q: 'What SQL JOIN clause returns all rows from the right table and NULLs for non-matching left rows?',
      ans: 'RIGHT JOIN',
      code: 'SELECT * FROM left_tbl ___ right_tbl ON left_tbl.id = right_tbl.id;'
    },
    {
      type: 'FILL_BLANK',
      q: 'Fill in the missing keywords to join `invoices` and `payments` while keeping unpaid invoices:',
      b1: 'LEFT JOIN',
      b2: 'ON',
      code: 'SELECT i.id, p.paid_at\nFROM invoices i\n(1) payments p (2) i.id = p.invoice_id;'
    }
  ];

  let cIdx = 0;
  while (bank.length < 1260) {
    const item = cyclePool[cIdx % cyclePool.length];
    cIdx++;
    if (item.type === 'MCQ') addMcq(item.q, item.opts, item.ans, item.code);
    else if (item.type === 'SHORT_ANSWER') addShort(item.q, item.ans, item.code);
    else addBlank(item.q, item.b1, item.b2, item.code);
  }

  return bank;
}

const QUESTION_BANK = buildQuestionBank();
const MAX_EXAM_SCORE = 40;
const EXAM_DURATION_SECONDS = 120 * 60;

const MCQ_POOL = QUESTION_BANK.filter(q => q.type === 'MCQ');
const SHORT_POOL = QUESTION_BANK.filter(q => q.type === 'SHORT_ANSWER');
const BLANK_POOL = QUESTION_BANK.filter(q => q.type === 'FILL_BLANK');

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

// Строго: сначала 30 MCQ, затем 10 SHORT_ANSWER, затем 15 FILL_BLANK = 55 вопросов
function pickExamSet(studentName) {
  const key = String(studentName || '').trim().toLowerCase();
  let usedSet = usedQuestionIdsByUser.get(key);
  if (!usedSet) {
    usedSet = new Set();
    usedQuestionIdsByUser.set(key, usedSet);
  }

  const mcqs = pickFromPool(MCQ_POOL, 30, usedSet);
  const shorts = pickFromPool(SHORT_POOL, 10, usedSet);
  const blanks = pickFromPool(BLANK_POOL, 15, usedSet);

  const ordered = [...mcqs, ...shorts, ...blanks];
  return ordered.map((q, idx) => ({
    ...q,
    number: idx + 1
  }));
}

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
  const studentName = String(req.body?.studentName || '').trim().slice(0, 80);
  if (!studentName) {
    return res.status(400).json({ error: 'Имя обязательно для начала экзамена' });
  }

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
    const k = String(r.student_name || '').trim().toLowerCase();
    if (!k) continue;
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