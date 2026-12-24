// Membuat client worker di gateway uji dan menulis ~/uji/bridge.env (mode 600). Token tidak dicetak.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { c } from './api.mjs';

const dir = process.env.UJI_DIR ?? `${homedir()}/uji`;
const made = await c('POST', '/clients', { name: 'bridge-uji', scopes: ['tasks:read', 'tasks:work'] });
if (!made.token) throw new Error('gateway uji tidak mengembalikan token');
writeFileSync(`${dir}/bridge.env`, [
  `WS_URL=${process.env.UJI_URL ?? 'http://127.0.0.1:4199'}`, `WORKER_TOKEN=${made.token}`,
  `AGENT_WORKSPACE=${dir}/workspace`, `BRIDGE_STATE=${dir}/bridge-state.json`, 'MAX_AGENTS=1', 'TICK_MS=1500', '',
].join('\n'), { mode: 0o600 });
console.log('worker uji dibuat, bridge.env ditulis');
