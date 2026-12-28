const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const dataDir = path.join(root, 'data');
const dataFile = path.join(dataDir, 'classroom-store-classroom-1.json');
const code = 'STAR27';
const validStudentId = /^1(?:0[7-9]|1[0-3])(?:0[1-9]|[12][0-9]|30)$/;
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

fs.mkdirSync(dataDir, { recursive: true });

function loadStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    return {
      participants: parsed.participants && typeof parsed.participants === 'object' ? parsed.participants : {},
      results: Array.isArray(parsed.results) ? parsed.results : [],
    };
  } catch {
    return { participants: {}, results: [] };
  }
}

let store = loadStore();

function persistStore() {
  const tempFile = `${dataFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(store), 'utf8');
  fs.renameSync(tempFile, dataFile);
}

function hasCurrentProjectData(person) {
  return Boolean(person.progress?.stage1 || person.result?.stage1);
}

function isLegacyParticipant(person) {
  const hasOldProgress = Boolean(person.progress && !person.progress.stage1);
  const hasOldResult = Boolean(person.result && !person.result.stage1);
  return !hasCurrentProjectData(person) && (hasOldProgress || hasOldResult);
}

function send(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('요청 내용이 너무 큽니다.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(new Error('요청 형식을 확인해 주세요.')); }
    });
    req.on('error', reject);
  });
}

function rosterPayload() {
  const currentParticipants = Object.values(store.participants).filter(person => validStudentId.test(String(person.id || '')) && !isLegacyParticipant(person));
  return {
    participants: currentParticipants.map(person => ({
      id: person.id,
      classNumber: Number(person.id.slice(1, 3)),
      studentNumber: Number(person.id.slice(3)),
      joinedAt: person.joinedAt,
      progress: person.progress || null,
      result: person.result || null,
    })).sort((a, b) => a.classNumber - b.classNumber || a.studentNumber - b.studentNumber),
    results: store.results.filter(result => validStudentId.test(String(result.id || '')) && result.stage1),
    capacity: { classes: 7, studentsPerClass: 30, total: 210 },
  };
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/join') {
    const body = await readBody(req);
    const id = String(body.id || '').trim();
    if (String(body.code || '').trim().toUpperCase() !== code) return send(res, 401, { error: '접속 코드를 다시 확인해 주세요.' });
    if (!validStudentId.test(id)) return send(res, 400, { error: '5자리 학번을 확인해 주세요. 예: 10701 (1학년 7반 01번)' });
    const classNumber = Number(id.slice(1, 3));
    const currentParticipants = Object.values(store.participants).filter(person => validStudentId.test(String(person.id || '')) && !isLegacyParticipant(person));
    const inClass = currentParticipants.filter(person => Number(person.id.slice(1, 3)) === classNumber).length;
    if (!store.participants[id] && inClass >= 30) return send(res, 409, { error: `${classNumber}반은 이미 30명이 참여 중이에요.` });
    if (!store.participants[id] && currentParticipants.length >= 210) return send(res, 409, { error: '수업 정원 210명이 모두 참여 중이에요.' });
    const person = store.participants[id] || { id, joinedAt: Date.now(), progress: null, result: null };
    person.lastSeenAt = Date.now();
    store.participants[id] = person;
    persistStore();
    return send(res, 200, { participant: person, ...rosterPayload() });
  }
  if (req.method === 'GET' && url.pathname === '/api/roster') {
    return send(res, 200, rosterPayload());
  }
  if (req.method === 'PUT' && url.pathname === '/api/progress') {
    const body = await readBody(req);
    const id = String(body.id || '').trim();
    if (!validStudentId.test(id)) return send(res, 400, { error: '학번을 확인해 주세요.' });
    const person = store.participants[id] || { id, joinedAt: Date.now(), result: null };
    person.progress = body.progress || null;
    person.lastSeenAt = Date.now();
    store.participants[id] = person;
    persistStore();
    return send(res, 200, { ok: true });
  }
  if (req.method === 'PUT' && url.pathname === '/api/result') {
    const body = await readBody(req);
    const result = body.result;
    const id = String(result?.id || '').trim();
    if (!validStudentId.test(id) || !result) return send(res, 400, { error: '학습 결과 내용을 확인해 주세요.' });
    const person = store.participants[id] || { id, joinedAt: Date.now() };
    person.result = result;
    person.progress = body.progress || person.progress || null;
    person.lastSeenAt = Date.now();
    store.participants[id] = person;
    const resultIndex = store.results.findIndex(item => item.id === id);
    if (resultIndex >= 0) store.results[resultIndex] = result;
    else store.results.push(result);
    persistStore();
    return send(res, 200, { ok: true, ...rosterPayload() });
  }
  return send(res, 404, { error: '요청한 주소를 찾을 수 없습니다.' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    try { await handleApi(req, res, url); }
    catch (error) {
      if (!res.headersSent) send(res, 400, { error: error.message || '요청을 처리하지 못했습니다.' });
    }
    return;
  }
  let requestPath;
  try { requestPath = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400).end('Bad request'); return; }
  if (requestPath === '/') requestPath = '/index.html';
  const filePath = path.resolve(root, `.${requestPath}`);
  if (!filePath.startsWith(`${root}${path.sep}`)) { res.writeHead(403).end('Forbidden'); return; }
  if (filePath === dataDir || filePath.startsWith(`${dataDir}${path.sep}`)) { res.writeHead(403).end('Forbidden'); return; }
  fs.readFile(filePath, (error, content) => {
    if (error) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(content);
  });
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => console.log(`Eco Farm classroom listening on ${port}`));
