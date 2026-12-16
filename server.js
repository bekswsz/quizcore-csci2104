require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Database } = require('node-sqlite3-wasm');
const nodemailer = require('nodemailer');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = path.join(__dirname, 'csci2104_databases.db');
const PUBLIC_DIR = path.join(__dirname, 'public');

const OWNER_EMAIL = (process.env.ADMIN_EMAIL || 'temyrhanbeksultan@gmail.com').trim().toLowerCase();
const OWNER_USERNAME = (process.env.ADMIN_USERNAME || 'beksultan').trim().toLowerCase();

if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(express.static(PUBLIC_DIR));

const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'STUDENT',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ip_address TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token TEXT UNIQUE NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT NOT NULL,
    full_name TEXT NOT NULL,
    event_type TEXT NOT NULL,
    target_path TEXT NOT NULL,
    details TEXT,
    ip_address TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exam_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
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
    finished_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS feedbacks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    author_label TEXT,
    overall_rating INTEGER NOT NULL,
    usability_rating INTEGER NOT NULL,
    tech_issues INTEGER NOT NULL DEFAULT 0,
    comment TEXT,
    created_at TEXT NOT NULL
  );
`);

db.exec(`
  UPDATE exam_attempts
  SET score = CASE WHEN score > 40 THEN ROUND((score / 80.0) * 40.0 * 2) / 2.0 ELSE score END,
      max_score = 40,
      percentage = CASE
        WHEN status = 'DISQUALIFIED_VIOLATIONS' THEN 0
        ELSE CAST(ROUND(((CASE WHEN score > 40 THEN ROUND((score / 80.0) * 40.0 * 2) / 2.0 ELSE score END) / 40.0) * 100) AS INTEGER)
      END
  WHERE max_score != 40 OR score > 40;
`);

const BASE_MCQ = [
  {
    text: 'Which join type never adds NULL-extended rows to the result?',
    options: { a: 'RIGHT JOIN', b: 'INNER JOIN', c: 'LEFT JOIN', d: 'FULL JOIN' },
    answer: 'b'
  },
  {
    text: 'Which advantage does a CTE have over an ordinary subquery?',
    options: {
      a: 'A CTE is stored in the database and can be used by other queries',
      b: 'A CTE can modify the structure of the tables it reads',
      c: 'A CTE can be referenced multiple times in the query, while a subquery has to be repeated',
      d: 'A CTE is always executed much faster than a subquery'
    },
    answer: 'c'
  },
  {
    text: 'How many columns does this query return?\nTables `t(a, b, c)` and `u(a, b, d)`.',
    code: 'SELECT * FROM t JOIN u USING (a, b);',
    options: { a: '3', b: '6', c: '5', d: '4' },
    answer: 'd'
  },
  {
    text: 'What is the key difference between a window function and GROUP BY?',
    options: {
      a: 'A window function does not collapse rows: every input row stays in the result',
      b: 'A window function cannot compute aggregates such as SUM or AVG',
      c: 'A window function returns one row per group',
      d: 'A window function can be used only with one table'
    },
    answer: 'a'
  },
  {
    text: 'Table `accounts(name, balance)` has rows for Alice, Bob and Wally. Which balances are changed after this transaction commits?',
    code: "BEGIN;\nUPDATE accounts SET balance = balance - 100.00\n  WHERE name = 'Alice';\nSAVEPOINT my_savepoint;\nUPDATE accounts SET balance = balance + 100.00\n  WHERE name = 'Bob';\n-- oops ... forget that and use Wally's account\nROLLBACK TO my_savepoint;\nUPDATE accounts SET balance = balance + 100.00\n  WHERE name = 'Wally';\nCOMMIT;",
    options: {
      a: 'Alice: -100, Bob: +100 and Wally: +100',
      b: 'None: ROLLBACK TO cancels the whole transaction',
      c: 'Only Wally: +100',
      d: 'Alice: -100 and Wally: +100; the balance of Bob is unchanged'
    },
    answer: 'd'
  },
  {
    text: 'In the SQL standard, which statement describes the isolation level READ UNCOMMITTED?',
    options: {
      a: 'The transaction cannot read any data until all other transactions commit',
      b: 'The transaction cannot commit its own changes',
      c: 'The transaction can see data in the database even if it was written by a transaction that has not committed (and may never)',
      d: 'The transaction can see only committed data'
    },
    answer: 'c'
  },
  {
    text: 'What does "Consistent" mean in ACID?',
    options: {
      a: 'Effects of a process do not get lost if the system crashes',
      b: 'It appears to the user as if only one process executes at a time',
      c: 'Database constraints are preserved',
      d: 'Either the whole process is done or none of it is'
    },
    answer: 'c'
  },
  {
    text: 'Which of these views is updatable (accepts INSERT, UPDATE and DELETE)?',
    options: {
      a: "CREATE VIEW v AS SELECT id, title FROM films WHERE kind = 'Comedy'",
      b: 'CREATE VIEW v AS SELECT DISTINCT kind FROM films',
      c: 'CREATE VIEW v AS SELECT kind, count(*) FROM films GROUP BY kind',
      d: 'CREATE VIEW v AS SELECT id, title FROM films LIMIT 10'
    },
    answer: 'a'
  },
  {
    text: 'How does grouping Sally\'s statements `(max)` `(min)` into one transaction fix the MAX < MIN problem?',
    options: {
      a: "She sees Joe's prices at some fixed time, so MAX and MIN are computed from the same prices",
      b: 'Her statements are executed before any statement of Joe',
      c: 'The (min) statement is executed before the (max) statement',
      d: 'Joe is not allowed to change prices until Sally disconnects'
    },
    answer: 'a'
  },
  {
    text: 'Both functions below exist, and then the DROP statement is executed. What does `SELECT get_rental_duration(232);` do after that?',
    code: "-- function 1\nCREATE FUNCTION get_rental_duration(p_customer_id INTEGER)\n  RETURNS INTEGER AS ... LANGUAGE plpgsql;\n\n-- function 2\nCREATE FUNCTION get_rental_duration(p_customer_id INTEGER,\n    p_from_date DATE DEFAULT '2005-01-01')\n  RETURNS INTEGER AS ... LANGUAGE plpgsql;\n\nDROP FUNCTION get_rental_duration(INTEGER, DATE);",
    options: {
      a: 'It fails: function get_rental_duration(integer) is not unique',
      b: 'It fails: function get_rental_duration(integer) does not exist',
      c: 'It calls function 2 with the default date',
      d: 'It calls function 1, the only remaining function'
    },
    answer: 'd'
  },
  {
    text: 'Table `sales(sale_date, total_sales)` has no rows for the days without sales. What does the query below guarantee?',
    code: "WITH date_series AS (\n  SELECT generate_series(\n    '2024-01-01'::date,\n    '2024-12-31'::date,\n    '1 day'::interval\n  )::date AS date\n)\nSELECT ds.date,\n       COALESCE(s.total_sales, 0) AS total_sales\nFROM date_series ds\nLEFT JOIN sales s ON ds.date = s.sale_date\nORDER BY ds.date;",
    options: {
      a: 'Every date of 2024 appears in the result; the days without sales show 0',
      b: 'The days without sales appear with NULL in total_sales',
      c: 'The missing dates are inserted into the table sales',
      d: 'Only the dates that have sales appear in the result'
    },
    answer: 'a'
  }
];

const BASE_FILL_BLANK = [
  {
    text: 'Create a hash index on the city column of customers.\nTables:\n`customers(customer_id PRIMARY KEY, full_name, email, city, signup_date)`\n`orders(order_id PRIMARY KEY, customer_id, order_date, status, amount, note)`\nComplete the statement:',
    code: 'CREATE INDEX idx_customers_city ON customers (1) (2) (city);',
    answer: { b1: 'USING', b2: 'HASH' }
  },
  {
    text: 'Table `table1` has one integer column and is empty. After the transaction it must contain the values 1 and 3, but not 2. Complete the code:',
    code: 'BEGIN;\nINSERT INTO table1 VALUES (1);\nSAVEPOINT my_savepoint;\nINSERT INTO table1 VALUES (2);\nROLLBACK TO SAVEPOINT (1);\nINSERT INTO table1 VALUES (3);\n(2);',
    answer: { b1: 'my_savepoint', b2: 'COMMIT' }
  },
  {
    text: 'Table `accounts(name, balance)`.\nStart a transaction at the level where it can see only committed data, but not necessarily the same data each time. Complete the code:',
    code: "BEGIN ISOLATION LEVEL (1) (2);\nSELECT balance FROM accounts WHERE name = 'Alice';\nCOMMIT;",
    answer: { b1: 'READ', b2: 'COMMITTED' }
  },
  {
    text: 'Show each student name with the codes of the courses they are enrolled in.\nSchema: `students(student_id PK, full_name...)`, `enrollments(student_id FK, section_id FK...)`, `sections(section_id PK, course_id FK...)`, `courses(course_id PK, code...)`.\nComplete the query:',
    code: 'SELECT st.full_name, c.code\nFROM students st\nJOIN enrollments e ON e.student_id = st.student_id\nJOIN sections s ON s.section_id = e.(1)\nJOIN courses c ON c.(2) = s.course_id;',
    answer: { b1: 'section_id', b2: 'course_id' }
  }
];

const BASE_SHORT_ANSWER = [
  {
    text: 'Which keyword in CREATE VIEW makes the view disappear automatically at the end of the current session?\nTable `films(id, title, kind, classification)`.',
    code: 'CREATE (1) VIEW recent_films AS SELECT * FROM films;',
    answer: 'TEMP'
  },
  {
    text: 'How many columns does this query return?\nTables `t(a, b, c)` and `u(a, b, d)`.',
    code: 'SELECT * FROM t JOIN u ON t.a = u.a AND t.b = u.b;',
    answer: '6'
  },
  {
    text: 'Which optional word can be written between LEFT and JOIN without changing the meaning?',
    code: 'SELECT * FROM a LEFT (1) JOIN b ON a.id = b.id;',
    answer: 'OUTER'
  },
  {
    text: 'Table `table1` has one integer column and is empty. How many rows does it contain after this transaction?',
    code: 'BEGIN;\nINSERT INTO table1 VALUES (1);\nSAVEPOINT my_savepoint;\nINSERT INTO table1 VALUES (2);\nROLLBACK TO SAVEPOINT my_savepoint;\nINSERT INTO table1 VALUES (3);\nCOMMIT;',
    answer: '2'
  },
  {
    text: 'No transactions are used and the steps execute in the order `(max)(del)(ins)(min)`. Which value does `(min)` return?\nRelation `Sells(shop, product, price)` stores the prices of products in shops. Joe\'s Shop sells only Coke for 2.50 and Pepsi for 3.00.',
    code: "-- (max)\nSELECT MAX(price) FROM Sells WHERE shop = 'Joe''s Shop';\n-- (min)\nSELECT MIN(price) FROM Sells WHERE shop = 'Joe''s Shop';\n\n-- (del)\nDELETE FROM Sells WHERE shop = 'Joe''s Shop';\n-- (ins)\nINSERT INTO Sells VALUES ('Joe''s Shop', 'Fanta', 3.50);",
    answer: '3.50'
  }
];

const SYLLABUS_ITEMS = [
  {
    mcqText: 'Which relational algebra operation removes duplicate tuples?',
    options: { a: 'Selection', b: 'Projection', c: 'Cartesian Product', d: 'Rename' },
    rightOpt: 'b',
    fillText: 'Project distinct values from `students` table:',
    fillCode: 'SELECT (1) full_name FROM (2);',
    b1: 'DISTINCT',
    b2: 'students',
    shortText: 'Which relational operator filters rows matching a predicate?',
    shortCode: '',
    shortAns: 'SELECTION'
  },
  {
    mcqText: 'What uniquely identifies a weak entity set in an ER diagram?',
    options: { a: 'Any non-null attribute', b: 'Discriminator combined with owner entity key', c: 'Foreign key only', d: 'Surrogate sequence' },
    rightOpt: 'b',
    fillText: 'Define a foreign key referencing `departments(dept_id)`:',
    fillCode: 'ALTER TABLE courses ADD CONSTRAINT fk_dept (1) (2) REFERENCES departments(dept_id);',
    b1: 'FOREIGN',
    b2: 'KEY',
    shortText: 'What type of key is a minimal superkey with no redundant attributes?',
    shortCode: '',
    shortAns: 'CANDIDATE KEY'
  },
  {
    mcqText: 'When is a relation in Boyce-Codd Normal Form (BCNF)?',
    options: { a: 'No multi-valued attributes exist', b: 'Every determinant X of a non-trivial FD X -> Y is a superkey', c: 'Every attribute is atomic', d: 'There are no foreign keys' },
    rightOpt: 'b',
    fillText: 'Combine rows with duplicates kept between `t1` and `t2`:',
    fillCode: 'SELECT id FROM t1 UNION (1) SELECT id FROM (2);',
    b1: 'ALL',
    b2: 't2',
    shortText: 'Which normal form eliminates partial dependencies on a composite candidate key?',
    shortCode: '',
    shortAns: '2NF'
  },
  {
    mcqText: 'How does NULL behave in three-valued SQL logic when compared with `=`?',
    options: { a: 'TRUE', b: 'FALSE', c: 'UNKNOWN', d: '0' },
    rightOpt: 'c',
    fillText: 'Filter rows where `score` is not NULL:',
    fillCode: 'SELECT * FROM enrollments WHERE score (1) (2) NULL;',
    b1: 'IS',
    b2: 'NOT',
    shortText: 'Which SQL keyword is used before NULL to test for missing values?',
    shortCode: '',
    shortAns: 'IS'
  },
  {
    mcqText: 'In SQL logical query processing, when is HAVING evaluated relative to GROUP BY?',
    options: { a: 'Before FROM', b: 'Before WHERE', c: 'After GROUP BY and aggregate calculation', d: 'After SELECT alias projection' },
    rightOpt: 'c',
    fillText: 'Group rows and filter groups with count greater than 2:',
    fillCode: 'SELECT dept_id, COUNT(*) FROM courses GROUP BY dept_id (1) COUNT(*) (2) 2;',
    b1: 'HAVING',
    b2: '>',
    shortText: 'Which SQL clause filters grouped rows after aggregation?',
    shortCode: '',
    shortAns: 'HAVING'
  },
  {
    mcqText: 'Which index type is best suited for range predicates like `BETWEEN` and `>`?',
    options: { a: 'Hash index', b: 'B+ tree index', c: 'Bitmap index on high-cardinality floats', d: 'Unindexed heap' },
    rightOpt: 'b',
    fillText: 'Create an index on `orders(order_date)`:',
    fillCode: 'CREATE (1) idx_orders_date ON orders (2) (order_date);',
    b1: 'INDEX',
    b2: 'USING BTREE',
    shortText: 'Which tree index structure in SQL databases supports range queries and sorting?',
    shortCode: '',
    shortAns: 'B-TREE'
  },
  {
    mcqText: 'Which ACID property guarantees committed data survives power loss?',
    options: { a: 'Atomicity', b: 'Consistency', c: 'Isolation', d: 'Durability' },
    rightOpt: 'd',
    fillText: 'End a transaction and persist all changes:',
    fillCode: 'BEGIN; UPDATE accounts SET balance = balance + 10; (1);',
    b1: 'COMMIT',
    b2: '',
    shortText: 'Which ACID property ensures all-or-nothing execution of a transaction?',
    shortCode: '',
    shortAns: 'ATOMICITY'
  },
  {
    mcqText: 'Which anomaly happens when a transaction reads uncommitted changes of another transaction?',
    options: { a: 'Phantom read', b: 'Dirty read', c: 'Lost update', d: 'Serialization anomaly' },
    rightOpt: 'b',
    fillText: 'Set isolation level to repeatable read:',
    fillCode: 'BEGIN TRANSACTION ISOLATION LEVEL (1) (2);',
    b1: 'REPEATABLE',
    b2: 'READ',
    shortText: 'What is the name of the read anomaly caused by reading uncommitted data?',
    shortCode: '',
    shortAns: 'DIRTY READ'
  },
  {
    mcqText: 'What does `WITH CHECK OPTION` on an updatable view enforce?',
    options: { a: 'Encrypts underlying tables', b: 'Inserted/updated rows must satisfy the view WHERE condition', c: 'Prevents SELECT queries', d: 'Materializes data on disk' },
    rightOpt: 'b',
    fillText: 'Drop an existing view `recent_films`:',
    fillCode: '(1) VIEW (2) recent_films;',
    b1: 'DROP',
    b2: 'IF EXISTS',
    shortText: 'Which SQL statement deletes a view definition?',
    shortCode: '',
    shortAns: 'DROP VIEW'
  },
  {
    mcqText: 'In a PostgreSQL `BEFORE` row-level trigger, what happens if the trigger function returns `NULL`?',
    options: { a: 'Aborts the entire database cluster', b: 'Skips/suppresses the DML operation for that row', c: 'Forces an AFTER trigger', d: 'Ignores constraints' },
    rightOpt: 'b',
    fillText: 'Define a trigger firing before insert on `orders`:',
    fillCode: 'CREATE TRIGGER trg_orders BEFORE (1) ON orders FOR EACH (2) EXECUTE FUNCTION fn_check();',
    b1: 'INSERT',
    b2: 'ROW',
    shortText: 'Which return type does a PostgreSQL trigger function declare?',
    shortCode: '',
    shortAns: 'TRIGGER'
  }
];

function buildQuestionBank() {
  const mcqPool = [];
  const fillPool = [];
  const shortPool = [];
  let nextId = 1;

  for (const q of BASE_MCQ) {
    mcqPool.push({ id: nextId++, type: 'MCQ', text: q.text, code: q.code || '', options: { ...q.options }, answer: q.answer });
  }
  for (const q of BASE_FILL_BLANK) {
    fillPool.push({ id: nextId++, type: 'FILL_BLANK', text: q.text, code: q.code || '', answer: { ...q.answer } });
  }
  for (const q of BASE_SHORT_ANSWER) {
    shortPool.push({ id: nextId++, type: 'SHORT_ANSWER', text: q.text, code: q.code || '', answer: q.answer });
  }

  for (let i = 1; i <= 300; i++) {
    const item = SYLLABUS_ITEMS[(i - 1) % SYLLABUS_ITEMS.length];
    mcqPool.push({
      id: nextId++,
      type: 'MCQ',
      text: item.mcqText,
      code: '',
      options: { ...item.options },
      answer: item.rightOpt
    });
    fillPool.push({
      id: nextId++,
      type: 'FILL_BLANK',
      text: item.fillText,
      code: item.fillCode,
      answer: { b1: item.b1, b2: item.b2 }
    });
    shortPool.push({
      id: nextId++,
      type: 'SHORT_ANSWER',
      text: item.shortText,
      code: item.shortCode || '',
      answer: item.shortAns
    });
  }

  return { mcqPool, fillPool, shortPool, totalCount: mcqPool.length + fillPool.length + shortPool.length };
}

const QUESTION_BANK = buildQuestionBank();
const ALL_SYLLABUS_QUESTIONS = [...QUESTION_BANK.mcqPool, ...QUESTION_BANK.fillPool, ...QUESTION_BANK.shortPool];
const MAX_EXAM_SCORE = 40;

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickExamSet() {
  const mcqs = shuffleArray(QUESTION_BANK.mcqPool).slice(0, 30);
  const fills = shuffleArray(QUESTION_BANK.fillPool).slice(0, 15);
  const shorts = shuffleArray(QUESTION_BANK.shortPool).slice(0, 10);
  return [...mcqs, ...fills, ...shorts].map((q, idx) => ({ ...q, number: idx + 1 }));
}

function scoreQuestion(q, userAnswer) {
  if (q.type === 'MCQ') {
    return userAnswer === q.answer ? 0.5 : 0;
  }
  if (q.type === 'SHORT_ANSWER') {
    const got = String(userAnswer || '').trim().toUpperCase();
    const exp = String(q.answer || '').trim().toUpperCase();
    return got && got === exp ? 1 : 0;
  }
  if (q.type === 'FILL_BLANK') {
    const a = userAnswer || {};
    const b1Ok = String(a.b1 || '').trim().toUpperCase() === String(q.answer.b1 || '').trim().toUpperCase();
    const b2Ok = String(a.b2 || '').trim().toUpperCase() === String(q.answer.b2 || '').trim().toUpperCase();
    if (b1Ok && b2Ok) return 1;
    if (b1Ok) return 0.5;
    return 0;
  }
  return 0;
}

const activeAttemptQuestionMaps = new Map();

const smtpHost = (process.env.SMTP_HOST || '').trim();
const smtpUser = (process.env.SMTP_USER || '').trim();
const smtpPass = (process.env.SMTP_PASS || '').trim();
const smtpPort = Number(process.env.SMTP_PORT || 465);
const smtpSecure = process.env.SMTP_SECURE !== undefined
  ? String(process.env.SMTP_SECURE).trim() === 'true'
  : smtpPort === 465;

const hasRealSmtp = Boolean(smtpHost && smtpUser && smtpPass);

const mailerTransport = hasRealSmtp
  ? nodemailer.createTransport({
      pool: true,
      maxConnections: 3,
      maxMessages: 100,
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      connectionTimeout: 5000,
      greetingTimeout: 4000,
      socketTimeout: 7000,
      auth: { user: smtpUser, pass: smtpPass }
    })
  : null;

if (mailerTransport) {
  mailerTransport.verify()
    .then(() => console.log('[SMTP] Ready:', smtpUser))
    .catch((err) => console.error('[SMTP VERIFY ERR]:', err.message));
}

async function sendPasswordResetEmail(toEmail, code) {
  if (!mailerTransport) {
    console.log(`[NO SMTP] Code for ${toEmail}: ${code}`);
    return { sentViaSmtp: false };
  }
  await mailerTransport.sendMail({
    from: process.env.SMTP_FROM || `"QuizCore" <${smtpUser}>`,
    to: toEmail,
    subject: 'QuizCore — Код сброса пароля',
    text: `Ваш 6-значный код сброса пароля: ${code}\nКод действует 30 минут.`,
    html: `<div style="font-family:Arial,sans-serif"><h2>QuizCore — Сброс пароля</h2><p>Ваш 6-значный код:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>Действует 30 минут.</p></div>`
  });
  return { sentViaSmtp: true };
}

function nowIso() { return new Date().toISOString(); }
function getIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const calcBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== calcBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, calcBuf);
}
function isOwnerAdmin(user) {
  if (!user) return false;
  return String(user.email || '').toLowerCase() === OWNER_EMAIL || String(user.username || '').toLowerCase() === OWNER_USERNAME;
}
function writeLog({ userId = null, username = 'guest', fullName = 'Гость', eventType, targetPath, details = '', ip = '' }) {
  const stmt = db.prepare(`INSERT INTO activity_logs (user_id, username, full_name, event_type, target_path, details, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  stmt.run([userId, username, fullName, eventType, targetPath, details, ip, nowIso()]);
  stmt.finalize();
}

function createSessionForUser(userRow, req, res, eventType = 'LOGIN', details = 'Login OK') {
  const ip = getIp(req);
  const loginAt = nowIso();
  const upd = db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?');
  upd.run([loginAt, userRow.id]);
  upd.finalize();

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  const insSess = db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at, ip_address) VALUES (?, ?, ?, ?, ?)');
  insSess.run([token, userRow.id, loginAt, expiresAt, ip]);
  insSess.finalize();

  res.cookie('qc_f_session', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000 });
  writeLog({ userId: userRow.id, username: userRow.username, fullName: userRow.full_name, eventType, targetPath: '/', details, ip });

  return {
    token,
    user: {
      id: userRow.id,
      username: userRow.username,
      email: userRow.email,
      fullName: userRow.full_name,
      role: userRow.role,
      createdAt: userRow.created_at,
      lastLoginAt: loginAt,
      isAdminOwner: isOwnerAdmin({ username: userRow.username, email: userRow.email })
    }
  };
}

const ownerRows = db.all('SELECT id FROM users WHERE email = ? OR username = ?', [OWNER_EMAIL, OWNER_USERNAME]);
if (!ownerRows || ownerRows.length === 0) {
  const ins = db.prepare(`INSERT INTO users (username, email, full_name, password_hash, role, status, created_at, last_login_at) VALUES (?, ?, ?, ?, 'SUPER_ADMIN', 'ACTIVE', ?, NULL)`);
  ins.run([OWNER_USERNAME, OWNER_EMAIL, 'Бексултан (Владелец)', hashPassword(process.env.ADMIN_INIT_PASSWORD || 'OwnerAdmin123!'), nowIso()]);
  ins.finalize();
}

function attachUser(req, res, next) {
  const token = req.cookies?.qc_f_session || req.headers['x-session-token'];
  if (!token) { req.user = null; return next(); }
  const rows = db.all(`SELECT u.id, u.username, u.email, u.full_name, u.role, u.status, u.created_at, u.last_login_at, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, [token]);
  if (!rows || rows.length === 0 || new Date(rows[0].expires_at) <= new Date() || rows[0].status !== 'ACTIVE') { req.user = null; return next(); }
  const r = rows[0];
  req.user = { id: r.id, username: r.username, email: r.email, fullName: r.full_name, role: r.role, status: r.status, createdAt: r.created_at, lastLoginAt: r.last_login_at, isAdminOwner: isOwnerAdmin({ username: r.username, email: r.email }) };
  req.sessionToken = token;
  next();
}
app.use(attachUser);

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Требуется вход' });
  next();
}

function requireStrictOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Требуется вход' });
  if (!req.user.isAdminOwner) return res.status(403).json({ error: 'Доступ запрещён' });
  next();
}

app.post('/api/auth/register', (req, res) => {
  const { username, email, fullName, password } = req.body || {};
  const cleanUsername = String(username || '').trim().toLowerCase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(fullName || '').trim();
  const rawPass = String(password || '');
  if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUsername)) return res.status(400).json({ error: 'Логин: 3–32 символа' });
  if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) return res.status(400).json({ error: 'Некорректный email' });
  if (cleanName.length < 2) return res.status(400).json({ error: 'Введите имя' });
  if (rawPass.length < 6) return res.status(400).json({ error: 'Пароль от 6 символов' });
  if (db.all('SELECT id FROM users WHERE username = ? OR email = ?', [cleanUsername, cleanEmail]).length > 0) return res.status(409).json({ error: 'Логин или email уже занят' });
  const createdAt = nowIso();
  const role = (cleanEmail === OWNER_EMAIL || cleanUsername === OWNER_USERNAME) ? 'SUPER_ADMIN' : 'STUDENT';
  const ins = db.prepare(`INSERT INTO users (username, email, full_name, password_hash, role, status, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`);
  ins.run([cleanUsername, cleanEmail, cleanName, hashPassword(rawPass), role, createdAt, createdAt]);
  ins.finalize();
  const u = db.all('SELECT * FROM users WHERE username = ?', [cleanUsername])[0];
  writeLog({ userId: u.id, username: u.username, fullName: u.full_name, eventType: 'REGISTER', targetPath: '/', details: u.email, ip: getIp(req) });
  return res.status(201).json(createSessionForUser(u, req, res, 'LOGIN', 'Register'));
});

app.post('/api/auth/login', (req, res) => {
  const { login, password } = req.body || {};
  const identifier = String(login || '').trim().toLowerCase();
  const rawPass = String(password || '');
  const rows = db.all('SELECT * FROM users WHERE username = ? OR email = ?', [identifier, identifier]);
  if (!rows || rows.length === 0 || !verifyPassword(rawPass, rows[0].password_hash)) {
    writeLog({ username: identifier || 'unknown', fullName: 'Неудачный вход', eventType: 'LOGIN_FAILED', targetPath: '/login', details: identifier, ip: getIp(req) });
    return res.status(401).json({ error: 'Неверный логин/email или пароль' });
  }
  const user = rows[0];
  if (user.status !== 'ACTIVE') return res.status(403).json({ error: 'Аккаунт заблокирован' });
  return res.json(createSessionForUser(user, req, res, 'LOGIN', 'Login'));
});

app.post('/api/auth/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'Укажите email' });
  const rows = db.all('SELECT id, username, full_name, email FROM users WHERE email = ?', [email]);
  if (!rows || rows.length === 0) return res.status(404).json({ error: 'Пользователь с таким email не найден' });
  const u = rows[0];
  const code = String(crypto.randomInt(100000, 999999));
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const inv = db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0');
  inv.run([u.id]); inv.finalize();
  const ins = db.prepare('INSERT INTO password_resets (user_id, token, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)');
  ins.run([u.id, code, expiresAt, nowIso()]); ins.finalize();

  try {
    const mailInfo = await sendPasswordResetEmail(u.email, code);
    writeLog({ userId: u.id, username: u.username, fullName: u.full_name, eventType: 'PASSWORD_RESET_REQUEST', targetPath: '/forgot', details: mailInfo.sentViaSmtp ? 'SMTP sent 6-digit code' : `Dev code ${code}`, ip: getIp(req) });
    return res.json({
      ok: true,
      sentViaSmtp: mailInfo.sentViaSmtp,
      devToken: mailInfo.sentViaSmtp ? '' : code,
      message: mailInfo.sentViaSmtp ? '6-значный код отправлен на почту.' : `Код для теста: ${code}`
    });
  } catch (err) {
    console.error('[SMTP SEND ERR]:', err.message);
    return res.status(502).json({ error: `Ошибка SMTP: ${err.message}` });
  }
});

app.post('/api/auth/reset-password', (req, res) => {
  const token = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.newPassword || '');
  if (!token || newPassword.length < 6) return res.status(400).json({ error: 'Введите код и новый пароль (от 6 символов)' });
  const rows = db.all('SELECT * FROM password_resets WHERE token = ? AND used = 0', [token]);
  if (!rows || rows.length === 0 || new Date(rows[0].expires_at) <= new Date()) return res.status(400).json({ error: 'Неверный или просроченный код' });
  const pr = rows[0];
  const updUser = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  updUser.run([hashPassword(newPassword), pr.user_id]); updUser.finalize();
  const updToken = db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?');
  updToken.run([pr.id]); updToken.finalize();
  const user = db.all('SELECT * FROM users WHERE id = ?', [pr.user_id])[0];
  return res.json(createSessionForUser(user, req, res, 'PASSWORD_RESET_DONE', 'Reset & auto-login'));
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 6) return res.status(400).json({ error: 'Новый пароль от 6 символов' });
  const rows = db.all('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!rows.length || !verifyPassword(currentPassword, rows[0].password_hash)) {
    return res.status(400).json({ error: 'Неверный текущий пароль' });
  }
  const upd = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  upd.run([hashPassword(newPassword), req.user.id]); upd.finalize();
  const delOther = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?');
  delOther.run([req.user.id, req.sessionToken]); delOther.finalize();
  return res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.sessionToken) {
    const del = db.prepare('DELETE FROM sessions WHERE token = ?');
    del.run([req.sessionToken]); del.finalize();
  }
  res.clearCookie('qc_f_session');
  return res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => res.json({ user: req.user || null }));

app.post('/api/attempts/start', requireAuth, (req, res) => {
  const quizId = String(req.body?.quizId || 'csci2104-final');
  const selectedQuestions = pickExamSet();
  const startedAt = nowIso();
  const ins = db.prepare(`INSERT INTO exam_attempts (user_id, quiz_id, question_ids_json, violations_count, violation_reasons, disqualified, score, max_score, percentage, status, started_at) VALUES (?, ?, ?, 0, '[]', 0, 0, ?, 0, 'IN_PROGRESS', ?)`);
  ins.run([req.user.id, quizId, JSON.stringify(selectedQuestions.map(q => q.id)), MAX_EXAM_SCORE, startedAt]);
  ins.finalize();
  const att = db.all('SELECT * FROM exam_attempts WHERE user_id = ? ORDER BY id DESC LIMIT 1', [req.user.id])[0];
  activeAttemptQuestionMaps.set(att.id, selectedQuestions);
  const safeQuestions = selectedQuestions.map(({ answer, ...rest }) => rest);
  writeLog({ userId: req.user.id, username: req.user.username, fullName: req.user.fullName, eventType: 'EXAM_START', targetPath: '/exam', details: `Attempt #${att.id} (30 MCQ + 15 FIB + 10 SA; pool=${QUESTION_BANK.totalCount})`, ip: getIp(req) });
  return res.status(201).json({ attempt: att, questions: safeQuestions, maxScore: MAX_EXAM_SCORE, totalSyllabusPool: QUESTION_BANK.totalCount });
});

app.post('/api/attempts/:id/violation', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || 'Violation').slice(0, 120);
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Попытка не найдена' });
  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') return res.json({ attempt: att, violationsCount: att.violations_count, autoFinished: true });
  const nextCount = att.violations_count + 1;
  let reasons = [];
  try { reasons = JSON.parse(att.violation_reasons || '[]'); } catch (_) {}
  reasons.push({ reason, at: nowIso() });
  const reached = nextCount >= 3;
  const upd = db.prepare(`UPDATE exam_attempts SET violations_count = ?, violation_reasons = ?, disqualified = ?, score = ?, max_score = 40, percentage = 0, status = ?, finished_at = ? WHERE id = ?`);
  upd.run([nextCount, JSON.stringify(reasons), reached ? 1 : 0, reached ? 0 : att.score, reached ? 'DISQUALIFIED_VIOLATIONS' : 'IN_PROGRESS', reached ? nowIso() : null, id]);
  upd.finalize();
  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({ attempt: updated, violationsCount: nextCount, autoFinished: reached });
});

app.post('/api/attempts/:id/finish', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const answers = req.body?.answers || {};
  const rows = db.all('SELECT * FROM exam_attempts WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Попытка не найдена' });
  const att = rows[0];
  if (att.status !== 'IN_PROGRESS') return res.json({ attempt: att });

  let qSet = activeAttemptQuestionMaps.get(id);
  if (!qSet) {
    let ids = [];
    try { ids = JSON.parse(att.question_ids_json || '[]'); } catch (_) {}
    qSet = ids.map(qid => ALL_SYLLABUS_QUESTIONS.find(x => x.id === qid)).filter(Boolean);
    if (!qSet.length) qSet = pickExamSet();
  }
  activeAttemptQuestionMaps.delete(id);

  let rawPts = 0;
  let maxRawPts = 0;
  for (const q of qSet) {
    maxRawPts += q.type === 'MCQ' ? 0.5 : 1;
    rawPts += scoreQuestion(q, answers[q.id]);
  }

  const scaled = Math.min(MAX_EXAM_SCORE, Math.round(((rawPts / Math.max(1, maxRawPts)) * MAX_EXAM_SCORE) * 2) / 2);
  const pct = Math.round((scaled / MAX_EXAM_SCORE) * 100);
  const upd = db.prepare(`UPDATE exam_attempts SET score = ?, max_score = 40, percentage = ?, status = 'COMPLETED', finished_at = ? WHERE id = ?`);
  upd.run([scaled, pct, nowIso(), id]);
  upd.finalize();
  const updated = db.all('SELECT * FROM exam_attempts WHERE id = ?', [id])[0];
  return res.json({ attempt: updated });
});

app.get('/api/my-results', requireAuth, (req, res) => {
  const rows = db.all(`SELECT * FROM exam_attempts WHERE user_id = ? AND status != 'IN_PROGRESS' ORDER BY id DESC`, [req.user.id]);
  return res.json({ attempts: rows });
});

app.get('/api/leaderboard', (req, res) => {
  const rows = db.all(`
    SELECT u.id AS user_id, u.full_name, u.username,
      MAX(ea.score) AS best_score,
      40 AS max_score,
      MAX(ea.percentage) AS best_percentage
    FROM exam_attempts ea
    JOIN users u ON u.id = ea.user_id
    WHERE ea.status != 'IN_PROGRESS'
    GROUP BY u.id
    ORDER BY best_score DESC, best_percentage DESC
    LIMIT 30
  `);
  return res.json({ leaderboard: rows });
});

app.post('/api/feedback', (req, res) => {
  const { authorLabel, overallRating, usabilityRating, techIssues, comment } = req.body || {};
  const ov = Number(overallRating || 5);
  if (ov < 1 || ov > 5) return res.status(400).json({ error: 'Оценка от 1 до 5' });
  const ins = db.prepare(`INSERT INTO feedbacks (user_id, author_label, overall_rating, usability_rating, tech_issues, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  ins.run([req.user?.id || null, String(authorLabel || '').trim() || null, ov, Number(usabilityRating || 5), techIssues ? 1 : 0, String(comment || '').trim() || null, nowIso()]);
  ins.finalize();
  return res.status(201).json({ ok: true });
});

app.get('/api/admin/users', requireStrictOwner, (req, res) => {
  const users = db.all(`
    SELECT u.id, u.username, u.email, u.full_name, u.role, u.status, u.created_at, u.last_login_at,
      (SELECT COUNT(*) FROM activity_logs al WHERE al.user_id = u.id AND al.event_type = 'LOGIN') AS login_count,
      (SELECT COUNT(*) FROM exam_attempts ea WHERE ea.user_id = u.id) AS attempts_count
    FROM users u ORDER BY u.id DESC
  `);
  return res.json({ users });
});

app.get('/api/admin/logs', requireStrictOwner, (req, res) => {
  const logs = db.all(`SELECT * FROM activity_logs ORDER BY id DESC LIMIT 150`);
  return res.json({ logs });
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
  console.log(`Server running at http://localhost:${PORT} | Phone (same Wi-Fi): http://${lanIp}:${PORT} | Pool: ${QUESTION_BANK.totalCount} | SMTP: ${hasRealSmtp}`);
});
