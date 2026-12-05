/**
 * @hmharness/cli - web daemon helpers
 * Shared by `hmh web start|stop|status` and the TUI auto-link (hmh tui
 * brings the web UI up unless --no-web). One pid file + one log file under
 * HMH_HOME; the daemon runs detached with no window and survives terminals.
 *
 * VERSION-AWARE (this bit me twice): a daemon is a code snapshot frozen at
 * spawn time. After `npm i -g @hmharness/cli@X` the running daemon still
 * serves the OLD code — new features silently missing, and the user sees
 * stale behavior forever. `ensureWebDaemon` now compares the daemon's
 * recorded version against the running CLI and auto-restarts on mismatch.
 */
import { spawn } from 'node:child_process';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { openSync, readFileSync, unlinkSync, writeFileSync, closeSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homeDir } from '@hmharness/kernel';
import { daemonCwd } from './daemon-cwd.ts';
import { identifyProcess, isAlive, killProcessTree, type ProcessIdentity } from './process-identity.ts';

export const DEFAULT_WEB_PORT = 7788;

/** `--port=N` from a command line. Anything else - missing, empty, not a
 *  number, out of range - is the caller's default. (`hmh web stop --port=`
 *  used to evaluate to port 0 and then stop the DEFAULT instance anyway.) */
export function parsePort(args: string[], fallback: number): number {
  const raw = args.find((a) => a.startsWith('--port='))?.slice(7);
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

export function readWebPid(): number {
  try {
    const p = Number(readFileSync(join(homeDir(), 'web.pid'), 'utf8').trim());
    return Number.isFinite(p) && p > 0 ? p : 0;
  } catch {
    return 0;
  }
}

/** Is the process a WEB daemon of ours (`main.js web --port=`)? Port eviction
 *  may ONLY target self-family processes: other hmh surfaces (extension serve,
 *  mcp-serve, dev-tree servers) legitimately occupy adjacent ports, and the
 *  old blind taskkill kept murdering them on every version-aware restart
 *  (the "并行活动又抢了端口" port war). The same test now guards the pid file:
 *  a stale web.pid plus a reused pid names a stranger, which `hmh web stop`
 *  used to kill (0.23.55). */
function webDaemonIdentity(pid: number): ProcessIdentity {
  return identifyProcess(pid, (cmd) => cmd.includes(' web ') || /main\.js(\.ts)?\s+web\b/.test(cmd) || /\bweb\b\s*--port=/.test(cmd));
}

/** May the holder of our port be evicted? Only a daemon we can NAME as ours.
 *  Where the command line cannot be read the old platform rule stands:
 *  trusted off Windows (no query tool was ever used there), never on Windows. */
function evictable(id: ProcessIdentity): boolean {
  return id === 'self' || (id === 'unknown' && process.platform !== 'win32');
}

/** Probe the SERVED web server: is it up, and what version does the RUNNING
 *  process report? The daemon self-reports its own code version via
 *  /api/state.daemonVersion — this is the truth the staleness check uses.
 *  An older daemon without the field reports version '' (file-based fallback
 *  then applies). Accepts ANY hmh /api/state shape — a daemon from an older
 *  build still serves the UI, and rejecting it made the TUI auto-link spawn
 *  a fresh daemon that died on EADDRINUSE every startup ("lost setting"). */
export interface WebProbe { up: boolean; version: string }
export async function probeWeb(port: number): Promise<WebProbe> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return { up: false, version: '' };
    const d = await r.json();
    return { up: !!d && typeof d === 'object', version: typeof d.daemonVersion === 'string' ? d.daemonVersion : '' };
  } catch {
    return { up: false, version: '' };
  }
}

/** cheap probe: does OUR server answer on the port (not just any listener)? */
export async function hmhWebUp(port: number): Promise<boolean> {
  return (await probeWeb(port)).up;
}

/** Windows-first: find the PID LISTENING on 127.0.0.1:<port> via netstat.
 *  Used to reclaim a port held by an orphaned/old daemon whose pid file is
 *  stale - `hmh web stop` must be able to evict it, or restarts never heal. */
function portOwnerPid(port: number): number {
  if (process.platform !== 'win32') return 0;
  try {
    // maxBuffer: the default 1 MiB is not enough on a busy machine (2026-12-05:
    // 15k TCP rows in TIME_WAIT after heavy local testing made this call fail
    // with ENOBUFS, and the catch below read as "no owner - give up quietly")
    const out = execSync(`netstat -ano -p tcp`, { encoding: 'utf8', timeout: 5000, maxBuffer: 64 << 20 });
    for (const line of out.split('\n')) {
      const m = line.trim().match(new RegExp(`^(TCP)\\s+\\S*?:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)$`));
      if (m) return Number(m[2]);
    }
  } catch { /* netstat unavailable - give up quietly */ }
  return 0;
}

/** Describe a foreign occupier for the warning line (best effort). */
function foreignOwnerDesc(pid: number): string {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`,
      { encoding: 'utf8', timeout: 8000 },
    );
    return out.trim().slice(0, 120);
  } catch { return 'pid ' + pid; }
}

/** Wait (bounded) until nothing answers on the port — used after evicting a
 *  stale listener so the respawn does not die on EADDRINUSE. */
export async function waitPortFree(port: number, maxMs = 4000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (portOwnerPid(port) === 0) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return portOwnerPid(port) === 0;
}

export function stopWebDaemon(port = DEFAULT_WEB_PORT): boolean {
  const pid = readWebPid();
  let killed = false;
  if (pid && isAlive(pid)) {
    // only a daemon of OURS: a stale pid file plus a reused pid names a
    // stranger, and this is the command that used to kill it
    if (webDaemonIdentity(pid) !== 'other') {
      killProcessTree(pid);
      killed = true;
    } else {
      console.error(`[web] web.pid names pid ${pid}, which is not an hmh web daemon - left alone`);
    }
  }
  try { unlinkSync(join(homeDir(), 'web.pid')); } catch { /* absent */ }
  // stale pid file but the port is still held: evict ONLY if the holder is
  // one of OUR web daemons - a foreign hmh surface (extension serve,
  // dev-tree server) owns its port legitimately and must not be murdered
  const owner = portOwnerPid(port);
  if (owner && owner !== pid && !evictable(webDaemonIdentity(owner))) {
    console.error(`[web] port ${port} is held by a NON-web process - not evicting: ${foreignOwnerDesc(owner)}`);
  } else if (owner && owner !== pid) {
    killProcessTree(owner);
    killed = true;
  }
  return killed;
}

/** Spawn the daemon (no window, detached). Returns the pid. Records the
 *  spawning CLI's version so a later upgrade can detect the stale snapshot.
 *  extraArgs carries remote-control flags (--exposure/--token) through to the
 *  child's `web` invocation. */
function spawnWebDaemon(port: number, entry = process.argv[1], extraArgs: string[] = []): number {
  const home = homeDir();
  const log = openSync(join(home, 'web.log'), 'a');
  const child = spawn(process.execPath, [entry, 'web', `--port=${port}`, ...extraArgs], {
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
    // the caller's directory - it seeds the first workspace - but never the
    // installed package's: a live cwd handle there blocks the next upgrade
    cwd: daemonCwd(process.cwd(), entry),
  });
  child.unref();
  // the child inherited a dup; closing ours prevents GC-close fd warnings
  try { closeSync(log); } catch { /* already gone */ }
  const pid = child.pid ?? 0;
  if (pid > 0) {
    writeFileSync(join(home, 'web.pid'), String(pid));
    try {
      const v = createRequire(import.meta.url)('../package.json').version as string;
      writeFileSync(join(home, 'web.version'), v);
    } catch { /* best effort */ }
  }
  return pid;
}

function daemonVersion(): string {
  try { return readFileSync(join(homeDir(), 'web.version'), 'utf8').trim(); } catch { return ''; }
}

function cliVersion(): string {
  try { return createRequire(import.meta.url)('../package.json').version as string; } catch { return ''; }
}

/**
 * Idempotent: if our web UI is already up (pid file alive, or the port
 * answers as hmh) at the CURRENT CLI version, keep it; otherwise evict and
 * respawn, waiting up to ~6s for readiness. Returns true when the web UI is
 * usable.
 *
 * Staleness = what the SERVED process reports (/api/state.daemonVersion),
 * not the web.version file: a file is overwritten by every spawn (even one
 * that then died on EADDRINUSE) while the OLD listener keeps the port, so a
 * file-based comparison can silently bless a stale daemon. Old daemons
 * without the field report '' -> file-based comparison as the fallback.
 */
export async function ensureWebDaemon(port = DEFAULT_WEB_PORT, entry = process.argv[1]): Promise<boolean> {
  const pid = readWebPid();
  const myV = cliVersion();
  const served = await probeWeb(port);
  // served version wins; '' means an old daemon without the field — fall back
  // to the recorded file version for the comparison
  const daemonV = served.version || daemonVersion();
  const stale = myV !== '' && daemonV !== '' && daemonV !== myV;

  if (!stale) {
    // the port answering as hmh is the proof that needs no further query
    if (served.up) return true;
    // the pid is alive but the port is silent: count it only if it really is one
    // of ours. A stale pid file plus a reused pid used to read as "up" here -
    // nothing served, and nothing started either
    if (pid && isAlive(pid) && webDaemonIdentity(pid) !== 'other') return true;
  } else {
    // stale daemon: kill it (it may hold the pid OR just the port) and wait
    // for the port to free so the respawn cannot die on EADDRINUSE
    stopWebDaemon(port);
    await waitPortFree(port);
    // a foreign surface still holding the port (stop refused to murder it):
    // do NOT crash-loop a doomed respawn - say so and stay down
    const holder = portOwnerPid(port);
    if (holder && !evictable(webDaemonIdentity(holder))) {
      console.error(`[web] port ${port} is held by another process - not evicting: ${foreignOwnerDesc(holder)}`);
      console.error(`[web] stop it, or start the web UI elsewhere: hmh web --port=<port>`);
      return false;
    }
  }

  spawnWebDaemon(port, entry);
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await hmhWebUp(port)) return true;
  }
  return false;
}

/** Report whether the running daemon matches the current CLI version.
 *  Prefers what the SERVED process reports; falls back to the recorded file
 *  version for daemons that predate the self-reporting field. */
export async function webDaemonStale(port = DEFAULT_WEB_PORT): Promise<{ stale: boolean; daemon: string; cli: string }> {
  const c = cliVersion();
  const served = await probeWeb(port);
  const d = served.version || daemonVersion();
  return { stale: d !== '' && c !== '' && d !== c, daemon: d, cli: c };
}

export function startWebDaemon(port = DEFAULT_WEB_PORT, entry = process.argv[1], extraArgs: string[] = []): { already: boolean; pid: number } {
  const pid = readWebPid();
  // "already running" only for a daemon of ours: a stranger behind a stale pid
  // file used to answer every `hmh web start` with "running" while nothing served
  if (pid && isAlive(pid) && webDaemonIdentity(pid) !== 'other') return { already: true, pid };
  return { already: false, pid: spawnWebDaemon(port, entry, extraArgs) };
}

/* ---- Boot auto-start (2026-10-23 user request) ----
 * The web daemon normally starts lazily — when a CLI command or the TUI
 * brings it up. For phone remote control to work "even when no app is
 * open", the daemon must come up at LOGIN with no user action.
 *
 * Windows: a .cmd shortcut in the user's Startup folder (no admin rights
 *   needed, starts at every logon).
 * macOS: a LaunchAgent plist (~/Library/LaunchAgents).
 * Linux: a systemd user unit (loginctl enable-linger for boot-start).
 * All three run `node <entry> web start --port=<port>` invisibly.
 */

function startupDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  }
  if (process.platform === 'darwin') {
    return join(process.env.HOME ?? '', 'Library', 'LaunchAgents');
  }
  return join(process.env.HOME ?? '', '.config', 'systemd', 'user');
}

function autostartLabel(): string {
  return 'hmharness-web-daemon';
}

/** Install the boot auto-start for the CURRENT user. Idempotent. */
export function installWebDaemonAutostart(port = DEFAULT_WEB_PORT, entry = process.argv[1]): string {
  const dir = startupDir();

  if (process.platform === 'win32') {
    mkdirSync(dir, { recursive: true });
    const cmdPath = join(dir, `${autostartLabel()}.cmd`);
    const nodeExe = process.execPath.replace(/\\/g, '\\\\');
    const entryPath = entry.replace(/\\/g, '\\\\');
    writeFileSync(cmdPath, [
      `@echo off`,
      `"${nodeExe}" "${entryPath}" web start --port=${port} > NUL 2>&1`,
    ].join('\r\n'), 'utf8');
    return cmdPath;
  }

  if (process.platform === 'darwin') {
    mkdirSync(dir, { recursive: true });
    const plist = join(dir, `${autostartLabel()}.plist`);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${autostartLabel()}</string>
  <key>ProgramArguments</key><array>
    <string>${process.execPath}</string>
    <string>${entry}</string>
    <string>web</string>
    <string>start</string>
    <string>--port=${port}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${join(homeDir(), 'web.log')}</string>
  <key>StandardErrorPath</key><string>${join(homeDir(), 'web.log')}</string>
</dict></plist>`;
    writeFileSync(plist, xml, 'utf8');
    return plist;
  }

  // Linux: systemd user unit
  mkdirSync(dir, { recursive: true });
  const unit = join(dir, `${autostartLabel()}.service`);
  writeFileSync(unit, [
    `[Unit]`,
    `Description=hmharness web daemon (phone remote control)`,
    ``,
    `[Service]`,
    `Type=oneshot`,
    `RemainAfterExit=yes`,
    `ExecStart=${process.execPath} ${entry} web start --port=${port}`,
    ``,
    `[Install]`,
    `WantedBy=default.target`,
  ].join('\n'), 'utf8');
  try { execSync('systemctl --user daemon-reload', { timeout: 10_000 }); } catch { /* best effort */ }
  try { execSync(`systemctl --user enable ${autostartLabel()}`, { timeout: 10_000 }); } catch { /* best effort */ }
  return unit;
}

/** Remove the boot auto-start. Returns the removed file path or ''. */
export function uninstallWebDaemonAutostart(): string {
  const dir = startupDir();
  const candidates = [
    join(dir, `${autostartLabel()}.cmd`),
    join(dir, `${autostartLabel()}.plist`),
    join(dir, `${autostartLabel()}.service`),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      try { unlinkSync(c); } catch { /* locked */ }
      if (process.platform === 'linux') {
        try { execSync(`systemctl --user disable ${autostartLabel()}`, { timeout: 10_000 }); } catch { /* best effort */ }
      }
      return c;
    }
  }
  return '';
}

/** Check if the boot auto-start is installed. */
export function webDaemonAutostartInstalled(): boolean {
  const dir = startupDir();
  return existsSync(join(dir, `${autostartLabel()}.cmd`))
    || existsSync(join(dir, `${autostartLabel()}.plist`))
    || existsSync(join(dir, `${autostartLabel()}.service`));
}
