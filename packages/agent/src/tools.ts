/**
 * @hmharness/agent - base tools
 * The general coding-agent toolset: read, write, list, a guarded shell
 * runner, long-term memory, and image viewing (vision model). Deny-first
 * guard on obviously destructive one-liners; approvals live in the kernel.
 */
import { exec } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chatVision, consoleEncoding, decodeConsoleOutput, homeDir, isBareProbe, isVisionRefusal, loadConfig, resolveProvider, visionProviderChain, type ProviderConfig, type Tool, type ToolContext } from '@hmharness/kernel';
import { cognitiveQueryTool } from './cognitive-tools.ts';
import { rlmWorkspaceTool } from './rlm-tool.ts';
import { outboundFetch } from './proxy-fetch.ts';

const execCb = promisify(exec);

const DENY_PATTERNS: Array<{ re: RegExp; why: string }> = [
  // recursive deletes aimed at ROOT/HOME/SYSTEM targets only - relative
  // subdirectories are legitimate work (the approval gate still covers them;
  // a blanket ban made the agent unable to clean its own scratch dirs)
  { re: /rm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\s+["']?[/~"']|rm\s+-rf?\s+[CcJj]:\\?\/?(\s|$)/i, why: 'recursive delete of a root/home path' },
  { re: /(?:rd|rmdir)\s+\/s[^|;&]{0,24}["']?(?:[a-z]:\\(?:\s|["']|$)|[a-z]:\\(?:windows|program files(?: \(x86\))?|users|programdata)(?:\\|\s|["']|$)|\/(?:\s|["']|$)|~|%userprofile%|%homedrive%)/i, why: 'recursive delete of a root/system/home path' },
  { re: /remove-item\s+[^|;&]{0,40}-(?:recurse|force)[^|;&]{0,8}-(?:force|recurse)[^|;&]{0,12}["']?(?:[a-z]:\\(?:\s|["']|$)|[a-z]:\\(?:windows|program files(?: \(x86\))?|users|programdata)(?:\\|\s|["']|$)|~|%userprofile%|%homedrive%)/i, why: 'recursive delete of a system/home path' },
  { re: /format\s+[a-z]:/i, why: 'drive format' },
  { re: /shutdown|restart\s+computer|taskkill\s+\/f\s+\/im\s+explorer/i, why: 'system power/shell action' },
  { re: /reg\s+(delete|add).*(Run|CurrentVersion)/i, why: 'autostart registry mutation' },
  { re: /curl[^|;&]{0,80}\|\s*(ba)?sh|iwr[^|;&]{0,80}\|\s*iex|set-executionpolicy\s+unrestricted/i, why: 'remote-script-to-shell pipe / unrestricted execution policy' },
];

function safePath(p: string, cwd: string): string {
  return isAbsolute(p) ? p : resolve(cwd, p);
}

/**
 * The file tools of one file wait for each other, in the order they came. A
 * turn's tool calls run at the same time (kernel/loop.ts): two that read a
 * file, change it and write it back whole each wrote their own change over
 * the other's, both reporting success - with a real model on 2026-12-16,
 * twice in one session. On Windows the name of a file does not count its case.
 */
const fileTurns = new Map<string, Promise<unknown>>();
function oneAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file);
  // what came before is the tail of a turn, which never fails: a turn that ended in an error holds nothing up
  const turn = (fileTurns.get(key) ?? Promise.resolve()).then(work);
  const tail = turn.catch(() => {});
  fileTurns.set(key, tail);
  void tail.then(() => { if (fileTurns.get(key) === tail) fileTurns.delete(key); });
  return turn;
}

export const readFileTool: Tool = {
  name: 'read_file',
  description: 'Read a text file. Returns the full content (truncated at 60k chars).',
  // read-only: the loop may dedup an exact repeat, and only until something
  // changes the world (readOnly on Tool, kernel/loop.ts)
  readOnly: true,
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'file path (absolute or relative to cwd)' } },
    required: ['path'],
  },
  async execute(args, ctx) {
    try {
      const p = safePath(String(args.path), ctx.cwd);
      // a read asked in the same turn as a write of this file sees what the write put there, not a file half written
      const text = await oneAtATime(p, () => readFile(p, 'utf8'));
      return { output: text.length > 60_000 ? text.slice(0, 60_000) + '\n...[truncated]' : text };
    } catch (err) {
      return { output: String(err), isError: true };
    }
  },
};

export const writeFileTool: Tool = {
  name: 'write_file',
  description: 'Write a text file (creates or overwrites). Use for code, config, docs.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'file path' },
      content: { type: 'string', description: 'full file content' },
    },
    required: ['path', 'content'],
  },
  needsApproval: () => true,
  async execute(args, ctx) {
    try {
      const p = safePath(String(args.path), ctx.cwd);
      return await oneAtATime(p, async () => {
        // the agent overwriting its own live config is high-blast-radius:
        // snapshot first so a bad rewrite is one copy away from recovery
        let backupNote = '';
        if (p === join(ctx.home, 'config.json')) {
          const bak = p + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
          await copyFile(p, bak).then(() => { backupNote = ` (backup: ${bak})`; }).catch(() => { /* first write */ });
        }
        // a new file in a folder that does not exist yet is the normal shape of new
        // work (a first module under a new directory). Until 0.23.55 it failed with
        // ENOENT and cost a round trip through a shell mkdir - a dead end without one
        const parent = dirname(p);
        const newDir = !existsSync(parent);
        if (newDir) await mkdir(parent, { recursive: true });
        await writeFile(p, String(args.content ?? ''), 'utf8');
        return { output: `wrote ${String(args.content ?? '').length} chars to ${p}${newDir ? ' (created directory ' + parent + ')' : ''}${backupNote}` };
      });
    } catch (err) {
      return { output: String(err), isError: true };
    }
  },
};

/** Surgical search-replace tool (adopted from Codex's apply_patch philosophy).
 *  Safer than write_file for targeted edits: only changes the declared fragment
 *  and refuses to run when old_string is not unique. Approval follows the
 *  Codex workspace-write tier model: inside the working directory an edit is
 *  the agent's normal job (no card per edit); anything that resolves into
 *  HMH_HOME is ALWAYS gated - config.json/workspaces.json/approved-rules.json
 *  live there, and an ungated edit to them could rewrite approval policy
 *  itself (e.g. approval:'auto', trusted MCP) and disarm every other gate. */
export const editFileTool: Tool = {
  name: 'edit_file',
  description: 'Surgical search-replace edit. Provide old_string (must appear exactly once in the file) and new_string to replace it. Prefer this over write_file for changes to existing files. old_string must be unique - if it appears more than once, the edit is refused (make it more specific).',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'file path' },
      old_string: { type: 'string', description: 'the exact string to find and replace (must appear exactly once)' },
      new_string: { type: 'string', description: 'the replacement string' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  needsApproval(args, ctx) {
    if (!ctx) return true; // no context to bound the blast radius - gate it
    const p = safePath(String(args.path ?? ''), ctx.cwd).replace(/\\/g, '/').toLowerCase();
    const under = (base: string) => {
      const b = base.replace(/\\/g, '/').toLowerCase();
      return p === b || p.startsWith(b + '/');
    };
    if (under(ctx.home)) return true; // the agent's own state: always a card
    if (under(ctx.cwd)) return false; // workspace-write: silent within cwd
    return true; // outside the workspace: a card
  },
  async execute(args, ctx) {
    try {
      const p = safePath(String(args.path), ctx.cwd);
      const old = String(args.old_string ?? '');
      const rep = String(args.new_string ?? '');
      if (!old) return { output: 'old_string is empty - provide the text to replace', isError: true };
      if (old === rep) return { output: 'old_string and new_string are identical - nothing to change', isError: true };
      // read, change and write under the file's turn: an edit asked for at the same time as another finds what that one left
      return await oneAtATime(p, async () => {
        const content = await readFile(p, 'utf8');
        const idx = content.indexOf(old);
        if (idx < 0) return { output: `old_string not found in ${p} - read the file first to find the exact text`, isError: true };
        const second = content.indexOf(old, idx + 1);
        if (second >= 0) return { output: `old_string is not unique in ${p} (found at offset ${idx} and ${second}) - make it more specific by including surrounding context`, isError: true };
        const out = content.slice(0, idx) + rep + content.slice(idx + old.length);
        await writeFile(p, out, 'utf8');
        return { output: `edited ${p}: replaced ${old.length} chars with ${rep.length} chars at offset ${idx}` };
      });
    } catch (err) {
      return { output: String(err), isError: true };
    }
  },
};

export const listDirTool: Tool = {
  name: 'list_dir',
  description: 'List a directory: names with d/- prefix and size.',
  readOnly: true,
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'directory path (default cwd)' } },
    required: [],
  },
  async execute(args, ctx) {
    try {
      const dir = args.path ? safePath(String(args.path), ctx.cwd) : ctx.cwd;
      const entries = await readdir(dir, { withFileTypes: true });
      const lines = entries.slice(0, 300).map((e) => `${e.isDirectory() ? 'd' : '-'} ${e.name}`);
      return { output: `${dir}\n${lines.join('\n') || '(empty)'}` };
    } catch (err) {
      return { output: String(err), isError: true };
    }
  },
};

/**
 * Cuts a cmd.exe command line where cmd cuts it - at `|` `||` `&` `&&` and
 * `;`, outside double quotes - into the texts between the cuts.
 *
 * What sits inside double quotes is one argument of one command:
 * `hdc shell "ls /data | grep x"` runs ls on the device. Cutting inside the
 * quotes called legal host commands Unix pipelines until 2026-12-13.
 */
export function hostSegments(command: string): { texts: string[]; operators: string[] } {
  const texts: string[] = [];
  const operators: string[] = [];
  let from = 0;
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '^') i++; // cmd's escape character: what follows is literal
    else if (ch === '&' && i > 0 && (command[i - 1] === '>' || command[i - 1] === '<')) continue; // 2>&1
    else {
      const op = ch === '&' && command[i + 1] === '&' ? '&&' : ch === '|' && command[i + 1] === '|' ? '||' : '|&;'.includes(ch) ? ch : '';
      if (!op) continue;
      texts.push(command.slice(from, i));
      operators.push(op);
      // the next segment starts right after the operator: its first character is looked at too
      i += op.length - 1;
      from = i + 1;
    }
  }
  texts.push(command.slice(from));
  return { texts, operators };
}

/**
 * Host-shell preflight: on Windows cmd, Unix-isms fail with cryptic
 * mojibake and the model retries for many turns. The FIRST word of each host
 * segment is checked - Unix words inside a quoted argument (hdc shell "ls
 * /data", docker exec c sh -c "ls /app") belong to another shell and stay
 * legal. It only says that a segment begins with a Unix word; what to do
 * about it is posixEquivOnWindows' business. (Pure, testable.)
 */
// a Map, not an object: an object also answers for `constructor` and `toString`
const UNIX_WORDS = new Map<string, string>([
  ['head', 'more (pager) or node -e'], ['tail', 'powershell -NoProfile -Command "Get-Content -Tail N"'],
  ['grep', 'findstr /i "pattern" file'], ['awk', 'node -e'], ['sed', 'node -e'],
  ['wc', 'powershell -Command "(Get-Content f).Count"'], ['cat', 'type file'],
  ['ls', 'dir /b'], ['less', 'more'], ['which', 'where name'],
]);

export function unixPipeOnWindows(command: string, platform: string = process.platform): string | null {
  if (platform !== 'win32') return null;
  for (const text of hostSegments(command).texts) {
    const first = (/^\s*([A-Za-z_][\w.-]*)/.exec(text)?.[1] ?? '').toLowerCase();
    const hint = UNIX_WORDS.get(first);
    if (hint) {
      return `Refused before running: '${first}' does not exist in cmd.exe (the host shell). Use: ${hint} . Do NOT retry the same pipeline.`;
    }
  }
  return null;
}

/**
 * Reads or searches ONE file or the output of the pipe on its left, as
 * `cat`, `head`, `tail`, `wc -l` and `grep` do on Unix. The bytes are
 * decoded by the kernel's own console decoder, loaded from the module named
 * in HMH_CONSOLE_DECODER, so a file and a command's output read the same way.
 *
 * It is sent to `node -e` inside cmd's double quotes (where & < > are
 * literal), so it may use single quotes only and none of: " ` % ! (cmd
 * would read those). It is assembled as one line: a line break ends a cmd
 * command. Exported because its tests call it directly, on any OS.
 */
export const UNIX_READER = [
  "const fs=require('fs');",
  "const src=process.argv[1];",
  "const enc=process.argv[2];",
  "const mode=process.argv[3];",
  "const a=process.argv.slice(4);",
  "const die=(m)=>{console.error(m);process.exit(2)};",
  "const url=process.env.HMH_CONSOLE_DECODER;",
  "if(url===undefined)die('read: the decoder module is not configured');",
  "import(url).then((m)=>{",
  "const decode=(b)=>m.decodeConsoleOutput(new Uint8Array(b),enc===''?null:enc);",
  "const lines=(list)=>{if(list.length>0)process.stdout.write(list.join('\\n')+'\\n')};",
  "const go=(s)=>{",
  "if(mode==='cat'){process.stdout.write(s);return}",
  "if(mode==='chars'){console.log(String(s.length));return}",
  "const L=s.split(/\\r?\\n/);",
  "if(L.length>0&&L[L.length-1]==='')L.pop();",
  "if(mode==='count'){console.log(String(L.length));return}",
  "if(mode==='headc'){process.stdout.write(s.slice(0,Number(a[0])));return}",
  "if(mode==='tailc'){const n=Number(a[0]);process.stdout.write(n>0?s.slice(-n):'');return}",
  "if(mode==='head'){lines(L.slice(0,Number(a[0])));return}",
  "if(mode==='tail'){const n=Number(a[0]);lines(L.slice(Math.max(0,L.length-n)));return}",
  "const flags=a[0];",
  "let p=a[1];",
  "if(flags.indexOf('F')>=0)p=p.replace(/[.*+?^${}()|[\\]\\\\]/g,'\\\\$&');",
  "if(flags.indexOf('x')>=0)p='^(?:'+p+')$';",
  "let re;",
  "try{re=new RegExp(p,flags.indexOf('i')>=0?'i':'')}catch(e){die('search: not a valid regular expression: '+a[1])}",
  "const want=flags.indexOf('v')<0;",
  "const hit=[];",
  "L.forEach((t,i)=>{if(re.test(t)===want)hit.push([i+1,t])});",
  "if(flags.indexOf('c')>=0){console.log(String(hit.length));return}",
  "if(hit.length===0)process.exit(1);",
  "if(flags.indexOf('q')>=0)process.exit(0);",
  "if(flags.indexOf('l')>=0){console.log(src);return}",
  "lines(hit.map((h)=>flags.indexOf('n')>=0?h[0]+':'+h[1]:h[1]));",
  "};",
  "if(src==='-'){",
  "const chunks=[];",
  "process.stdin.on('data',(c)=>chunks.push(c));",
  "process.stdin.on('end',()=>go(decode(Buffer.concat(chunks))));",
  "process.stdin.on('error',()=>die('read: stdin could not be read'));",
  "return}",
  "let b;",
  "try{b=fs.readFileSync(src)}catch(e){die('read: '+src+': '+(e.code===undefined?'cannot be read':e.code))}",
  "go(decode(b));",
  "},(e)=>die('read: the decoder module could not be loaded'));",
].join('');

let decoderModule: string | null | undefined;
/** Where a process at the other end of a pipe finds the kernel's decoder. Resolved once; null when it cannot be. */
function consoleDecoderUrl(): string | null {
  if (decoderModule === undefined) {
    try { decoderModule = import.meta.resolve('@hmharness/kernel/console-encoding'); } catch { decoderModule = null; }
  }
  return decoderModule;
}

/** Text that may be put inside cmd's double quotes as it is: nothing cmd reads there, and no backslash that would escape the closing quote. */
const embeddable = (text: string): boolean => /^[^"%!\r\n]*$/.test(text) && !text.endsWith('\\');

interface Word { text: string; quoted: boolean }
type Piece = { kind: 'word'; word: Word } | { kind: 'redirect'; raw: string };

/**
 * The words of one Unix command, with its redirects kept exactly as written
 * (`2>&1`, `>nul`, `>"a log.txt"`). A quoted word may hold spaces. Null when
 * the command is written in a form this does not read (an unterminated
 * quote, a redirect without a target).
 */
function cutSegment(text: string): Piece[] | null {
  const pieces: Piece[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    if (text[i] === '"' || text[i] === "'") {
      const close = text.indexOf(text[i], i + 1);
      if (close < 0) return null;
      pieces.push({ kind: 'word', word: { text: text.slice(i + 1, close), quoted: true } });
      i = close + 1;
      continue;
    }
    const rest = text.slice(i);
    const redirect = /^(\d*)(>{1,2}|<)(&\d+)?/.exec(rest);
    if (redirect && (redirect[1] !== '' || '<>'.includes(text[i]))) {
      let end = redirect[0].length;
      if (!redirect[3]) {
        const target = /^\s*(?:"[^"]*"|[^\s"&|<>]+)/.exec(rest.slice(end));
        if (!target) return null;
        end += target[0].length;
      }
      pieces.push({ kind: 'redirect', raw: rest.slice(0, end) });
      i += end;
      continue;
    }
    const word = /^[^\s"'<>]+/.exec(rest)?.[0] ?? '';
    pieces.push({ kind: 'word', word: { text: word, quoted: false } });
    i += word.length;
  }
  return pieces;
}

/** One Unix read: a mode and its arguments for the reader and the file it reads (null: the pipe on its left), or a cmd command that says the same thing. */
type Plan = { kind: 'read'; mode: string; args: string[]; file: string | null } | { kind: 'run'; command: string };

const option = (w: Word): boolean => !w.quoted && w.text !== '-' && w.text.startsWith('-');

/** What the arguments of one Unix command mean. Null for any flag that is not one of the simple ones: those are refused with a hint, not guessed at. */
function planFor(tool: string, rest: Word[]): Plan | null {
  const operands = rest.filter((w) => !option(w));
  const file = operands.length === 0 ? null : operands.length === 1 ? operands[0].text : undefined;
  if (tool === 'cat') {
    // cat has no plain option: `cat -n file` is not the file `-n`
    if (rest.some(option)) return null;
    if (operands.length === 0 || operands.length === 1 && operands[0].text === '-') return { kind: 'read', mode: 'cat', args: [], file: null };
    return file === undefined ? null : { kind: 'read', mode: 'cat', args: [], file };
  }
  if (tool === 'head' || tool === 'tail') {
    // head [-n] N file / head -N file / head -nN file / head -c N file / head file (ten lines, as on Unix)
    let mode = tool;
    let count = '10';
    const plain: Word[] = [];
    for (let k = 0; k < rest.length; k++) {
      const w = rest[k];
      if (!option(w)) { plain.push(w); continue; }
      const lines = /^-n?(\d{1,7})$/.exec(w.text);
      const chars = /^-c(\d{1,7})$/.exec(w.text);
      if (lines) { mode = tool; count = lines[1]; continue; }
      if (chars) { mode = `${tool}c`; count = chars[1]; continue; }
      const n = rest[++k];
      if ((w.text === '-n' || w.text === '-c') && n && !option(n) && /^\d{1,7}$/.test(n.text)) {
        mode = w.text === '-n' ? tool : `${tool}c`;
        count = n.text;
        continue;
      }
      return null; // -f, -q, -v, +N: not a plain read of the first or last lines
    }
    return plain.length > 1 ? null : { kind: 'read', mode, args: [count], file: plain.length === 1 ? plain[0].text : null };
  }
  if (tool === 'wc') {
    const flags = rest.filter(option).map((w) => w.text).join(' ');
    const mode = flags === '-l' ? 'count' : flags === '-c' ? 'chars' : null;
    return !mode || file === undefined ? null : { kind: 'read', mode, args: [], file };
  }
  if (tool === 'grep') {
    let flags = '';
    let onlyOperands = false;
    for (const w of rest) {
      if (onlyOperands || !option(w)) continue;
      if (w.text === '--') { onlyOperands = true; continue; }
      if (!/^-[nicvlEFxq]+$/.test(w.text)) return null;
      flags += w.text.slice(1);
    }
    // the first operand is the pattern, the second the file; without a file grep reads its stdin
    if (operands.length < 1 || operands.length > 2) return null;
    return { kind: 'read', mode: 'grep', args: [[...new Set(flags)].sort().join(''), operands[0].text], file: operands.length === 2 ? operands[1].text : null };
  }
  if (tool === 'ls') {
    let flags = '';
    for (const w of rest) {
      if (!option(w)) continue;
      if (!/^-[la1h]+$/.test(w.text)) return null;
      flags += w.text.slice(1);
    }
    if (file === undefined) return null;
    const all = flags.includes('a') ? ' /a' : '';
    const target = file === null ? '' : ` "${file}"`;
    return { kind: 'run', command: flags.includes('l') ? `dir${all}${target}` : `dir /b${all}${target}` };
  }
  if (tool === 'which') return file === null || file === undefined ? null : { kind: 'run', command: `where "${file}"` };
  return null;
}

type Reader = (mode: string, args: string[], file: string | null) => string;

/** One Unix command rewritten for cmd. Null when it is written in a form this does not translate, or when it would wait on a pipe nobody writes to. */
function translateSegment(text: string, tool: string, before: string, reader: Reader | null): string | null {
  const pieces = cutSegment(text);
  if (!pieces) return null;
  const words: Word[] = [];
  const redirects: string[] = [];
  for (const p of pieces) { if (p.kind === 'word') words.push(p.word); else redirects.push(p.raw); }
  const rest = words.slice(1);
  if (rest.some((w) => !embeddable(w.text))) return null;
  const plan = planFor(tool, rest);
  if (!plan) return null;
  if (plan.kind === 'run') return [plan.command, ...redirects].join(' ');
  // reading the pipe on the left: a reader with no pipe there would wait for an end that never comes
  if (plan.file === null && before !== '|') return null;
  return reader ? [reader(plan.mode, plan.args, plan.file), ...redirects].join(' ') : null;
}

export interface HostTranslation { command: string; words: string[] }

/**
 * The cmd.exe command line that does what the Unix words in `command` meant,
 * with every other segment exactly as written. `cd /d x && grep -n "^## "
 * doc.md | tail -8` becomes `cd /d x && <keep the matching lines of the
 * file> | <keep the last 8 lines>`.
 *
 * Why run it instead of refusing (2026-12-13, audit of 243 real
 * sessions): the refusal is the largest single class of tool error there -
 * 294 of them in the sessions since 2026-11-25 - and each cost a whole turn.
 * All 294 were replayed against this: 175 are translated, 114 were never a
 * host pipeline (Unix words inside double quotes, see hostSegments) and now
 * run as written, 5 are still refused with a hint. Not one of the 294 was the
 * plain `tail -n 120 file` a first version translated: nearly all were a
 * Windows command piped into head or tail, or grep piped into tail, after a
 * `cd`. So whole segments are rewritten where they stand.
 *
 * Pure: the platform, the node binary, the console encoding and the decoder
 * module are passed in.
 */
export function posixEquivOnWindows(command: string, opts: { platform: string; node: string; label: string | null; decoder?: string | null }): HostTranslation | null {
  if (opts.platform !== 'win32') return null;
  const { texts, operators } = hostSegments(command);
  // `;` does not end a command in cmd.exe; a rewrite around one would only hide that
  if (operators.includes(';')) return null;
  const decoder = opts.decoder === undefined ? consoleDecoderUrl() : opts.decoder;
  const q = (s: string) => `"${s}"`;
  const label = opts.label ?? '';
  const reader: Reader | null = decoder && embeddable(opts.node) && embeddable(label) && embeddable(UNIX_READER)
    ? (mode, args, file) => [q(opts.node), '-e', q(UNIX_READER), '--', q(file ?? '-'), q(label), mode, ...args.map(q)].join(' ')
    : null;
  const parts: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i].trim();
    const tool = (/^([A-Za-z_][\w.-]*)/.exec(text)?.[1] ?? '').toLowerCase();
    let piece = text;
    if (UNIX_WORDS.has(tool)) {
      // Rewritten where it stands. A Unix word with no translation here - sed,
      // awk, less, or a flag this does not read - refuses the whole line:
      // nothing is half-run.
      const run = translateSegment(text, tool, operators[i - 1] ?? '', reader);
      if (!run) return null;
      piece = run;
      if (!words.includes(tool)) words.push(tool);
    }
    if (i > 0) parts.push(operators[i - 1]);
    parts.push(piece);
  }
  return words.length ? { command: parts.join(' '), words } : null;
}

/** Repeat-failure short-circuit: the same command that already failed twice
 *  is refused without executing - the model repeating it 10x burned ~700k
 *  prompt tokens in one audited session. (Module-level, session-scoped.)
 *  P2 CRITIC (Reflexion's signal amplification): on the SECOND failure the
 *  refusal isn't just "stop" - it demands a structured diagnosis first
 *  (locate-then-fix; Self-Refine: 94% of refinement failures are bad
 *  feedback - 33% wrong location, 61% wrong fix). The third attempt shorts
 *  hard. */
const failedCommands = new Map<string, number>();

const CRITIC_PROMPT = [
  'This command failed twice. Before ANY retry, write a short diagnosis in your reply:',
  '1) LOCATE the failure - re-read the exact error text; name the failing stage (binary missing? wrong flag? path? auth? environment?).',
  '2) HYPOTHESIZE the root cause in one sentence.',
  '3) Only then choose a DIFFERENT command (different flags/tool/approach) - repeating the same line will be refused.',
  'If the failure is environmental (missing tool, permission), stop and tell the user instead of retrying.',
].join(' ');

/** P2 plan verification (Self-Refine's verified lesson: 61% of refinement
 *  failures are an appropriate-looking but WRONG fix - the verifier must
 *  check the fix, not the effort). For expensive commands (full builds,
 *  device flashes, package installs) a cheap pre-flight runs BEFORE the
 *  real thing: the referenced binary must exist, the target dir must be
 *  there, flags must parse. A failing pre-flight returns in milliseconds
 *  what would otherwise burn a 3-minute build to discover. */
const EXPENSIVE_HINTS = /\b(hvigorw|hvigor|hdc|ohpm|npm|pnpm|pip|gradle)\b/i;

export async function commandPreflight(command: string, cwd: string): Promise<string | null> {
  if (!EXPENSIVE_HINTS.test(command)) return null; // cheap commands skip
  const first = command.trim().split(/\s+/)[0].replace(/["']/g, '');
  // if it's a relative script (hvigorw.bat, ./gradlew), it must exist here
  if (/^[.\\/]/.test(first) || /\.(bat|cmd|exe|ps1)$/i.test(first)) {
    try {
      await readFile(resolve(cwd, first), 'utf8');
    } catch {
      return `Preflight failed: "${first}" not found under ${cwd} - check the working directory or use an absolute path before running the full command.`;
    }
  }
  return null;
}

export const runCommandTool: Tool = {
  name: 'run_command',
  description:
    'Run a shell command (one line, cmd on Windows / sh elsewhere) with a timeout. Prefer focused commands; read output carefully before deciding next steps.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'the command line to run' },
      timeout_ms: { type: 'number', description: 'timeout in ms (default 60000, max 300000)' },
    },
    required: ['command'],
  },
  needsApproval: () => true,
  async execute(args, ctx) {
    const command = String(args.command ?? '');
    for (const d of DENY_PATTERNS) {
      if (d.re.test(command)) {
        return { output: `Refused: ${d.why}. Ask the user to run it manually if truly intended.`, isError: true };
      }
    }
    // A Unix word that has an exact meaning on cmd is run with that meaning
    // instead of costing a turn on a refusal. (An audit of 243 real sessions
    // on 2026-12-13: 294 such refusals since 2026-11-25, one wasted turn each.)
    const unix = unixPipeOnWindows(command);
    const translated = unix ? posixEquivOnWindows(command, { platform: process.platform, node: process.execPath, label: await consoleEncoding.label() }) : null;
    if (unix && !translated) return { output: unix, isError: true };
    const decoder = translated ? consoleDecoderUrl() : null;
    // a line that already failed twice is not run a third time, translated or not
    const strike = () => {
      const fails = failedCommands.get(command) ?? 0;
      return fails >= 2
        ? { output: `Refused: this exact command already failed ${fails} times this session. Change strategy (different command, different tool, or ask the user) instead of repeating it.`, isError: true }
        : null;
    };
    const attempt = async (line: string, env?: NodeJS.ProcessEnv) => {
      const fails = failedCommands.get(command) ?? 0;
      const r = await execCommand(line, args, ctx, fails, command, env);
      if (r.isError && fails === 1) {
        // second failure of this line: amplify the signal (Reflexion) - the
        // output now DEMANDS a locate-then-fix diagnosis before any act 3
        return { output: `${r.output}\n\n${CRITIC_PROMPT}`, isError: true };
      }
      return r;
    };
    if (translated) {
      const stopped = strike();
      if (stopped) return stopped;
      const r = await attempt(translated.command, decoder ? { ...process.env, HMH_CONSOLE_DECODER: decoder } : undefined);
      return {
        output: `[translated] "${command}": ${translated.words.join(', ')} ${translated.words.length > 1 ? 'are' : 'is'} not in cmd.exe. The equivalent was run instead. You may keep writing this form: it is translated every time.\n\n${r.output}`,
        isError: r.isError,
      };
    }
    const pre = await commandPreflight(command, ctx.cwd);
    if (pre) return { output: pre, isError: true };
    return strike() ?? attempt(command);
  },
};

async function execCommand(command: string, args: Record<string, unknown>, ctx: ToolContext, fails: number, key: string = command, env?: NodeJS.ProcessEnv) {
  const timeout = Math.min(Number(args.timeout_ms ?? 60_000), 300_000);
  // read as bytes, then decode: on a Windows whose console code page is not
  // UTF-8 the native tools print in that code page, and reading them as
  // UTF-8 turns every non-ASCII character into a replacement character
  // (audit of 2026-12-13: 907 unreadable outputs in 179 sessions)
  const encoding = await consoleEncoding.label();
  const read = (bytes: Uint8Array | string | null | undefined): string => (bytes == null || bytes === '' ? '' : decodeConsoleOutput(bytes as Uint8Array, encoding));
  try {
    const { stdout, stderr } = (await execCb(command, {
      cwd: ctx.cwd,
      timeout,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'buffer',
      ...(env ? { env } : {}),
    })) as unknown as { stdout?: Uint8Array; stderr?: Uint8Array };
    const err = read(stderr);
    const out = read(stdout) + (err ? `\n[stderr]\n${err}` : '');
    failedCommands.delete(key);
    return { output: (out.trim() || '(no output)').slice(0, 60_000) };
  } catch (err: unknown) {
    failedCommands.set(key, fails + 1);
    const e = err as { stdout?: Uint8Array; stderr?: Uint8Array; message?: string; code?: number | string; killed?: boolean };
    // a rewritten line is reported by its exit code: exec's message would repeat the whole line, reader included (grep exits 1 on no match, as on Unix)
    const why = env ? (e.code === undefined ? '(exit code unknown)' : `(exit code ${e.code})`) : e.message;
    const parts = [read(e.stdout), read(e.stderr), e.killed ? '(timed out)' : null, why].filter(Boolean).join('\n');
    return { output: parts.slice(0, 60_000), isError: true };
  }
}

/** A search engine that needs no key: where to ask, and how to read the answer. */
export interface SearchEngine {
  name: string;
  /** the request prefix - the encoded query is appended */
  endpoint: string;
  parse: (html: string, n: number) => string[];
}

const BROWSER_HEADERS = {
  // a desktop browser: anything else gets a mobile or stripped layout
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.8,zh-CN;q=0.6',
};

const decodeEntities = (t: string): string => t
  .replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&ensp;|&nbsp;|&#0183;/g, ' ').replace(/&#\d+;/g, '')
  .trim();

/** DuckDuckGo's HTML endpoint: `result__a` links, each followed by a `result__snippet`. */
export function parseDuckDuckGo(html: string, n: number): string[] {
  const out: string[] = [];
  const re = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < n) {
    let url = m[1];
    const uddg = /uddg=([^&]+)/.exec(url);
    if (uddg) { try { url = decodeURIComponent(uddg[1]); } catch { /* keep raw */ } }
    out.push(`${out.length + 1}. ${decodeEntities(m[2])} | ${url} | ${decodeEntities(m[3]).slice(0, 200)}`);
  }
  return out;
}

/** A Bing result link is the page itself, or a click-tracking redirect whose
 *  `u=a1<base64url>` parameter carries the real address. */
function bingDirectUrl(href: string): string {
  const m = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(href);
  if (!m) return href;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8');
  } catch { return href; }
}

/** Bing's result page: one `<li class="b_algo">` per result. Inside a result
 *  the title is the first `<h2><a href>`, the snippet a `<p class="b_lineclamp…">`
 *  (or `b_paractl`). Results are split first and parsed one by one, so a result
 *  without a snippet can never borrow the next result's. */
export function parseBing(html: string, n: number): string[] {
  const out: string[] = [];
  for (const chunk of html.split('<li class="b_algo"').slice(1)) {
    if (out.length >= n) break;
    const title = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(chunk);
    if (!title) continue;
    const snippet = /<p class="(?:b_lineclamp|b_paractl)[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(chunk);
    const text = decodeEntities(title[2]);
    if (!text) continue;
    // the attribute is HTML-escaped on the real page (&amp;u=…): unescape before reading it
    const href = title[1].replace(/&amp;/g, '&');
    out.push(`${out.length + 1}. ${text} | ${bingDirectUrl(href)} | ${snippet ? decodeEntities(snippet[1]).slice(0, 200) : ''}`.replace(/ \| $/, ''));
  }
  return out;
}

/** Keyless engines, tried in order. Bing is the fallback because DuckDuckGo
 *  is unreachable from a large part of the world: on the machine this was
 *  written on (China) every single `web_search` failed - 0 of 23 - and the
 *  self-evolution layer learned to block the tool for it (2026-11-26). */
export const DEFAULT_SEARCH_ENGINES: SearchEngine[] = [
  { name: 'DuckDuckGo', endpoint: 'https://html.duckduckgo.com/html/?q=', parse: parseDuckDuckGo },
  { name: 'Bing', endpoint: 'https://www.bing.com/search?q=', parse: parseBing },
];

const ENGINE_DOWN_MS = 10 * 60_000;
const engineStateFile = (home: string): string => join(home, 'search-engines.json');

/** Which engines are known to be unreachable from this machine, and until
 *  when. Remembered across processes: without it every task would first sit
 *  out the DuckDuckGo timeout before falling back to Bing. */
export function readEngineState(home?: string): Record<string, number> {
  if (!home) return {};
  try {
    const parsed = JSON.parse(readFileSync(engineStateFile(home), 'utf8')) as { down?: Record<string, number> };
    return parsed.down ?? {};
  } catch { return {}; }
}

function markEngineDown(home: string | undefined, name: string, down: Record<string, number>): void {
  down[name] = Date.now() + ENGINE_DOWN_MS;
  if (!home) return;
  try { writeFileSync(engineStateFile(home), JSON.stringify({ down }), 'utf8'); } catch { /* the breaker stays in memory */ }
}

/** `web_search` over a list of engines (the default list, or one a test points at its own server). */
export function createWebSearchTool(engines: SearchEngine[], opts: { timeoutMs?: number } = {}): Tool {
  // 8 s: a reachable engine answers in 1-3 s; an unreachable one (blocked
  // regionally) holds the connection until the limit, and that wait is what
  // the first search of every process pays before the fallback
  const timeoutMs = opts.timeoutMs ?? 8_000;
  return {
    name: 'web_search',
    description:
      'Search the web (no key). Returns top results as: title | url | snippet. Use for current events, docs, versions - anything not knowable offline.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'search query' },
        count: { type: 'number', description: 'max results (default 6, max 10)' },
      },
      required: ['query'],
    },
    async execute(args, ctx) {
      const q = String(args.query ?? '').trim();
      if (!q) return { output: 'query required', isError: true };
      const n = Math.min(Math.max(Number(args.count ?? 6), 1), 10);
      const down = readEngineState(ctx?.home);
      const failures: string[] = [];
      let anyAnswered = false;
      for (const engine of engines) {
        if ((down[engine.name] ?? 0) > Date.now()) {
          failures.push(`${engine.name}: unreachable earlier`);
          continue;
        }
        try {
          const res = await outboundFetch(engine.endpoint + encodeURIComponent(q), { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
          if (!res.ok) {
            failures.push(`${engine.name}: HTTP ${res.status}`);
            // only the engine's own trouble opens the breaker; a 4xx is about this request
            if (res.status >= 500 || res.status === 429) markEngineDown(ctx?.home, engine.name, down);
            continue;
          }
          anyAnswered = true;
          const results = engine.parse(await res.text(), n);
          if (results.length > 0) {
            if (down[engine.name]) { delete down[engine.name]; markEngineStateCleared(ctx?.home, down); }
            return { output: results.join('\n') };
          }
          failures.push(`${engine.name}: no results`);
        } catch (err) {
          failures.push(`${engine.name}: ${describeFetchError(err).slice(0, 120)}`);
          markEngineDown(ctx?.home, engine.name, down);
        }
      }
      // every engine that answered found nothing: that is about the query, not the network
      if (anyAnswered && !failures.some((f) => !f.endsWith('no results'))) return { output: 'no results (try a different query)' };
      return { output: 'search failed: ' + failures.join('; '), isError: true };
    },
  };
}

function markEngineStateCleared(home: string | undefined, down: Record<string, number>): void {
  if (!home) return;
  try { writeFileSync(engineStateFile(home), JSON.stringify({ down }), 'utf8'); } catch { /* best effort */ }
}

export const webSearchTool: Tool = createWebSearchTool(DEFAULT_SEARCH_ENGINES);

/** What a failed fetch failed ON (2026-11-26). Node's fetch reports every
 *  network-level failure as the same line - "TypeError: fetch failed" - and
 *  hides the reason in `cause`. Of 19 web_fetch failures on record, 11 said
 *  exactly that: sites this network reaches only through a proxy (the cause
 *  was ECONNRESET), so the model could not tell an unreachable host from a
 *  slow one and retried the same URL. The shapes below are the ones Node
 *  actually produces: cause `{ code: 'ECONNREFUSED', message: 'connect
 *  ECONNREFUSED 127.0.0.1:52858' }`, `'ENOTFOUND'` / `'getaddrinfo ENOTFOUND
 *  <host>'`, `'ECONNRESET'` / `'read ECONNRESET'`, and undici's own
 *  `UND_ERR_CONNECT_TIMEOUT` / `ConnectTimeoutError`. */
export function describeFetchError(err: unknown): string {
  const reasons: string[] = [];
  for (let e = err, i = 0; e != null && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    const { name, code } = e as { name?: unknown; code?: unknown };
    const message = String((e as { message?: unknown }).message ?? '').replace(/\s+/g, ' ').trim();
    // the wrapper's "fetch failed" only says that it failed - the cause says why
    if (!message || message === 'fetch failed') continue;
    const reason = typeof code === 'string' ? `${code} ${message}` : typeof name === 'string' ? `${name}: ${message}` : message;
    if (!reasons.includes(reason)) reasons.push(reason);
  }
  const detail = (reasons.length ? reasons : [String(err)]).join(' <- ').slice(0, 200);
  const all = detail.toLowerCase();
  const meaning = /enotfound|eai_again|getaddrinfo/.test(all) ? 'host name not resolved from this network'
    : /timeout|timed out|aborted|und_err_connect|und_err_headers|und_err_body/.test(all) ? 'no answer within the time limit from this network'
    : /cert|tls|ssl/.test(all) ? 'TLS or certificate problem'
    : /econnrefused|econnreset|epipe|ehostunreachable|enetunreachable|econnaborted/.test(all) ? 'connection refused or reset'
    : '';
  return 'fetch failed: ' + detail + (meaning ? ' (' + meaning + ' - a proxy or a mirror may be needed from this machine)' : '');
}

/** Fetch a URL and return readable text (tags stripped, entities decoded,
 *  size-bounded). Pairs with web_search: search finds, fetch reads. */
export const webFetchTool: Tool = {
  name: 'web_fetch',
  description:
    'Fetch a web page and return its readable text (HTML stripped, entities decoded, bounded to ~12k chars). Use after web_search to read a result, or for any docs page / raw file URL.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'http(s) URL' },
      maxChars: { type: 'number', description: 'bound (default 12000, max 40000)' },
    },
    required: ['url'],
  },
  async execute(args) {
    const url = String(args.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) return { output: 'only http(s) URLs are supported', isError: true };
    const max = Math.min(Math.max(Number(args.maxChars ?? 12_000), 500), 40_000);
    // through the machine's proxy when one is configured (proxy-fetch.ts): a
    // network that reaches a site only through a proxy used to read "fetch failed"
    try {
      const res = await outboundFetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'text/html,application/json,text/plain,*/*' },
        signal: AbortSignal.timeout(20_000),
        redirect: 'follow',
      });
      if (!res.ok) return { output: 'fetch: HTTP ' + res.status, isError: true };
      const ct = String(res.headers.get('content-type') ?? '');
      const body = await res.text();
      if (ct.includes('json')) return { output: body.slice(0, max) };
      let text = body
        .replace(/[\s\S]*?<body[^>]*>/i, '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
      const ents: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&nbsp;': ' ' };
      text = text.replace(/&(amp|lt|gt|quot|#x27|#39|nbsp);/g, (m) => ents[m] ?? m);
      text = text.replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
      return { output: text.slice(0, max) + (text.length > max ? '\n...[truncated at ' + max + ' chars]' : '') };
    } catch (err) {
      return { output: describeFetchError(err), isError: true };
    }
  },
};

/** Desktop automation, step 1 (first-class): screenshot the primary display
 *  to a PNG and hand the path back - the agent then reads it with see_image
 *  (vision chain). Windows via PowerShell System.Drawing; other platforms
 *  report the gap honestly instead of failing silently. */
export const desktopScreenshotTool: Tool = {
  name: 'desktop_screenshot',
  description:
    'Screenshot the primary display to a PNG file and return its path. Immediately follow with see_image on that path to actually look at it. Use for: checking a GUI app state, reading dialogs/errors, verifying what a desktop automation step did.',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  needsApproval: () => true,
  async execute(_args, ctx) {
    if (process.platform !== 'win32') {
      return { output: 'desktop_screenshot currently supports Windows only (PowerShell + System.Drawing)', isError: true };
    }
    const out = join(ctx.home, 'tmp', 'shot-' + Date.now() + '.png');
    await import('node:fs/promises').then((f) => f.mkdir(join(ctx.home, 'tmp'), { recursive: true }));
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '$b = New-Object System.Drawing.Bitmap([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width, [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height)',
      '$g = [System.Drawing.Graphics]::FromImage($b)',
      '$g.CopyFromScreen(0, 0, 0, 0, $b.Size)',
      "$b.Save('OUTPATH', [System.Drawing.Imaging.ImageFormat]::Png)",
      '$g.Dispose(); $b.Dispose()',
    ].join('; ').replace(/OUTPATH/g, out.replace(/\\/g, '\\\\').replace(/'/g, "''"));
    try {
      const { execFile } = await import('node:child_process');
      const { promisify: prom } = await import('node:util');
      await prom(execFile)('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 20_000, windowsHide: true });
      return { output: 'screenshot saved: ' + out + ' - now call see_image with this path' };
    } catch (err) {
      return { output: 'screenshot failed: ' + String(err).slice(0, 200), isError: true };
    }
  },
};

/** Desktop automation steps 2-3: click and type. PowerShell + Win32 for
 *  mouse (SetCursorPos + mouse_event), SendKeys for keyboard. Pair with
 *  desktop_screenshot + see_image: look → act → verify. */
export const desktopClickTool: Tool = {
  name: 'desktop_click',
  description:
    'Click the mouse at screen coordinates (left click). ALWAYS desktop_screenshot + see_image FIRST to find the right coordinates, then click, then screenshot again to verify. Coordinates are pixels from top-left of the primary display.',
  parameters: {
    type: 'object',
    properties: {
      x: { type: 'number', description: 'X pixel coordinate' },
      y: { type: 'number', description: 'Y pixel coordinate' },
    },
    required: ['x', 'y'],
  },
  needsApproval: () => true,
  async execute(args) {
    if (process.platform !== 'win32') return { output: 'desktop_click supports Windows only', isError: true };
    const x = Math.round(Number(args.x));
    const y = Math.round(Number(args.y));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { output: 'x/y must be numbers', isError: true };
    const ps = [
      // no here-strings (they break in -Command inline mode); use a single C# line
      "Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);' -Name Win32M -Namespace W",
      '[W.Win32M]::SetCursorPos(XVAL, YVAL)',
      'Start-Sleep -Milliseconds 80',
      '[W.Win32M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)',
      'Start-Sleep -Milliseconds 30',
      '[W.Win32M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)',
    ].join('; ').replace(/XVAL/g, String(x)).replace(/YVAL/g, String(y));
    try {
      const { execFile } = await import('node:child_process');
      const { promisify: prom } = await import('node:util');
      const r = await prom(execFile)('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 10_000, windowsHide: true });
      return { output: 'clicked at ' + x + ',' + y + ' - now screenshot to verify' };
    } catch (err) {
      return { output: 'click failed: ' + String(err).slice(0, 200), isError: true };
    }
  },
};

export const desktopTypeTool: Tool = {
  name: 'desktop_type',
  description:
    'Type text (or a key combo like ENTER, TAB, ^a, {F5}) into the focused window. Use after desktop_click to focus a field. Standard SendKeys syntax.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'text to type, or SendKeys combo (ENTER, TAB, ESC, ^a, +{TAB}, {DOWN})' },
    },
    required: ['text'],
  },
  needsApproval: () => true,
  async execute(args) {
    if (process.platform !== 'win32') return { output: 'desktop_type supports Windows only', isError: true };
    const text = String(args.text ?? '');
    if (!text) return { output: 'text required', isError: true };
    const safe = text.replace(/'/g, "''").replace(/"/g, String.fromCharCode(34));
    const ps = [
      '$ws = New-Object -ComObject WScript.Shell',
      'Start-Sleep -Milliseconds 50',
      "$ws.SendKeys('TEXTVAL')",
      '"typed"',
    ].join('; ').replace(/TEXTVAL/g, safe);
    try {
      const { execFile } = await import('node:child_process');
      const { promisify: prom } = await import('node:util');
      await prom(execFile)('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 10_000, windowsHide: true });
      return { output: 'typed: ' + text.slice(0, 40) };
    } catch (err) {
      return { output: 'type failed: ' + String(err).slice(0, 200), isError: true };
    }
  },
};

/** Browser automation, first-class entry point: open a URL in the user's
 *  default browser (visible window), then drive it with the desktop triad:
 *  desktop_screenshot + see_image to LOOK, desktop_click/desktop_type to
 *  ACT, desktop_screenshot again to VERIFY. This sees-plan-act loop works
 *  with any browser and any page (full JS rendering, login states, CAPTCHAs
 *  - everything a real user sees). Headless alternatives (--dump-dom etc)
 *  are unreliable on Windows; the visible browser is the honest primitive.
 */
export const browserOpenTool: Tool = {
  name: 'browser_open',
  description:
    'Open a URL in the user\'s default browser (visible). Then use desktop_screenshot + see_image to see the page, desktop_click/desktop_type to interact. Full workflow: browser_open → desktop_screenshot → see_image (find elements) → desktop_click (click) → desktop_screenshot (verify). When running inside a host browser (BrowserOS ACP), this navigates the host\'s active tab instead of opening a new OS window — pair it with browser_snapshot/browser_read.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'http(s) URL to open' },
    },
    required: ['url'],
  },
  needsApproval: () => true,
  async execute(args) {
    const url = String(args.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) return { output: 'only http(s) URLs', isError: true };
    // Under a host browser (acp-serve/BrowserOS): opening the OS default
    // browser pops a SECOND window per call — the exact bug users see as
    // "a new browser window on every message". Navigate the host's active
    // tab instead; the browser_* family reads/verifies from there.
    const attachPort = Number(process.env.HMH_BROWSER_ATTACH ?? 0);
    if (Number.isInteger(attachPort) && attachPort > 0) {
      try {
        const { CdpBrowser } = await import('@hmharness/browser');
        const c = new CdpBrowser({ port: attachPort });
        if (await c.up()) {
          const tabs = (await c.tabs()).filter((t) => !t.url.startsWith('chrome-extension://'));
          const page = tabs.find((t) => !t.url.startsWith('about:')) ?? tabs[0];
          const tid = page?.targetId ?? (await c.openTab('about:blank'));
          await c.navigate(tid, url);
          const title = String(await c.evaluate(tid, 'document.title').catch(() => ''));
          return { output: `navigated the host browser to ${url} (title: ${title || 'loading'}) — use browser_snapshot/browser_read to see the page` };
        }
      } catch { /* fall through to the default-browser path if attach fails */ }
    }
    try {
      if (process.platform === 'win32') {
        const { execFile } = await import('node:child_process');
        const { promisify: prom } = await import('node:util');
        await prom(execFile)('cmd.exe', ['/c', 'start', '', url], { timeout: 8000, windowsHide: true });
      } else if (process.platform === 'darwin') {
        const { execFile } = await import('node:child_process');
        const { promisify: prom } = await import('node:util');
        await prom(execFile)('open', [url], { timeout: 8000 });
      } else {
        const { execFile } = await import('node:child_process');
        const { promisify: prom } = await import('node:util');
        await prom(execFile)('xdg-open', [url], { timeout: 8000 });
      }
      return { output: 'opened ' + url + ' in the default browser. Wait ~2s for load, then desktop_screenshot + see_image to see the page.' };
    } catch (err) {
      return { output: 'open failed: ' + String(err).slice(0, 160), isError: true };
    }
  },
};

/** Remote command execution over SSH (zero-dep: OpenSSH binary).
 *  Hosts come from config sshHosts (name/host/user/port/keyPath); secrets
 *  never leave HMH_HOME. Read-only commands skip the approval card,
 *  everything else is gated. */
export interface SshHost {
  name: string;
  host: string;
  user: string;
  port?: number;
  /** private-key path; defaults to the agent's own key resolution (its configured key store) */
  keyPath?: string;
}

export const sshRunTool: Tool = {
  name: 'ssh_run',
  description:
    'Run a command on a remote host over SSH. Hosts must be configured under sshHosts in config.json (name/host/user/port/keyPath). Read-only probes (ls/cat/ps/grep/free/df/uptime/systemctl status) run without the approval card; anything else is approval-gated. Use for server ops, remote checks, deployments.',
  parameters: {
    type: 'object',
    properties: {
      host: { type: 'string', description: 'host name from config sshHosts' },
      command: { type: 'string', description: 'shell command to run remotely' },
      timeout_ms: { type: 'number', description: 'timeout in ms (default 20000, max 120000)' },
    },
    required: ['host', 'command'],
  },
  needsApproval(args) {
    // shared fast path (kernel shellgate): a BARE read-only probe runs without
    // the card; everything else - substitution, redirects, find -exec,
    // date -s, unknown verbs - asks. The old local regex ended in an empty
    // alternation (`|>||`) which matched the empty string, so EVERY command
    // tripped the card and the documented probe fast path was dead code.
    return !isBareProbe(String(args.command ?? ''));
  },
  async execute(args) {
    const cfg = await loadConfig();
    const hosts = (cfg as { sshHosts?: Record<string, SshHost> }).sshHosts ?? {};
    const h = hosts[String(args.host ?? '')];
    if (!h) return { output: 'unknown host. configured: ' + (Object.keys(hosts).join(', ') || '(none)'), isError: true };
    const command = String(args.command ?? '');
    if (!command.trim()) return { output: 'command required', isError: true };
    const timeout = Math.min(Number(args.timeout_ms ?? 20_000), 120_000);
    const sshArgs = [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=8',
      '-o', 'StrictHostKeyChecking=accept-new',
      ...(h.keyPath ? ['-i', h.keyPath] : []),
      '-p', String(h.port ?? 22),
      (h.user ? h.user + '@' : '') + h.host,
      command,
    ];
    try {
      const { execFile } = await import('node:child_process');
      const { promisify: prom } = await import('node:util');
      const r = await prom(execFile)('ssh', sshArgs, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      const out = ((r.stdout || '') + (r.stderr ? '\n[stderr]\n' + r.stderr : '')).trim();
      return { output: (out || '(no output)').slice(0, 30_000) };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
      const parts = [e.stdout, e.stderr, e.killed ? '(timed out)' : e.message];
      return { output: parts.filter(Boolean).join('\n').slice(0, 400), isError: true };
    }
  },
};

export const rememberTool: Tool = {
  name: 'remember',
  description:
    'Persist a note to long-term memory (survives restarts, loaded into future sessions). Use for user preferences, project facts, and hard-won lessons - not transient details. Inside a registered workspace the note belongs to that project and is delivered there only, unless scope is "global".',
  parameters: {
    type: 'object',
    properties: {
      note: { type: 'string', description: 'the fact/lesson to remember, one line preferred' },
      scope: {
        type: 'string',
        enum: ['workspace', 'global'],
        description: 'workspace (the default inside a registered workspace): delivered in this project only. global: delivered in every project - only for what holds on the whole machine (a tool\'s quirk, a network fact), never for a project\'s own facts, names or paths. Outside every workspace a note is global either way.',
      },
    },
    required: ['note'],
  },
  async execute(args, ctx) {
    try {
      const { appendMemory, workspaceForCwd } = await import('@hmharness/evolution');
      const home = ctx?.home ?? homeDir();
      const ws = await workspaceForCwd(home, ctx?.cwd ?? process.cwd());
      // "global" is the model's own call, made in the open - it is in the transcript - and the only way a note written inside a workspace reaches the others (scope.ts)
      const global = args.scope === 'global';
      await appendMemory(home, String(args.note ?? ''), ws && !global ? ws : null);
      if (!ws) return { output: 'remembered.' };
      return { output: global ? `remembered (global, as asked - written from workspace ${ws}).` : `remembered (workspace: ${ws}).` };
    } catch (err) {
      return { output: String(err), isError: true };
    }
  },
};

export const seeImageTool: Tool = {
  name: 'see_image',
  description:
    'Look at an image file (png/jpg/webp) with the configured vision model and answer a question about it, or describe it. Use for UI screenshots, rendered pages, photos of device screens - anything visual. Requires a vision provider in config.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'image file path (absolute or relative to cwd)' },
      question: { type: 'string', description: 'what to answer about the image (default: describe it)' },
    },
    required: ['path'],
  },
  async execute(args, ctx) {
    const cfg = await loadConfig();
    const hasVision = Boolean(cfg.vision || (cfg.routing?.vision && cfg.providers?.[cfg.routing.vision]));
    if (!hasVision) {
      return {
        output: 'No vision provider configured. Add a "vision" block or providers+routing.vision to HMH_HOME/config.json.',
        isError: true,
      };
    }
    const p = safePath(String(args.path ?? ''), ctx.cwd);
    let data: Buffer;
    try {
      data = await readFile(p);
    } catch (err) {
      return { output: String(err), isError: true };
    }
    if (data.length > 6 * 1024 * 1024) {
      return { output: `Image too large (${(data.length / 1024 / 1024).toFixed(1)} MB, max 6 MB).`, isError: true };
    }
    const mime = /\.(jpg|jpeg)$/i.test(p) ? 'image/jpeg' : /\.webp$/i.test(p) ? 'image/webp' : 'image/png';
    const url = `data:${mime};base64,${data.toString('base64')}`;
    const question = String(args.question ?? 'Describe this image precisely and concisely.');
    // chain: routing.vision provider -> `vision` block -> visionFallbacks,
    // with text-only providers (supportsVision: false) filtered out
    const chain: ProviderConfig[] = visionProviderChain(cfg);
    const errors: string[] = [];
    for (const provider of chain) {
      try {
        const answer = await chatVision(provider, question, url);
        // a blind provider answers HTTP 200 with a refusal - not an answer
        if (isVisionRefusal(answer)) {
          errors.push(`${provider.model}: cannot see images (replied "${answer.trim().slice(0, 60)}")`);
          continue;
        }
        return { output: `[${p}]\n${answer}` };
      } catch (err) {
        errors.push(`${provider.model}: ${String(err).slice(0, 120)}`);
      }
    }
    return {
      output: `no vision provider could see the image (${chain.length} tried):\n${errors.join('\n')}`,
      isError: true,
    };
  },
};

export const baseTools: Tool[] = [
  readFileTool, editFileTool, writeFileTool, listDirTool, runCommandTool, rememberTool, seeImageTool,
  webSearchTool, webFetchTool, browserOpenTool, desktopScreenshotTool, desktopClickTool, desktopTypeTool, sshRunTool,
  cognitiveQueryTool, rlmWorkspaceTool,
];
