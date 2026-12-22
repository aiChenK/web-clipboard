const { Worker } = require('node:worker_threads');
const { once } = require('node:events');

let worker;
let ready = false;
let sequence = 0;
const pending = new Map();
let writes = Promise.resolve();

// 涉及附件、配置快照等库外状态的操作也保持提交顺序。
function queueWrite(run) {
  writes = writes.then(run, run);
  return writes;
}

function databaseReady() {
  return ready;
}

async function openDatabase(onFailure) {
  if (worker) throw new Error('数据库已打开');
  const instance = new Worker(require.resolve('./database-worker'));
  worker = instance;
  instance.on('message', ({ id, value, error, code }) => {
    const task = pending.get(id);
    pending.delete(id);
    if (error) task.reject(Object.assign(error, { code }));
    else task.resolve(value);
  });
  instance.on('error', fail);
  instance.on('exit', (code) => fail(new Error(`数据库 Worker 已退出 (${code})`)));

  function fail(error) {
    if (worker !== instance) return;
    worker = null;
    const unexpected = ready;
    ready = false;
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    if (unexpected) onFailure?.(error);
  }

  try {
    const snapshot = await request('open');
    ready = true;
    return snapshot;
  } catch (error) {
    await instance.terminate();
    throw error;
  }
}

function request(operation, ...args) {
  return new Promise((resolve, reject) => {
    if (!worker) throw new Error('数据库未打开');
    const id = ++sequence;
    worker.postMessage({ id, operation, args });
    pending.set(id, { resolve, reject });
  });
}

async function closeDatabase() {
  await queueWrite(async () => {
    if (!worker) return;
    ready = false;
    await Promise.all([once(worker, 'exit'), request('close')]);
  });
}

module.exports = { openDatabase, closeDatabase, databaseReady, request, queueWrite };
