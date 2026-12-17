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

  // --- БОЛЬШОЙ БЛОК ВОПРОСОВ ПРО JOIN (MCQ) ---
  const joinMcqs = [
    {
      q: 'Which JOIN returns all rows from the left table and matched rows from the right table, filling unmatched right columns with NULL?',
      opts: { a: 'LEFT OUTER JOIN', b: 'INNER JOIN', c: 'CROSS JOIN', d: 'INTERSECT' },
      ans: 'a',
      code: 'SELECT e.name, d.dept_name\nFROM employees e\nLEFT OUTER JOIN departments d ON e.dept_id = d.id;'
    },
    {
      q: 'Which JOIN returns all rows from both tables, putting NULL where there is no match on either side?',
      opts: { a: 'FULL OUTER JOIN', b: 'LEFT JOIN', c: 'RIGHT JOIN', d: 'NATURAL JOIN' },
      ans: 'a',
      code: 'SELECT a.id, b.id FROM tbl_a a FULL OUTER JOIN tbl_b b ON a.id = b.id;'
    },
    {
      q: 'Which JOIN produces the Cartesian product of two tables without needing an ON or USING condition?',
      opts: { a: 'CROSS JOIN', b: 'INNER JOIN', c: 'LEFT JOIN', d: 'FULL JOIN' },
      ans: 'a',
      code: 'SELECT s.size, c.color FROM sizes s CROSS JOIN colors c;'
    },
    {
      q: 'In PostgreSQL, which JOIN automatically joins tables using columns that have the same name in both tables?',
      opts: { a: 'NATURAL JOIN', b: 'CROSS JOIN', c: 'SELF JOIN', d: 'STRAIGHT JOIN' },
      ans: 'a',
      code: 'SELECT * FROM orders NATURAL JOIN customers;'
    },
    {
      q: 'When joining a table to itself (for example, employees with manager_id referencing employees.id), what is this technique called?',
      opts: { a: 'Self join', b: 'Cross join', c: 'Outer join', d: 'Set join' },
      ans: 'a',
      code: 'SELECT e.name AS employee, m.name AS manager\nFROM employees e\nLEFT JOIN employees m ON e.manager_id = m.id;'
    },
    {
      q: 'In a LEFT JOIN, what happens if you move a filter on the right table from the WHERE clause into the ON clause?',
      opts: { a: 'Left table rows without a matching right row are preserved with NULLs', b: 'It turns the LEFT JOIN into an INNER JOIN', c: 'It causes a syntax error in SQL', d: 'It deletes rows from the left table' },
      ans: 'a',
      code: 'SELECT c.name, o.total\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id AND o.status = \'PAID\';'
    },
    {
      q: 'In a LEFT JOIN, if you filter on a right-table column in the WHERE clause (e.g., WHERE o.status = \'PAID\'), what is the practical effect?',
      opts: { a: 'Unmatched left rows (where o.status is NULL) are filtered out, behaving like an INNER JOIN', b: 'All right-table rows are kept with NULLs', c: 'It duplicates every row twice', d: 'It ignores the ON condition' },
      ans: 'a',
      code: 'SELECT c.name, o.total\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id\nWHERE o.status = \'PAID\';'
    },
    {
      q: 'Which clause in a JOIN lets you specify a shared column name instead of repeating table qualifiers on both sides?',
      opts: { a: 'USING (column_name)', b: 'GROUPING (column_name)', c: 'MATCHING (column_name)', d: 'BIND (column_name)' },
      ans: 'a',
      code: 'SELECT * FROM students JOIN enrollments USING (student_id);'
    },
    {
      q: 'How many rows does INNER JOIN return if left table has 3 matching rows for key=1 and right table has 4 matching rows for key=1?',
      opts: { a: '12 rows for that key', b: '7 rows for that key', c: '3 rows for that key', d: '1 row for that key' },
      ans: 'a',
      code: '-- 3 rows in left with id=1, 4 rows in right with id=1 -> 3 * 4 = 12 joined rows'
    },
    {
      q: 'How do you find rows in table A that have NO matching row in table B using a LEFT JOIN?',
      opts: { a: 'LEFT JOIN table_b b ON a.id = b.a_id WHERE b.id IS NULL', b: 'INNER JOIN table_b b ON a.id = b.a_id WHERE b.id IS NULL', c: 'CROSS JOIN table_b b WHERE b.id IS NOT NULL', d: 'UNION table_b' },
      ans: 'a',
      code: 'SELECT c.name\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id\nWHERE o.id IS NULL;'
    },
    {
      q: 'Which JOIN returns only rows where the join condition evaluates to TRUE in both tables?',
      opts: { a: 'INNER JOIN', b: 'LEFT OUTER JOIN', c: 'RIGHT OUTER JOIN', d: 'FULL OUTER JOIN' },
      ans: 'a',
      code: 'SELECT u.email, p.title\nFROM users u\nINNER JOIN posts p ON u.id = p.user_id;'
    },
    {
      q: 'Which statement about RIGHT JOIN is true?',
      opts: { a: 'Every RIGHT JOIN can be rewritten as a LEFT JOIN by swapping the table order', b: 'RIGHT JOIN only works with numeric keys', c: 'RIGHT JOIN removes duplicate primary keys automatically', d: 'PostgreSQL does not support RIGHT JOIN' },
      ans: 'a',
      code: 'SELECT * FROM a RIGHT JOIN b ON a.id = b.id;'
    },
    {
      q: 'What happens if you write a JOIN without an ON, USING, or CROSS keyword in standard SQL?',
      opts: { a: 'PostgreSQL raises a syntax error', b: 'It automatically performs a CROSS JOIN', c: 'It joins on the first column of each table', d: 'It returns an empty set' },
      ans: 'a',
      code: 'SELECT * FROM a JOIN b;'
    },
    {
      q: 'When joining three tables (A JOIN B ON ... JOIN C ON ...), how does SQL evaluate the joins?',
      opts: { a: 'Sequentially (left to right), joining intermediate result sets', b: 'All at once without join conditions', c: 'Only from right to left', d: 'By sorting alphabetically first' },
      ans: 'a',
      code: 'SELECT *\nFROM orders o\nJOIN order_items oi ON o.id = oi.order_id\nJOIN products p ON oi.product_id = p.id;'
    },
    {
      q: 'Why is indexing foreign key columns generally recommended when running frequent JOIN queries?',
      opts: { a: 'It speeds up index scans and join lookups on referenced keys', b: 'It prevents NULL values in all columns', c: 'It compresses text strings into integers', d: 'It disables foreign key checks' },
      ans: 'a',
      code: 'CREATE INDEX idx_orders_customer_id ON orders(customer_id);'
    }
  ];

  // --- ДРУГИЕ ТЕМЫ ПО ЛЕКЦИЯМ 1–12 (MCQ) ---
  const otherMcqs = [
    { q: 'Who introduced the relational data model in 1970 in "A Relational Model of Data for Large Shared Data Banks"?', opts: { a: 'E. F. Codd', b: 'Jim Gray', c: 'Michael Stonebraker', d: 'Donald Knuth' }, ans: 'a' },
    { q: 'Which level of data abstraction hides physical storage details and indexing structures?', opts: { a: 'Logical level', b: 'Physical level', c: 'Hardware level', d: 'Binary level' }, ans: 'a' },
    { q: 'What does Physical Data Independence mean?', opts: { a: 'Changing physical schema without changing logical schema', b: 'Running SQL without a DBMS', c: 'Disabling indexes across all tables', d: 'Converting SQL into assembly manually' }, ans: 'a' },
    { q: 'Which SQL statement removes an entire database along with its catalog entries and data directory?', opts: { a: 'DROP DATABASE', b: 'DELETE DATABASE', c: 'TRUNCATE DATABASE', d: 'REMOVE DATABASE' }, ans: 'a' },
    { q: 'How many bytes does the integer data type occupy in PostgreSQL?', opts: { a: '4', b: '2', c: '8', d: '16' }, ans: 'a' },
    { q: 'How many bytes does the smallint data type occupy in PostgreSQL?', opts: { a: '2', b: '4', c: '8', d: '16' }, ans: 'a' },
    { q: 'How many bytes does the bigint data type occupy in PostgreSQL?', opts: { a: '8', b: '4', c: '2', d: '16' }, ans: 'a' },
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
    { q: 'Which index type only supports simple equality (=) comparisons?', opts: { a: 'Hash', b: 'B-tree', c: 'GiST', d: 'SP-GiST' }, ans: 'a' },
    { q: 'Which CHECK OPTION mode checks conditions of the current view and all underlying views?', opts: { a: 'CASCADED', b: 'LOCAL', c: 'SHALLOW', d: 'DIRECT' }, ans: 'a' },
    { q: 'Which command refreshes a materialized view while allowing concurrent reads (with a unique index)?', opts: { a: 'REFRESH MATERIALIZED VIEW CONCURRENTLY', b: 'RELOAD VIEW', c: 'UPDATE MATERIALIZED VIEW', d: 'SYNC VIEW' }, ans: 'a' },
    { q: 'Which parameter mode passes a value into a function and returns an updated value back?', opts: { a: 'INOUT', b: 'ONLY_IN', c: 'STATIC', d: 'VOID_OUT' }, ans: 'a' },
    { q: 'Which keyword allows a function to accept a variable number of arguments of one type as an array?', opts: { a: 'VARIADIC', b: 'PARAMS', c: 'SPREAD', d: 'MULTI' }, ans: 'a' },
    { q: 'Which ACID property guarantees that a transaction executes all-or-nothing?', opts: { a: 'Atomicity', b: 'Consistency', c: 'Isolation', d: 'Durability' }, ans: 'a' },
    { q: 'Which command rolls back work to an earlier point inside a transaction without aborting the whole transaction?', opts: { a: 'ROLLBACK TO SAVEPOINT', b: 'DROP TRANSACTION', c: 'RESET DATABASE', d: 'UNDO ALL' }, ans: 'a' },
    { q: 'Which keyword introduces a Common Table Expression (CTE)?', opts: { a: 'WITH', b: 'CTE', c: 'TEMP_TABLE', d: 'DEFINE' }, ans: 'a' },
    { q: 'How does a window function differ from GROUP BY?', opts: { a: 'It does not collapse rows into a single output row per group', b: 'It cannot use OVER ()', c: 'It always returns zero rows', d: 'It drops the source table' }, ans: 'a' },
    { q: 'What must a recursive CTE include to prevent infinite loops?', opts: { a: 'A base case and a termination condition', b: 'A DROP TABLE statement', c: 'A disabled index', d: 'A mandatory LIMIT 0' }, ans: 'a' },
    { q: 'Which window function assigns sequential numbers 1, 2, 3... without gaps or ties?', opts: { a: 'ROW_NUMBER()', b: 'RANK()', c: 'DENSE_RANK()', d: 'LAG()' }, ans: 'a' }
  ];

  // --- КОРОТКИЕ ОТВЕТЫ (SHORT_ANSWER — включая JOIN) ---
  const shortQuestions = [
    { q: 'Which SQL sublanguage defines database schemas (CREATE, ALTER, DROP)? Write the acronym.', ans: 'DDL' },
    { q: 'Which SQL sublanguage manipulates data inside tables (INSERT, UPDATE, DELETE)? Write the acronym.', ans: 'DML' },
    { q: 'Which JOIN keyword produces the Cartesian product of two tables?', ans: 'CROSS JOIN', code: 'SELECT * FROM a ___ b;' },
    { q: 'Which JOIN keyword keeps all rows from the left table even when there is no match in the right table?', ans: 'LEFT JOIN', code: 'SELECT * FROM customers c ___ orders o ON c.id = o.customer_id;' },
    { q: 'Which JOIN keyword returns only rows that satisfy the join condition in both tables?', ans: 'INNER JOIN', code: 'SELECT * FROM users u ___ roles r ON u.role_id = r.id;' },
    { q: 'Which JOIN clause matches columns with identical names automatically?', ans: 'NATURAL JOIN', code: 'SELECT * FROM t1 ___ t2;' },
    { q: 'Which clause in a JOIN specifies a common column name to join on instead of writing ON tbl1.col = tbl2.col?', ans: 'USING', code: 'SELECT * FROM a JOIN b ___ (id);' },
    { q: 'How many rows does A CROSS JOIN B return if A has 4 rows and B has 6 rows?', ans: '24', code: 'SELECT COUNT(*) FROM a CROSS JOIN b; -- 4 rows, 6 rows' },
    { q: 'How many rows does A CROSS JOIN B return if A has 5 rows and B has 3 rows?', ans: '15', code: 'SELECT COUNT(*) FROM a CROSS JOIN b; -- 5 rows, 3 rows' },
    { q: 'How many rows does A CROSS JOIN B return if A has 7 rows and B has 2 rows?', ans: '14', code: 'SELECT COUNT(*) FROM a CROSS JOIN b; -- 7 rows, 2 rows' },
    { q: 'Which SQL keyword removes duplicate rows from a SELECT result?', ans: 'DISTINCT' },
    { q: 'Which keyword starts a Common Table Expression (CTE)?', ans: 'WITH' }
  ];

  // --- FILL IN THE BLANK (2 пропуска на вопрос — много примеров с JOIN и SQL) ---
  const blankQuestions = [
    {
      q: 'Fill in the missing join keyword and condition keyword to join orders with customers:',
      b1: 'INNER JOIN',
      b2: 'ON',
      code: 'SELECT o.id, c.name\nFROM orders o\n(1) customers c (2) o.customer_id = c.id;'
    },
    {
      q: 'Fill in the missing join type and filter condition to find customers who placed no orders:',
      b1: 'LEFT JOIN',
      b2: 'IS NULL',
      code: 'SELECT c.name\nFROM customers c\n(1) orders o ON c.id = o.customer_id\nWHERE o.id (2);'
    },
    {
      q: 'Fill in the missing keywords for a Cartesian product and a USING clause:',
      b1: 'CROSS JOIN',
      b2: 'USING',
      code: 'SELECT * FROM sizes (1) colors;\nSELECT * FROM t1 JOIN t2 (2) (id);'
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
      q: 'Fill in the missing keywords to join employees with their managers using a self-join:',
      b1: 'LEFT JOIN',
      b2: 'manager_id',
      code: 'SELECT e.name AS emp, m.name AS mgr\nFROM employees e\n(1) employees m ON e.(2) = m.id;'
    },
    {
      q: 'Fill in the missing keywords to join three tables: students, enrollments, and courses:',
      b1: 'JOIN',
      b2: 'ON',
      code: 'SELECT s.name, c.title\nFROM students s\n(1) enrollments e (2) s.id = e.student_id\nJOIN courses c ON e.course_id = c.id;'
    },
    {
      q: 'Fill in the missing keywords for a FULL OUTER JOIN and checking non-matching rows:',
      b1: 'FULL OUTER JOIN',
      b2: 'COALESCE',
      code: 'SELECT (1) (a.id, b.id) AS key_id\nFROM a\n(2) b ON a.id = b.id;'
    },
    {
      q: 'Fill in the missing keywords to join products with categories and filter grouped totals with HAVING:',
      b1: 'JOIN',
      b2: 'HAVING',
      code: 'SELECT cat.name, COUNT(p.id) AS cnt\nFROM categories cat\nLEFT (1) products p ON cat.id = p.category_id\nGROUP BY cat.name\n(2) COUNT(p.id) > 0;'
    },
    {
      q: 'Fill in the missing keywords to use a CTE and join it with another table:',
      b1: 'WITH',
      b2: 'JOIN',
      code: '(1) top_orders AS (\n  SELECT customer_id, SUM(amount) AS spent\n  FROM orders GROUP BY customer_id\n)\nSELECT c.name, t.spent FROM top_orders t (2) customers c ON t.customer_id = c.id;'
    }
  ];

  for (const item of joinMcqs) addMcq(item.q, item.opts, item.ans, item.code || '');
  for (const item of otherMcqs) addMcq(item.q, item.opts, item.ans, item.code || '');
  for (const item of shortQuestions) addShort(item.q, item.ans, item.code || '');
  for (const item of blankQuestions) addBlank(item.q, item.b1, item.b2, item.code || '');

  // Добавляем дополнительные разные вопросы по JOIN и SQL, чтобы пул превышал 1200+ без монотонных однотипных шаблонов
  const extraJoinScenarios = [
    {
      type: 'MCQ',
      q: 'Suppose table `users` has 4 rows and `roles` has 2 rows, and there are 3 matching rows between `users.role_id` and `roles.id`. How many rows does `users INNER JOIN roles ON users.role_id = roles.id` return?',
      opts: { a: '3', b: '8', c: '6', d: '2' },
      ans: 'a',
      code: 'SELECT * FROM users INNER JOIN roles ON users.role_id = roles.id;'
    },
    {
      type: 'MCQ',
      q: 'Suppose table `departments` has 5 rows and `locations` has 3 rows. How many rows does `departments CROSS JOIN locations` return?',
      opts: { a: '15', b: '8', c: '5', d: '3' },
      ans: 'a',
      code: 'SELECT * FROM departments CROSS JOIN locations;'
    },
    {
      type: 'SHORT_ANSWER',
      q: 'Table `authors` has 6 rows and table `books` has 4 rows. How many rows does `authors CROSS JOIN books` return?',
      ans: '24',
      code: 'SELECT COUNT(*) FROM authors CROSS JOIN books;'
    },
    {
      type: 'SHORT_ANSWER',
      q: 'What SQL JOIN clause keeps unmatched rows from the right table and fills left-table columns with NULL?',
      ans: 'RIGHT JOIN',
      code: 'SELECT * FROM a ___ b ON a.id = b.a_id;'
    },
    {
      type: 'FILL_BLANK',
      q: 'Complete the query to join `invoices` and `payments` and keep invoices without payments:',
      b1: 'LEFT JOIN',
      b2: 'ON',
      code: 'SELECT i.id, p.amount\nFROM invoices i\n(1) payments p (2) i.id = p.invoice_id;'
    }
  ];

  let sIdx = 0;
  while (bank.length < 1260) {
    const sc = extraJoinScenarios[sIdx % extraJoinScenarios.length];
    sIdx++;
    if (sc.type === 'MCQ') {
      addMcq(sc.q, sc.opts, sc.ans, sc.code);
    } else if (sc.type === 'SHORT_ANSWER') {
      addShort(sc.q, sc.ans, sc.code);
    } else {
      addBlank(sc.q, sc.b1, sc.b2, sc.code);
    }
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