// Simulated agent: it runs no commands and only exercises the task flow.
// A title containing "deploy" asks for approval first; one containing "gagal" fails.
import { createServer } from 'node:http';

const base = process.env.GATEWAY_URL ?? 'http://localhost:4100';
const token = process.env.WORKER_TOKEN;
const step = Number(process.env.STEP_MS ?? 3000);
if (!token) throw new Error('WORKER_TOKEN wajib diisi');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, body = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok && res.status !== 409) throw new Error(`${path}: HTTP ${res.status}`);
  return res.ok ? res.json() : null;
}
const beat = (state, task, last_output = '') => call('/worker/heartbeat', { id: 'sim-1', harness: 'simulasi', state, task_id: task?.id ?? null, last_output });

createServer((_, res) => res.end('ok')).listen(Number(process.env.PORT ?? 4200));

for (;;) {
  try {
    const { task } = await call('/worker/claim');
    if (!task) { await beat('idle'); await sleep(1500); continue; }
    await beat('working', task, `Mengerjakan: ${task.title}`);
    await sleep(step);
    if (/deploy/i.test(task.title) && !task.answer) {
      const question = `Siap deploy "${task.title}". Lanjut?`;
      await call(`/tasks/${task.id}/report`, { status: 'blocked', question });
      await beat('blocked', task, question);
    } else if (/^jangan/i.test(task.answer ?? '')) {
      await call(`/tasks/${task.id}/report`, { status: 'completed', result: 'Tidak dijalankan, sesuai jawaban lo.' });
    } else if (/gagal/i.test(task.title)) {
      await call(`/tasks/${task.id}/report`, { status: 'failed', error: 'Contoh kegagalan dari worker simulasi.' });
    } else {
      await call(`/tasks/${task.id}/report`, { status: 'completed', result: `Hasil simulasi untuk "${task.title}".${task.answer ? ` Jawaban lo: ${task.answer}` : ''}` });
    }
  } catch (err) {
    console.error(err.message);
    await sleep(3000);
  }
}
