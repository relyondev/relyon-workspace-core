import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { loadManifests } from './modules.js';

const config = loadConfig();
const db = connect(config.databaseUrl);
await migrate(db, config.migrationDir);
const { app, modules, machines, schedules, terminals, vault, workflows, notify } = createApp({ db, ownerPassword: config.ownerPassword, secretsKey: config.secretsKey, secureCookie: config.secureCookie, libraryDir: config.libraryDir, manifests: await loadManifests(config.manifestDir) });

await vault.verifyKey();
await modules.checkAll();
void machines.checkAll();
const machineTimer = setInterval(() => void machines.checkAll(), 60_000);
const tickSchedules = () => schedules.tick().catch((err) => console.error('jadwal', err));
void tickSchedules();
const scheduleTimer = setInterval(tickSchedules, 15_000);
const tickWorkflows = () => workflows.tick().catch((err) => console.error('alur', err));
const workflowTimer = setInterval(tickWorkflows, 5_000);
const notifyTimer = setInterval(() => notify.tick().catch((err) => console.error('notifikasi', err)), 5_000);
const timer = setInterval(() => void modules.checkAll(), 15_000);
const server = serve({ fetch: app.fetch, port: config.port }, (info) => console.log(`gateway siap di port ${info.port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    clearInterval(machineTimer);
    clearInterval(scheduleTimer);
    clearInterval(workflowTimer);
    clearInterval(notifyTimer);
    terminals.closeAll();
    machines.closeAll();
    server.close(() => void db.end().then(() => process.exit(0)));
  });
}
