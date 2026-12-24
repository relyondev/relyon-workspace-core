import { SCOPES, createAuth, type Scope } from './auth.js';
import { connect } from './db.js';

// Usage: npm run client -w services/gateway -- <name> <scope,scope>
const [name, list] = process.argv.slice(2);
const scopes = (list ?? '').split(',') as Scope[];
if (!name || !scopes.every((s) => SCOPES.includes(s))) {
  console.error(`Pakai: client <nama> <scope,...>\nScope: ${SCOPES.join(', ')}`);
  process.exit(1);
}
const db = connect(process.env.DATABASE_URL ?? '');
const { token } = await createAuth(db, '').createClient(name, scopes);
console.log(token);
await db.end();
