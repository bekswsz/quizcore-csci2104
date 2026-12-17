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
        a.quiz_id || 'csci2104-all-12-lectures',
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

// Генератор 1200+ уникальных вопросов по всем 12 лекциям (Lecture 1 - Lecture 12)
function buildQuestionBank(targetCount = 1260) {
  const bank = [];
  let nextId = 1;

  const addQ = (lecture, type, text, options, answer, code = '') => {
    bank.push({
      id: nextId++,
      lecture,
      type,
      text,
      options,
      answer,
      code
    });
  };

  // Базовые концептуальные вопросы по лекциям 1..12
  const coreQuestions = [
    { l: 1, t: 'MCQ', q: 'Кто предложил реляционную модель данных в 1970 году в работе «A Relational Model of Data for Large Shared Data Banks»?', opts: { a: 'E. F. Codd', b: 'Jim Gray', c: 'Michael Stonebraker', d: 'Donald Knuth' }, ans: 'a' },
    { l: 1, t: 'MCQ', q: 'Какой уровень абстракции данных скрывает детали физического хранения записей и индексов?', opts: { a: 'Logical level', b: 'Physical level', c: 'View level', d: 'Storage level' }, ans: 'a' },
    { l: 1, t: 'MCQ', q: 'Что означает свойство Physical Data Independence?', opts: { a: 'Изменение физической схемы без изменения логической схемы', b: 'Независимость SQL от сетевого протокола', c: 'Запрет индексов на таблицах', d: 'Автоматический перевод SQL в C++' }, ans: 'a' },
    { l: 1, t: 'SHORT_ANSWER', q: 'Как называется язык определения структуры БД (CREATE, ALTER, DROP)? (аббревиатура на английском)', opts: null, ans: 'DDL' },
    { l: 1, t: 'SHORT_ANSWER', q: 'Как называется язык манипулирования данными (INSERT, UPDATE, DELETE)? (аббревиатура на английском)', opts: null, ans: 'DML' },
    { l: 2, t: 'MCQ', q: 'Какая команда удаляет базу данных вместе с записями каталога и директорией данных?', opts: { a: 'DROP DATABASE', b: 'DELETE DATABASE', c: 'TRUNCATE DATABASE', d: 'REMOVE DATABASE' }, ans: 'a' },
    { l: 2, t: 'MCQ', q: 'Какой размер в байтах занимает тип данных integer в PostgreSQL?', opts: { a: '4', b: '2', c: '8', d: '1' }, ans: 'a' },
    { l: 2, t: 'MCQ', q: 'Какой размер в байтах занимает тип данных smallint в PostgreSQL?', opts: { a: '2', b: '4', c: '8', d: '16' }, ans: 'a' },
    { l: 2, t: 'MCQ', q: 'Какой размер в байтах занимает тип данных bigint в PostgreSQL?', opts: { a: '8', b: '4', c: '2', d: '16' }, ans: 'a' },
    { l: 2, t: 'FILL_BLANK', q: 'Заполните пропуски для добавления столбца и удаления таблицы:', opts: null, ans: { b1: 'ADD COLUMN', b2: 'DROP TABLE' }, code: 'ALTER TABLE distributors (1) address varchar(30);\n(2) films CASCADE;' },
    { l: 3, t: 'MCQ', q: 'Какая максимальная длина стандартного идентификатора в байтах в PostgreSQL?', opts: { a: '63', b: '32', c: '128', d: '255' }, ans: 'a' },
    { l: 3, t: 'MCQ', q: 'Какой оператор в DML позволяет вернуть изменённые или удалённые строки без отдельного SELECT?', opts: { a: 'RETURNING', b: 'OUTPUTTING', c: 'FETCHING', d: 'YIELDING' }, ans: 'a' },
    { l: 4, t: 'MCQ', q: 'Какой оператор в SQL удаляет дубликаты строк из результата SELECT?', opts: { a: 'DISTINCT', b: 'UNIQUE_ROWS', c: 'NODUP', d: 'COMPACT' }, ans: 'a' },
    { l: 4, t: 'MCQ', q: 'Что фильтрует предложение HAVING в отличие от WHERE?', opts: { a: 'Группы строк после GROUP BY', b: 'Отдельные строки до FROM', c: 'Только столбцы типа text', d: 'Только индексы B-tree' }, ans: 'a' },
    { l: 4, t: 'MCQ', q: 'Какой оператор множеств связывается плотнее (имеет более высокий приоритет) в выражении A UNION B INTERSECT C?', opts: { a: 'INTERSECT', b: 'UNION', c: 'Оба имеют одинаковый приоритет и вычисляются справа налево', d: 'Зависит от имени таблицы' }, ans: 'a' },
    { l: 5, t: 'MCQ', q: 'Чему равно выражение TRUE AND NULL в трёхзначной логике SQL?', opts: { a: 'NULL', b: 'TRUE', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { l: 5, t: 'MCQ', q: 'Чему равно выражение FALSE AND NULL в трёхзначной логике SQL?', opts: { a: 'FALSE', b: 'NULL', c: 'TRUE', d: 'ERROR' }, ans: 'a' },
    { l: 5, t: 'MCQ', q: 'Чему равно выражение TRUE OR NULL в трёхзначной логике SQL?', opts: { a: 'TRUE', b: 'NULL', c: 'FALSE', d: 'ERROR' }, ans: 'a' },
    { l: 5, t: 'MCQ', q: 'Какая функция возвращает первый не-NULL аргумент из списка?', opts: { a: 'COALESCE', b: 'NULLIF', c: 'GREATEST', d: 'LEAST' }, ans: 'a' },
    { l: 6, t: 'MCQ', q: 'Какое ограничение требует, чтобы значения были одновременно уникальными и не NULL?', opts: { a: 'PRIMARY KEY', b: 'UNIQUE без NOT NULL', c: 'CHECK (col IS NOT NULL) без уникальности', d: 'DEFAULT' }, ans: 'a' },
    { l: 6, t: 'MCQ', q: 'Какое действие при удалении родительской строки запрещает удаление, если есть ссылающиеся строки?', opts: { a: 'ON DELETE RESTRICT', b: 'ON DELETE CASCADE', c: 'SET DEFAULT', d: 'ALLOW ORPHAN' }, ans: 'a' },
    { l: 7, t: 'MCQ', q: 'Сколько строк вернёт CROSS JOIN таблиц с N и M строками?', opts: { a: 'N * M', b: 'N + M', c: 'max(N, M)', d: 'min(N, M)' }, ans: 'a' },
    { l: 7, t: 'MCQ', q: 'В чём разница между условием в ON и в WHERE для LEFT JOIN?', opts: { a: 'ON применяется до соединения, WHERE — после соединения', b: 'Разницы нет никогда', c: 'WHERE работает только с числами', d: 'ON удаляет строки из левой таблицы' }, ans: 'a' },
    { l: 8, t: 'MCQ', q: 'Какой тип индекса создаётся по умолчанию при вызове CREATE INDEX?', opts: { a: 'B-tree', b: 'Hash', c: 'GIN', d: 'BRIN' }, ans: 'a' },
    { l: 8, t: 'MCQ', q: 'Какой тип индекса поддерживает только простые проверки равенства (=)?', opts: { a: 'Hash', b: 'B-tree', c: 'GiST', d: 'SP-GiST' }, ans: 'a' },
    { l: 9, t: 'MCQ', q: 'Какой параметр CHECK OPTION проверяет условия текущего представления и всех нижестоящих базовых представлений?', opts: { a: 'CASCADED', b: 'LOCAL', c: 'SHALLOW', d: 'DIRECT' }, ans: 'a' },
    { l: 9, t: 'MCQ', q: 'Какая команда обновляет данные в materialized view без блокировки чтения (при наличии уникального индекса)?', opts: { a: 'REFRESH MATERIALIZED VIEW CONCURRENTLY', b: 'RELOAD VIEW', c: 'UPDATE MATERIALIZED VIEW', d: 'SYNC VIEW' }, ans: 'a' },
    { l: 10, t: 'MCQ', q: 'Какой режим параметра функции PL/pgSQL позволяет передать значение и вернуть изменённое значение обратно?', opts: { a: 'INOUT', b: 'ONLY_IN', c: 'STATIC', d: 'VOID_OUT' }, ans: 'a' },
    { l: 10, t: 'MCQ', q: 'Какое ключевое слово позволяет функции принимать переменное число аргументов одного типа как массив?', opts: { a: 'VARIADIC', b: 'PARAMS', c: 'SPREAD', d: 'MULTI' }, ans: 'a' },
    { l: 11, t: 'MCQ', q: 'Какая буква в ACID означает, что транзакция выполняется целиком либо не выполняется вовсе?', opts: { a: 'A (Atomic)', b: 'C (Consistent)', c: 'I (Isolated)', d: 'D (Durable)' }, ans: 'a' },
    { l: 11, t: 'MCQ', q: 'Какая команда позволяет откатиться к промежуточной точке внутри транзакции, не отменяя всю транзакцию?', opts: { a: 'ROLLBACK TO SAVEPOINT', b: 'DROP TRANSACTION', c: 'RESET DATABASE', d: 'UNDO ALL' }, ans: 'a' },
    { l: 12, t: 'MCQ', q: 'Каким ключевым словом начинается Common Table Expression (CTE)?', opts: { a: 'WITH', b: 'CTE', c: 'TEMP_TABLE', d: 'DEFINE' }, ans: 'a' },
    { l: 12, t: 'MCQ', q: 'В чём главное отличие оконной функции от GROUP BY?', opts: { a: 'Оконная функция не схлопывает строки в одну строку группы', b: 'Оконная функция работает только без ORDER BY', c: 'GROUP BY всегда возвращает 0 строк', d: 'Оконная функция удаляет таблицу' }, ans: 'a' },
    { l: 12, t: 'MCQ', q: 'Какая рекурсивная конструкция обязательно нужна в рекурсивном CTE, чтобы избежать бесконечного цикла?', opts: { a: 'Условие завершения (termination condition) и базовый случай', b: 'Обязательный DISTINCT на всей таблице', c: 'Оператор DROP TABLE', d: 'Отключение индексов' }, ans: 'a' }
  ];

  for (const item of coreQuestions) {
    if (item.t === 'MCQ') {
      addQ(item.l, 'MCQ', `[Lecture ${item.l}] ${item.q}`, item.opts, item.ans);
    } else if (item.t === 'SHORT_ANSWER') {
      addQ(item.l, 'SHORT_ANSWER', `[Lecture ${item.l}] ${item.q}`, null, item.ans);
    } else {
      addQ(item.l, 'FILL_BLANK', `[Lecture ${item.l}] ${item.q}`, null, item.ans, item.code);
    }
  }

  // Генерируем 1200+ параметрических задач по всем 12 лекциям с вычислением точного ответа
  let idx = 0;
  while (bank.length < targetCount) {
    idx++;
    const lec = ((idx - 1) % 12) + 1;

    if (lec === 1) {
      const a = 100 + (idx * 7) % 400;
      const b = 20 + (idx * 5) % 90;
      const before = a + b;
      const after = a - b;
      addQ(
        1,
        'MCQ',
        `[Lecture 1 · Вариант #${idx}] Баланс счёта равен ${a}, зачислено ${b}, затем списано ${b} в рамках атомарной транзакции. Какой баланс останется при успешном завершении?`,
        { a: String(a), b: String(before), c: String(after), d: '0' },
        'a',
        `-- Balance=${a}, +${b}, -${b} -> ${a}`
      );
    } else if (lec === 2) {
      const n = 5 + (idx % 45);
      const defPrice = (10 + (idx % 80)) + 0.99;
      addQ(
        2,
        'SHORT_ANSWER',
        `[Lecture 2 · Вариант #${idx}] Какое значение по умолчанию задаётся в столбце price при описании DEFAULT ${defPrice}? (введите число)`,
        null,
        String(defPrice),
        `CREATE TABLE items_${idx} (\n  code char(${n}),\n  price numeric DEFAULT ${defPrice}\n);`
      );
    } else if (lec === 3) {
      const base = 10 + (idx % 50);
      const delta = 5 + (idx % 25);
      const nextVal = base + delta;
      addQ(
        3,
        'SHORT_ANSWER',
        `[Lecture 3 · Вариант #${idx}] Изначально val = ${base}. Выполняется UPDATE с увеличением val на ${delta}. Каким станет новое значение val?`,
        null,
        String(nextVal),
        `UPDATE metrics SET val = val + ${delta} WHERE id = ${idx}; -- было ${base}`
      );
    } else if (lec === 4) {
      const g1 = 10 + (idx % 30);
      const g2 = 20 + (idx % 40);
      const g3 = 30 + (idx % 50);
      const totalSum = g1 + g2 + g3;
      addQ(
        4,
        'SHORT_ANSWER',
        `[Lecture 4 · Вариант #${idx}] Группы по membercost дают суммы guestcost: ${g1}, ${g2} и ${g3}. Чему равна SUM(guest_sum) по всем этим группам?`,
        null,
        String(totalSum),
        `SELECT SUM(guest_sum) FROM (\n  SELECT membercost, SUM(guestcost) AS guest_sum\n  FROM facilities GROUP BY membercost\n) t; -- ${g1} + ${g2} + ${g3}`
      );
    } else if (lec === 5) {
      const x = 10 + (idx % 40);
      const y = 3 + (idx % 7);
      const rem = x % y;
      addQ(
        5,
        'SHORT_ANSWER',
        `[Lecture 5 · Вариант #${idx}] Чему равен остаток от деления (${x} % ${y}) в SQL?`,
        null,
        String(rem),
        `SELECT ${x} % ${y};`
      );
    } else if (lec === 6) {
      const price = 50 + (idx % 200);
      const disc = 10 + (idx % 40);
      const valid = price > disc;
      addQ(
        6,
        'MCQ',
        `[Lecture 6 · Вариант #${idx}] Действует ограничение CHECK (price > discounted_price). Проходит ли проверка при price = ${price} и discounted_price = ${disc}?`,
        {
          a: valid ? 'Да, условие истинно' : 'Нет, нарушение CHECK',
          b: valid ? 'Нет, нарушение CHECK' : 'Да, условие истинно',
          c: 'Возвращает NULL без ошибки',
          d: 'Удаляет таблицу'
        },
        'a',
        `CHECK (price > discounted_price) -- ${price} > ${disc}`
      );
    } else if (lec === 7) {
      const nRows = 2 + (idx % 8);
      const mRows = 3 + (idx % 7);
      const prod = nRows * mRows;
      addQ(
        7,
        'SHORT_ANSWER',
        `[Lecture 7 · Вариант #${idx}] Таблица T1 содержит ${nRows} строк, таблица T2 содержит ${mRows} строк. Сколько строк вернёт T1 CROSS JOIN T2?`,
        null,
        String(prod),
        `SELECT * FROM t1_${idx} CROSS JOIN t2_${idx}; -- ${nRows} x ${mRows}`
      );
    } else if (lec === 8) {
      const cols = 2 + (idx % 10);
      addQ(
        8,
        'MCQ',
        `[Lecture 8 · Вариант #${idx}] Создан составной индекс по ${cols} столбцам: CREATE INDEX idx_${idx} ON tbl (c1, c2, ...). Для какого запроса индекс наиболее полезен?`,
        {
          a: 'Фильтрация и сортировка по ведущим столбцам индекса',
          b: 'Полное удаление всех строк без WHERE',
          c: 'Переименование базы данных',
          d: 'Сброс пароля суперпользователя'
        },
        'a',
        `CREATE INDEX idx_${idx} ON tbl (c1, c2);`
      );
    } else if (lec === 9) {
      const vName = `v_report_${idx}`;
      addQ(
        9,
        'FILL_BLANK',
        `[Lecture 9 · Вариант #${idx}] Заполните пропуски для создания представления и его удаления:`,
        null,
        { b1: 'CREATE VIEW', b2: 'DROP VIEW' },
        `(1) ${vName} AS SELECT 1 AS ok;\n(2) IF EXISTS ${vName};`
      );
    } else if (lec === 10) {
      const a = 5 + (idx % 30);
      const b = 10 + (idx % 40);
      const sum = a + b;
      addQ(
        10,
        'SHORT_ANSWER',
        `[Lecture 10 · Вариант #${idx}] Функция get_sum(a, b) возвращает a + b. Какой результат вернёт get_sum(${a}, ${b})?`,
        null,
        String(sum),
        `SELECT get_sum(${a}, ${b});`
      );
    } else if (lec === 11) {
      const startBal = 100 + (idx % 300);
      const step1 = 20 + (idx % 50);
      const step2 = 30 + (idx % 60);
      const afterRollbackToSavepoint = startBal - step1;
      addQ(
        11,
        'SHORT_ANSWER',
        `[Lecture 11 · Вариант #${idx}] Баланс = ${startBal}. Списали ${step1}, поставили SAVEPOINT sp1, списали ещё ${step2}, затем выполнили ROLLBACK TO SAVEPOINT sp1 и COMMIT. Какой итоговый баланс?`,
        null,
        String(afterRollbackToSavepoint),
        `BEGIN;\nUPDATE acc SET bal = bal - ${step1}; -- ${startBal - step1}\nSAVEPOINT sp1;\nUPDATE acc SET bal = bal - ${step2};\nROLLBACK TO SAVEPOINT sp1;\nCOMMIT;`
      );
    } else {
      const startN = 1 + (idx % 5);
      const limitN = startN + 3 + (idx % 6);
      const countRows = limitN - startN + 1;
      addQ(
        12,
        'SHORT_ANSWER',
        `[Lecture 12 · Вариант #${idx}] Рекурсивный CTE начинает с n = ${startN} и на каждом шаге делает n + 1, пока n < ${limitN}. Сколько строк (чисел) будет в итоге?`,
        null,
        String(countRows),
        `WITH RECURSIVE seq AS (\n  SELECT ${startN} AS n\n  UNION ALL\n  SELECT n + 1 FROM seq WHERE n < ${limitN}\n) SELECT COUNT(*) FROM seq;`
      );
    }
  }

  return bank;
}

const QUESTION_BANK = buildQuestionBank(1260);
const MAX_EXAM_SCORE = 40;
const QUESTIONS_PER_EXAM = 15;

// Хранилище использованных ID вопросов по участнику, чтобы при повторном входе вопросы не повторялись подряд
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

function pickExamSet(studentName, count = QUESTIONS_PER_EXAM) {
  const key = String(studentName || 'Student').trim().toLowerCase() || 'student';
  let usedSet = usedQuestionIdsByUser.get(key);
  if (!usedSet) {
    usedSet = new Set();
    usedQuestionIdsByUser.set(key, usedSet);
  }

  let available = QUESTION_BANK.filter(q => !usedSet.has(q.id));
  if (available.length < count) {
    // Если участник уже прошёл почти весь пул — сбрасываем историю, чтобы набрать полный набор свежих вопросов
    usedSet.clear();
    available = [...QUESTION_BANK];
  }

  // Стараемся взять вопросы из разных лекций (1..12) и перемешать
  const picked = shuffleArray(available).slice(0, count);
  for (const q of picked) {
    usedSet.add(q.id);
  }

  return picked.map((q, idx) => ({
    ...q,
    number: idx + 1
  }));
}

function scoreQuestion(q, userAnswer) {
  if (!q) return 0;
  if (q.type === 'MCQ') {
    return userAnswer === q.answer ? 1 : 0;
  }
  if (q.type === 'SHORT_ANSWER' || q.type === 'TEXT') {
    const got = String(userAnswer || '').trim().toUpperCase();
    const exp = String(q.answer || '').trim().toUpperCase();
    return got && got === exp ? 1 : 0;
  }
  if (q.type === 'FILL_BLANK') {
    const a = userAnswer || {};
    const exp = q.answer || {};
    const b1Ok = String(a.b1 || '').trim().toUpperCase() === String(exp.b1 || '').trim().toUpperCase();
    if (!exp.b2) return b1Ok ? 1 : 0;
    const b2Ok = String(a.b2 || '').trim().toUpperCase() === String(exp.b2 || '').trim().toUpperCase();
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
  const quizId = String(req.body?.quizId || 'csci2104-all-12-lectures');
  const selectedQuestions = pickExamSet(studentName, QUESTIONS_PER_EXAM);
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
    totalPool: QUESTION_BANK.length,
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

  let rawPts = 0;
  const maxRawPts = Math.max(1, qSet.length);
  for (const q of qSet) {
    rawPts += scoreQuestion(q, answers[q.id]);
  }

  const scaled = Math.min(
    MAX_EXAM_SCORE,
    Math.round(((rawPts / maxRawPts) * MAX_EXAM_SCORE) * 2) / 2
  );
  const pct = Math.round((scaled / MAX_EXAM_SCORE) * 100);

  const upd = db.prepare(`
    UPDATE exam_attempts
    SET score = ?, max_score = 40, percentage = ?, status = 'COMPLETED', finished_at = ?
    WHERE id = ?
  `);
  upd.run([scaled, pct, nowIso(), id]);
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

// Таблица лидеров: лучший результат по каждому участнику, стабильно сохраняемый в БД и бэкапе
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

// Админ-эндпоинты владельца (только при имени bekswsz67)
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