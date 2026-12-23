import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import process from 'node:process';

const DEFAULT_TIMEOUT_MS = 45000;

export async function startViewerServer({ port = 8765, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const child = spawn('uv', ['run', 'serve.py', '--no-browser', '--port', String(port)], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  let settled = false;

  const cleanup = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      killWindowsProcessTree(child.pid);
      return;
    }

    if (!child.killed) {
      child.kill();
    }
  };

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for serve.py. stdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdout += chunk.toString();
      const match = stdout.match(/viewer:\s+(http:\/\/localhost:\d+\/viewer\.html)/);
      if (match) {
        settled = true;
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    child.stderr.on('data', (chunk) => {
      if (!settled) stderr += chunk.toString();
    });

    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`serve.py exited before ready with code ${code}. stdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    });
  });

  const viewerUrl = await ready;

  return {
    viewerUrl,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      cleanup();
      await exited;
    },
  };
}

function killWindowsProcessTree(pid) {
  // taskkill performs the same descendant-tree cleanup without a Win32_Process
  // CIM inventory. The latter can take minutes or hang under restricted Windows
  // environments, leaving uv/python/browser children behind after smoke tests.
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
}
