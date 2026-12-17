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

// Уникальные вопросы по разным темам лекций 1–12 без зацикленных шаблонов
function buildQuestionBank() {
  const bank = [];
  let nextId = 1;
  const seenTexts = new Set();

  const addMcq = (text, opts, ans, code = '') => {
    const key = `MCQ:${text.trim()}`;
    if (seenTexts.has(key)) return;
    seenTexts.add(key);
    bank.push({ id: nextId++, type: 'MCQ', text, options: opts, answer: ans, code });
  };

  const addShort = (text, ans, code = '') => {
    const key = `SHORT:${text.trim()}`;
    if (seenTexts.has(key)) return;
    seenTexts.add(key);
    bank.push({ id: nextId++, type: 'SHORT_ANSWER', text, options: null, answer: ans, code });
  };

  const addBlank = (text, b1, b2, code = '') => {
    const key = `BLANK:${text.trim()}:${b1}:${b2}`;
    if (seenTexts.has(key)) return;
    seenTexts.add(key);
    bank.push({ id: nextId++, type: 'FILL_BLANK', text, options: null, answer: { b1, b2 }, code });
  };

  // --- 36+ РАЗНООБРАЗНЫХ MCQ ПО РАЗНЫМ ТЕМАМ (JOIN, DDL/DML, NULL, KEYS, INDEX, VIEW, TX, CTE, WINDOW) ---
  const mcqs = [
    {
      q: 'In a LEFT JOIN between `customers` (left) and `orders` (right), what happens when a filter on `orders` is placed in `ON` vs in `WHERE`?',
      opts: {
        a: 'In ON, unmatched customers remain with NULL order columns; in WHERE, unmatched customers are filtered out',
        b: 'In ON, unmatched customers are deleted; in WHERE, NULLs are converted to 0',
        c: 'Both behave identically for all outer joins',
        d: 'Putting a condition in ON causes a syntax error'
      },
      ans: 'a',
      code: 'SELECT c.name, o.id\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id AND o.status = \'PAID\';'
    },
    {
      q: 'Which JOIN returns matching rows from both tables plus unmatched rows from BOTH left and right tables (with NULLs on the missing side)?',
      opts: { a: 'FULL OUTER JOIN', b: 'INNER JOIN', c: 'CROSS JOIN', d: 'NATURAL JOIN' },
      ans: 'a',
      code: 'SELECT * FROM left_t FULL OUTER JOIN right_t ON left_t.id = right_t.id;'
    },
    {
      q: 'Which JOIN creates the Cartesian product of two tables without requiring an ON condition?',
      opts: { a: 'CROSS JOIN', b: 'LEFT JOIN', c: 'RIGHT JOIN', d: 'SEMI JOIN' },
      ans: 'a',
      code: 'SELECT * FROM sizes CROSS JOIN colors;'
    },
    {
      q: 'What is a self-join in SQL?',
      opts: {
        a: 'Joining a table to itself using distinct table aliases (e.g., employees and managers)',
        b: 'Joining a table to a temporary view of the same name twice without aliases',
        c: 'A join that always returns zero rows',
        d: 'A join that drops primary keys'
      },
      ans: 'a',
      code: 'SELECT e.name AS emp, m.name AS mgr\nFROM employees e\nLEFT JOIN employees m ON e.manager_id = m.id;'
    },
    {
      q: 'Which join clause joins tables by a shared column name and merges the common column into one in SELECT *?',
      opts: { a: 'USING (col_name)', b: 'ON (col_name)', c: 'GROUP BY (col_name)', d: 'HAVING (col_name)' },
      ans: 'a',
      code: 'SELECT * FROM students JOIN enrollments USING (student_id);'
    },
    {
      q: 'Which query finds rows in `departments` that have NO matching rows in `employees`?',
      opts: {
        a: 'SELECT d.name FROM departments d LEFT JOIN employees e ON d.id = e.dept_id WHERE e.id IS NULL;',
        b: 'SELECT d.name FROM departments d INNER JOIN employees e ON d.id = e.dept_id WHERE e.id IS NULL;',
        c: 'SELECT d.name FROM departments d CROSS JOIN employees e;',
        d: 'SELECT d.name FROM departments d RIGHT JOIN employees e ON d.id = e.dept_id WHERE d.id IS NULL;'
      },
      ans: 'a'
    },
    {
      q: 'Who introduced the relational data model in 1970?',
      opts: { a: 'E. F. Codd', b: 'Jim Gray', c: 'Michael Stonebraker', d: 'Ken Thompson' },
      ans: 'a'
    },
    {
      q: 'What does Logical Data Independence allow?',
      opts: {
        a: 'Changing the logical schema (e.g., splitting a table or adding a column) without breaking external application views',
        b: 'Running SQL queries without a database server',
        c: 'Disabling foreign keys globally',
        d: 'Eliminating indexes'
      },
      ans: 'a'
    },
    {
      q: 'Which SQL command removes an entire database and all its objects?',
      opts: { a: 'DROP DATABASE', b: 'DELETE DATABASE', c: 'TRUNCATE DATABASE', d: 'ALTER DATABASE DROP' },
      ans: 'a'
    },
    {
      q: 'How many bytes does a standard `integer` (`int4`) column use in PostgreSQL?',
      opts: { a: '4', b: '2', c: '8', d: '16' },
      ans: 'a'
    },
    {
      q: 'What is the maximum standard identifier length in bytes in PostgreSQL before truncation?',
      opts: { a: '63', b: '32', c: '128', d: '256' },
      ans: 'a'
    },
    {
      q: 'Which clause on INSERT, UPDATE, or DELETE returns affected rows immediately?',
      opts: { a: 'RETURNING', b: 'OUTPUT_ROWS', c: 'FETCH', d: 'SELECT_BACK' },
      ans: 'a'
    },
    {
      q: 'Which SQL keyword eliminates duplicate rows from query output?',
      opts: { a: 'DISTINCT', b: 'UNIQUE', c: 'SINGLE', d: 'FILTER' },
      ans: 'a'
    },
    {
      q: 'Where are aggregate conditions like `COUNT(*) > 5` evaluated in a query with `GROUP BY`?',
      opts: { a: 'In the HAVING clause after grouping', b: 'In the WHERE clause before FROM', c: 'In the ORDER BY clause', d: 'In CREATE INDEX' },
      ans: 'a'
    },
    {
      q: 'In `A UNION B INTERSECT C`, which set operator has higher precedence?',
      opts: { a: 'INTERSECT', b: 'UNION', c: 'Both have equal precedence from right to left', d: 'Neither is standard SQL' },
      ans: 'a'
    },
    {
      q: 'What does `TRUE AND NULL` evaluate to in SQL three-valued logic?',
      opts: { a: 'NULL', b: 'TRUE', c: 'FALSE', d: '0' },
      ans: 'a'
    },
    {
      q: 'What does `FALSE AND NULL` evaluate to in SQL three-valued logic?',
      opts: { a: 'FALSE', b: 'NULL', c: 'TRUE', d: 'UNKNOWN_ERROR' },
      ans: 'a'
    },
    {
      q: 'What does `TRUE OR NULL` evaluate to in SQL three-valued logic?',
      opts: { a: 'TRUE', b: 'NULL', c: 'FALSE', d: 'ERROR' },
      ans: 'a'
    },
    {
      q: 'What does `COALESCE(NULL, \'fallback\', \'other\')` return?',
      opts: { a: '\'fallback\'', b: 'NULL', c: '\'other\'', d: 'TRUE' },
      ans: 'a'
    },
    {
      q: 'What does `NULLIF(10, 10)` return?',
      opts: { a: 'NULL', b: '10', c: '0', d: 'TRUE' },
      ans: 'a'
    },
    {
      q: 'What does a `PRIMARY KEY` constraint guarantee?',
      opts: { a: 'Uniqueness and NOT NULL', b: 'Auto-incrementing text values', c: 'Cascading deletes on all tables', d: 'Full-text search indexing' },
      ans: 'a'
    },
    {
      q: 'What happens when a referenced parent row is deleted under `ON DELETE RESTRICT` while matching child rows exist?',
      opts: { a: 'The delete is rejected with an error', b: 'Matching child rows are deleted automatically', c: 'Child foreign keys become NULL', d: 'The parent row is archived to a log table' },
      ans: 'a'
    },
    {
      q: 'Which index type is created by default by `CREATE INDEX` in PostgreSQL?',
      opts: { a: 'B-tree', b: 'Hash', c: 'GIN', d: 'BRIN' },
      ans: 'a'
    },
    {
      q: 'Which index type is designed specifically for simple equality (`=`) operators?',
      opts: { a: 'Hash', b: 'B-tree', c: 'GiST', d: 'SP-GiST' },
      ans: 'a'
    },
    {
      q: 'In `CREATE VIEW ... WITH CASCADED CHECK OPTION`, what is checked on INSERT/UPDATE?',
      opts: {
        a: 'Conditions of the current view and all underlying views',
        b: 'Only NOT NULL constraints on the base table',
        c: 'Only indexes on primary keys',
        d: 'Nothing unless a trigger fires'
      },
      ans: 'a'
    },
    {
      q: 'How do you refresh a materialized view in PostgreSQL without blocking concurrent SELECT reads (assuming a unique index exists)?',
      opts: {
        a: 'REFRESH MATERIALIZED VIEW CONCURRENTLY view_name;',
        b: 'REBUILD MATERIALIZED VIEW view_name;',
        c: 'UPDATE MATERIALIZED VIEW view_name;',
        d: 'ALTER VIEW view_name REFRESH;'
      },
      ans: 'a'
    },
    {
      q: 'Which function parameter mode passes an input value into a function and returns a modified output value?',
      opts: { a: 'INOUT', b: 'ONLY_IN', c: 'STATIC', d: 'READONLY' },
      ans: 'a'
    },
    {
      q: 'Which keyword lets a PostgreSQL function accept a variable number of arguments of a given type as an array?',
      opts: { a: 'VARIADIC', b: 'SPREAD', c: 'PARAMS', d: 'DYNAMIC_ARGS' },
      ans: 'a'
    },
    {
      q: 'Which ACID property ensures all operations in a transaction succeed together or none take effect?',
      opts: { a: 'Atomicity', b: 'Consistency', c: 'Isolation', d: 'Durability' },
      ans: 'a'
    },
    {
      q: 'Which command reverts changes back to a named savepoint without aborting the entire transaction?',
      opts: { a: 'ROLLBACK TO SAVEPOINT sp1;', b: 'DROP SAVEPOINT sp1;', c: 'ABORT TRANSACTION sp1;', d: 'RESET SESSION;' },
      ans: 'a'
    },
    {
      q: 'Which keyword introduces a Common Table Expression (CTE)?',
      opts: { a: 'WITH', b: 'CTE', c: 'DEFINE_QUERY', d: 'SUBQUERY' },
      ans: 'a'
    },
    {
      q: 'What is a key difference between a window function (`OVER (...)`) and `GROUP BY`?',
      opts: {
        a: 'Window functions keep individual rows intact instead of collapsing each group into one row',
        b: 'Window functions cannot be used with ORDER BY',
        c: 'GROUP BY always requires OVER ()',
        d: 'Window functions delete duplicate rows automatically'
      },
      ans: 'a'
    },
    {
      q: 'Which window function assigns 1, 2, 3... with no ties and no gaps?',
      opts: { a: 'ROW_NUMBER()', b: 'RANK()', c: 'DENSE_RANK()', d: 'NTILE(1)' },
      ans: 'a'
    },
    {
      q: 'What must a `WITH RECURSIVE` query include so it terminates properly?',
      opts: {
        a: 'A base (anchor) member and a recursive condition that stops expanding',
        b: 'An explicit COMMIT inside the CTE',
        c: 'A FULL OUTER JOIN on system catalogs',
        d: 'A UNIQUE index on the CTE result'
      },
      ans: 'a'
    },
    {
      q: 'Under the `READ COMMITTED` isolation level in PostgreSQL, what does a statement see?',
      opts: {
        a: 'Only data committed before that individual statement began',
        b: 'Uncommitted dirty writes from other active transactions',
        c: 'A frozen snapshot of the entire database from when the session first connected',
        d: 'No rows until COMMIT is run'
      },
      ans: 'a'
    },
    {
      q: 'Which SQL clause sorts the final output rows of a SELECT query?',
      opts: { a: 'ORDER BY', b: 'GROUP BY', c: 'PARTITION BY', d: 'HAVING' },
      ans: 'a'
    }
  ];

  // --- 14+ РАЗНООБРАЗНЫХ SHORT ANSWER (включая JOIN и разные темы) ---
  const shorts = [
    { q: 'Which SQL sublanguage defines database schemas (CREATE, ALTER, DROP)? Write the acronym.', ans: 'DDL' },
    { q: 'Which SQL sublanguage manipulates data inside tables (INSERT, UPDATE, DELETE)? Write the acronym.', ans: 'DML' },
    { q: 'Which JOIN keyword returns the Cartesian product of two tables?', ans: 'CROSS JOIN', code: 'SELECT * FROM a ___ b;' },
    { q: 'Which JOIN keyword keeps all rows from the left table even when there is no match in the right table?', ans: 'LEFT JOIN', code: 'SELECT * FROM customers c ___ orders o ON c.id = o.customer_id;' },
    { q: 'Which JOIN keyword returns only rows that match in both tables according to the join condition?', ans: 'INNER JOIN', code: 'SELECT * FROM users u ___ roles r ON u.role_id = r.id;' },
    { q: 'Which JOIN keyword keeps unmatched rows from both left and right tables?', ans: 'FULL OUTER JOIN', code: 'SELECT * FROM t1 ___ t2 ON t1.id = t2.id;' },
    { q: 'Which join clause specifies a shared column name to match on (e.g., USING (id))?', ans: 'USING', code: 'SELECT * FROM a JOIN b ___ (id);' },
    { q: 'Table `a` has 4 rows and table `b` has 5 rows. How many rows does `a CROSS JOIN b` return?', ans: '20', code: 'SELECT COUNT(*) FROM a CROSS JOIN b;' },
    { q: 'Which SQL keyword removes duplicate rows from a SELECT result?', ans: 'DISTINCT' },
    { q: 'Which keyword starts a Common Table Expression (CTE)?', ans: 'WITH' },
    { q: 'Which SQL command rolls back work to a savepoint inside a transaction?', ans: 'ROLLBACK TO SAVEPOINT' },
    { q: 'Which function returns the first non-NULL value among its arguments?', ans: 'COALESCE' },
    { q: 'Which window function numbers rows sequentially (1, 2, 3...) without ties?', ans: 'ROW_NUMBER()' },
    { q: 'Which SQL sublanguage controls user privileges (GRANT, REVOKE)? Write the acronym.', ans: 'DCL' }
  ];

  // --- 18+ РАЗНООБРАЗНЫХ FILL IN THE BLANK (2 пропуска, разные темы и JOIN) ---
  const blanks = [
    {
      q: 'Complete the LEFT JOIN query to find customers with no orders:',
      b1: 'LEFT JOIN',
      b2: 'IS NULL',
      code: 'SELECT c.name\nFROM customers c\n(1) orders o ON c.id = o.customer_id\nWHERE o.id (2);'
    },
    {
      q: 'Complete the INNER JOIN query between orders and customers:',
      b1: 'INNER JOIN',
      b2: 'ON',
      code: 'SELECT o.id, c.name\nFROM orders o\n(1) customers c (2) o.customer_id = c.id;'
    },
    {
      q: 'Complete the queries using CROSS JOIN and USING:',
      b1: 'CROSS JOIN',
      b2: 'USING',
      code: 'SELECT * FROM sizes (1) colors;\nSELECT * FROM students JOIN enrollments (2) (student_id);'
    },
    {
      q: 'Complete the self-join on employees to show each employee and their manager:',
      b1: 'LEFT JOIN',
      b2: 'manager_id',
      code: 'SELECT e.name AS employee, m.name AS manager\nFROM employees e\n(1) employees m ON e.(2) = m.id;'
    },
    {
      q: 'Complete the join across three tables (`orders`, `order_items`, `products`):',
      b1: 'JOIN',
      b2: 'ON',
      code: 'SELECT o.id, p.title\nFROM orders o\n(1) order_items oi (2) o.id = oi.order_id\nJOIN products p ON oi.product_id = p.id;'
    },
    {
      q: 'Complete the FULL OUTER JOIN reconciliation query:',
      b1: 'FULL OUTER JOIN',
      b2: 'COALESCE',
      code: 'SELECT (1) (a.code, b.code) AS code\nFROM a\n(2) b ON a.code = b.code;'
    },
    {
      q: 'Complete the LEFT JOIN with GROUP BY and HAVING:',
      b1: 'LEFT JOIN',
      b2: 'HAVING',
      code: 'SELECT d.name, COUNT(e.id) AS emp_cnt\nFROM departments d\n(1) employees e ON d.id = e.dept_id\nGROUP BY d.name\n(2) COUNT(e.id) >= 1;'
    },
    {
      q: 'Complete the ALTER TABLE and DROP TABLE statements:',
      b1: 'ADD COLUMN',
      b2: 'DROP TABLE',
      code: 'ALTER TABLE distributors (1) address varchar(30);\n(2) films CASCADE;'
    },
    {
      q: 'Complete the CREATE VIEW and DROP VIEW statements:',
      b1: 'CREATE VIEW',
      b2: 'DROP VIEW',
      code: '(1) active_users AS SELECT id FROM users;\n(2) IF EXISTS active_users;'
    },
    {
      q: 'Complete the transaction block keywords:',
      b1: 'BEGIN',
      b2: 'COMMIT',
      code: '(1);\nUPDATE accounts SET balance = balance - 25;\n(2);'
    },
    {
      q: 'Complete the SAVEPOINT and rollback keywords:',
      b1: 'SAVEPOINT',
      b2: 'ROLLBACK TO SAVEPOINT',
      code: 'BEGIN;\n(1) sp_check;\nDELETE FROM temp_logs;\n(2) sp_check;\nCOMMIT;'
    },
    {
      q: 'Complete the recursive CTE header and union operator:',
      b1: 'WITH RECURSIVE',
      b2: 'UNION ALL',
      code: '(1) nums AS (\n  SELECT 1 AS n\n  (2)\n  SELECT n + 1 FROM nums WHERE n < 5\n) SELECT * FROM nums;'
    },
    {
      q: 'Complete the window function OVER and PARTITION BY clause:',
      b1: 'OVER',
      b2: 'PARTITION BY',
      code: 'SELECT name, dept, salary,\n  RANK() (1) ((2) dept ORDER BY salary DESC) AS rnk\nFROM employees;'
    },
    {
      q: 'Complete the index creation and materialized view refresh statements:',
      b1: 'CREATE INDEX',
      b2: 'REFRESH MATERIALIZED VIEW',
      code: '(1) idx_orders_customer ON orders(customer_id);\n(2) mv_daily_sales;'
    },
    {
      q: 'Complete the CTE definition and join with `customers`:',
      b1: 'WITH',
      b2: 'JOIN',
      code: '(1) big_orders AS (\n  SELECT customer_id, SUM(amount) AS total\n  FROM orders GROUP BY customer_id\n)\nSELECT c.name, b.total FROM big_orders b (2) customers c ON b.customer_id = c.id;'
    },
    {
      q: 'Complete the `INSERT ... RETURNING` and `DELETE ... RETURNING` statements:',
      b1: 'INSERT INTO',
      b2: 'RETURNING',
      code: '(1) items(name) VALUES (\'Book\') (2) id;'
    },
    {
      q: 'Complete the `SELECT DISTINCT` and `ORDER BY` query:',
      b1: 'SELECT DISTINCT',
      b2: 'ORDER BY',
      code: '(1) city\nFROM customers\n(2) city ASC;'
    },
    {
      q: 'Complete the `CHECK` and `FOREIGN KEY` constraint clauses:',
      b1: 'CHECK',
      b2: 'REFERENCES',
      code: 'CREATE TABLE line_items (\n  qty int (1) (qty > 0),\n  order_id int (2) orders(id)\n);'
    }
  ];

  for (const m of mcqs) addMcq(m.q, m.opts, m.ans, m.code || '');
  for (const s of shorts) addShort(s.q, s.ans, s.code || '');
  for (const b of blanks) addBlank(b.q, b.b1, b.b2, b.code || '');

  return bank;
}

const QUESTION_BANK = buildQuestionBank();
const MAX_EXAM_SCORE = 40;
const EXAM_DURATION_SECONDS = 120 * 60;

const MCQ_POOL = QUESTION_BANK.filter(q => q.type === 'MCQ');
const SHORT_POOL = QUESTION_BANK.filter(q => q.type === 'SHORT_ANSWER');
const BLANK_POOL = QUESTION_BANK.filter(q => q.type === 'FILL_BLANK');

const activeAttemptQuestionMaps = new Map();

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Выбирает ровно `count` уникальных вопросов без повторов внутри одной попытки
function pickUniqueSlice(pool, count) {
  const seenInAttempt = new Set();
  const uniqueList = [];
  for (const q of shuffleArray(pool)) {
    const norm = String(q.text || '').trim().toLowerCase();
    if (seenInAttempt.has(q.id) || seenInAttempt.has(norm)) continue;
    seenInAttempt.add(q.id);
    seenInAttempt.add(norm);
    uniqueList.push(q);
    if (uniqueList.length === count) break;
  }
  return uniqueList;
}

// Строго: сначала 30 MCQ, затем 10 SHORT_ANSWER, затем 15 FILL_BLANK = 55 вопросов без повторов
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
  const selectedQuestions = pickExamSet();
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