import { spawn, ChildProcess } from 'node:child_process';
import { join } from 'node:path';

/**
 * Owns the inite-brain-service node child process lifecycle.
 * One responsibility: spawn it, capture stderr, kill it cleanly.
 */
const RECENT_LINES = 300;

export class ProcessManager {
  private proc: ChildProcess | null = null;
  private stderr = '';
  /** The service's last log lines (stdout + stderr), for a failure report. */
  private readonly recent: string[] = [];

  start(env: NodeJS.ProcessEnv): ChildProcess {
    const repoRoot = join(__dirname, '..', '..');
    this.proc = spawn('node', [join(repoRoot, 'dist', 'main.js')], {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc.stderr?.on('data', (d) => {
      const s = d.toString();
      this.stderr += s;
      this.remember(s);
      // Dump stderr to console when DEBUG_SPAWN=1 — useful for
      // diagnosing 500s coming back from the spawned service.
      if (process.env.DEBUG_SPAWN === '1') process.stderr.write(s);
    });
    this.proc.stdout?.on('data', (d) => {
      this.remember(d.toString());
      if (process.env.DEBUG_SPAWN === '1') process.stdout.write(d);
    });
    return this.proc;
  }

  capturedStderr(): string {
    return this.stderr;
  }

  /**
   * The last RECENT_LINES log lines. The nightly quality eval ran red for
   * two weeks on a bare "HTTP 500 POST /v1/ingest/fact" because the
   * spawned service's log went nowhere; a failing run now prints these.
   */
  recentLog(): string {
    return this.recent.join('\n');
  }

  private remember(chunk: string): void {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      this.recent.push(line);
      if (this.recent.length > RECENT_LINES) this.recent.shift();
    }
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    proc.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        resolve();
      }, 5_000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.proc = null;
  }
}
