import EmbeddedPostgres from 'embedded-postgres';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';

export async function temporaryDB() {
  const port = 18000 + Math.floor(Math.random() * 20000);
  const password = randomBytes(16).toString('hex');
  const path = resolve('.pgdata-' + process.pid);
  if (existsSync(path)) throw Error('Temporary database already exists');
  const db = new EmbeddedPostgres({
    databaseDir: path,
    user: 'postgres',
    password,
    authMethod: 'scram-sha-256',
    port,
    persistent: false,
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
  });
  await db.initialise();
  await db.start();
  async function stop() {
    // Windows job sandboxes can block the package's taskkill. Signal our own
    // temporary cluster through pg_ctl if it is still running after a second.
    const ctl = resolve('node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe');
    const timer = setTimeout(() => {
      if (process.platform === 'win32' && existsSync(ctl) && existsSync(resolve(path, 'postmaster.pid')))
        execFile(ctl, ['stop', '-D', path, '-m', 'fast', '-t', '10'], { windowsHide: true }, () => {});
    }, 1000);
    try {
      await db.stop();
    } finally {
      clearTimeout(timer);
    }
  }
  return { url: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`, stop };
}
