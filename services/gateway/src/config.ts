import { parseKey } from './vault.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} wajib diisi`);
  return value;
}

export type Config = {
  databaseUrl: string;
  ownerPassword: string;
  secretsKey: Buffer;
  port: number;
  secureCookie: boolean;
  manifestDir: string;
  migrationDir: string;
  libraryDir: string;
};

export function loadConfig(): Config {
  const ownerPassword = required('OWNER_PASSWORD');
  if (ownerPassword.length < 12) throw new Error('OWNER_PASSWORD minimal 12 karakter');
  return {
    databaseUrl: required('DATABASE_URL'),
    ownerPassword,
    secretsKey: parseKey(required('SECRETS_KEY')),
    port: Number(process.env.PORT ?? 4100),
    // Only local development over plain HTTP may turn this off.
    secureCookie: process.env.INSECURE_COOKIE !== '1',
    manifestDir: process.env.MANIFEST_DIR ?? new URL('../../../integrations', import.meta.url).pathname,
    libraryDir: process.env.LIBRARY_DIR ?? new URL('../../../agent-workspace/library', import.meta.url).pathname,
    migrationDir: process.env.MIGRATION_DIR ?? new URL('../migrations', import.meta.url).pathname,
  };
}
