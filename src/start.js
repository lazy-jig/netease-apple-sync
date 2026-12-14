/**
 * Unified launcher: starts bundled NeteaseCloudMusicApi alongside the sync web server.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const apiPort = process.env.NETEASE_API_PORT || '3001';

let apiProc = null;
try {
  const pkgPath = require.resolve('NeteaseCloudMusicApi/package.json');
  const appPath = path.join(path.dirname(pkgPath), 'app.js');
  apiProc = spawn(process.execPath, [appPath], {
    env: { ...process.env, PORT: apiPort, HOST: '127.0.0.1' },
    stdio: 'inherit',
  });
} catch (error) {
  console.warn('NeteaseCloudMusicApi not started locally (using NETEASE_API_BASE_URL):', error.message);
}

const serverProc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  env: { ...process.env, NETEASE_API_BASE_URL: process.env.NETEASE_API_BASE_URL || `http://127.0.0.1:${apiPort}` },
  stdio: 'inherit',
});

const shutdown = () => {
  apiProc?.kill('SIGTERM');
  serverProc.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
serverProc.on('exit', (code) => {
  apiProc?.kill('SIGTERM');
  process.exit(code ?? 0);
});
