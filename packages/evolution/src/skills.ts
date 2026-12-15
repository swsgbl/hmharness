/**
 * @hmharness/evolution - skills
 * The skill library with a three-state lifecycle:
 *   skills/draft/<name>/    drafted by the evolution loop, never injected
 *   skills/canary/<name>/   passed the bench gate; injected into a sample of sessions
 *   skills/active/<name>/   promoted skills, injected into the system prompt
 *   skills/archive/<ts>_<name>/  snapshots taken before each promotion
 *   skills/archive/rejected-<ts>_<name>/  versions a gate took back out of a slot
 * Root-level skills/<name>/ from Phase 0 still counts as active (compat).
 * Promotion is move-based and each promote snapshots the incumbent so a
 * bench regression can roll back - the DGM/GDPevo lesson: no promotion
 * without a gate, no gate without a rollback path. The rollback path has to
 * reach the slot the promotion went to, or the gate's "no" changes nothing.
 */
import { access, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EVERYWHERE, parseSkillScope, withSkillScope, type Scope } from './scope.ts';

const execCb = promisify(execFile);

export type SkillState = 'draft' | 'canary' | 'active' | 'archived';

export interface SkillEntry {
  name: string;
  description: string;
  file: string;
  state: SkillState;
  /** Where the skill may be offered, from `scope:` in its front matter: nowhere named, and it holds everywhere (scope.ts). */
  scope: Scope;
}

/** Skills the user pinned: evolution never moves, merges or decays them.
 *  Marked by a .pin file next to SKILL.md (cheap, visible, git-friendly). */
export async function pinSkill(home: string, name: string): Promise<boolean> {
  for (const dir of [join(home, 'skills', 'active', sanitize(name)), join(home, 'skills', sanitize(name)), join(home, 'skills', 'canary', sanitize(name))]) {
    try {
      await writeFile(join(dir, '.pin'), String(new Date().toISOString()), 'utf8');
      return true;
    } catch { /* try next location */ }
  }
  return false;
}

/** Remove the pin, wherever it is. False when the skill carries none: a
 *  location without a pin is not a success. (With `force` the first location
 *  answered for the rest, and a canary or legacy skill could never be
 *  unpinned.) */
export async function unpinSkill(home: string, name: string): Promise<boolean> {
  for (const dir of [join(home, 'skills', 'active', sanitize(name)), join(home, 'skills', sanitize(name)), join(home, 'skills', 'canary', sanitize(name))]) {
    try {
      await rm(join(dir, '.pin'));
      return true;
    } catch { /* no pin here: try the next location */ }
  }
  return false;
}

export async function isPinned(file: string): Promise<boolean> {
  try {
    await readFile(join(dirname(file), '.pin'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function dirname(p: string): string {
  const m = /^(.*)[\\/][^\\/]+$/.exec(p);
  return m?.[1] ?? p;
}

/**
 * Install skills from a git URL or a local directory (`hmh skills add <src>`).
 * Handles the three common repo layouts: SKILL.md at the root (single skill),
 * skills/<name>/SKILL.md (multi-skill pack, e.g. greensock/gsap-skills), and
 * <name>/SKILL.md one level down. Existing skill names are never overwritten.
 */
export async function installSkills(src: string, home: string): Promise<{ installed: string[]; skipped: string[] }> {
  let rootDir: string;
  let tmpDir: string | null = null;
  const isUrl = /^https?:\/\/|git@/.test(src);
  if (isUrl) {
    tmpDir = join(tmpdir(), `hmh-skill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    await execCb('git', ['clone', '--depth', '1', src, tmpDir], { timeout: 120_000, windowsHide: true });
    rootDir = tmpDir;
  } else {
    rootDir = src;
  }
  try {
    // locate SKILL.md directories
    const found: Array<{ name: string; dir: string }> = [];
    if (await exists(join(rootDir, 'SKILL.md'))) {
      found.push({ name: basename(rootDir), dir: rootDir });
    }
    for (const sub of ['skills', '.claude/skills', '.agents/skills']) {
      const packDir = join(rootDir, sub);
      for (const d of await dirs(packDir)) {
        if (await exists(join(d.path, 'SKILL.md'))) found.push({ name: d.name, dir: d.path });
      }
    }
    if (!found.length) {
      for (const d of await dirs(rootDir)) {
        if (['.git', 'node_modules', '.github', 'examples', 'assets'].includes(d.name)) continue;
        if (await exists(join(d.path, 'SKILL.md'))) found.push({ name: d.name, dir: d.path });
      }
    }
    const installed: string[] = [];
    const skipped: string[] = [];
    const dest = join(home, 'skills');
    await mkdir(dest, { recursive: true });
    const taken = new Set((await readdir(dest, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name));
    for (const f of found) {
      const name = f.name.replace(/[^a-zA-Z0-9-]/g, '-').toLowerCase();
      if (taken.has(name) || (await listSkills(home)).some((s) => s.name === name)) { skipped.push(name); continue; }
      await cp(f.dir, join(dest, name), { recursive: true });
      taken.add(name);
      installed.push(name);
    }
    return { installed, skipped };
  } finally {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function exists(p: string): Promise<boolean> {
  try { await readFile(p, 'utf8'); return true; } catch { return false; }
}
async function dirs(p: string): Promise<Array<{ name: string; path: string }>> {
  try {
    return (await readdir(p, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, path: join(p, d.name) }));
  } catch { return []; }
}
function basename(p: string): string {
  const m = /[\\/]?([^\\/]+)[\\/]?$/.exec(p.replace(/[\\/]+$/, ''));
  return m?.[1] ?? 'skill';
}

export async function listSkills(home: string): Promise<SkillEntry[]> {
  const root = join(home, 'skills');
  // Phase 0 layout: skills/<name>/SKILL.md directly under root (excluding lifecycle dirs)
  const legacy = await scan(join(root), ['draft', 'active', 'canary', 'archive'], 'active');
  const active = await scan(join(root, 'active'), [], 'active');
  return [...legacy, ...active].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listDrafts(home: string): Promise<SkillEntry[]> {
  return scan(join(home, 'skills', 'draft'), [], 'draft');
}

/** Canary-state skills: promoted through the bench gates but still under
 *  impact evaluation - injected into a sample of sessions, watermarked. */
export async function listCanary(home: string): Promise<SkillEntry[]> {
  return scan(join(home, 'skills', 'canary'), [], 'canary');
}

async function scan(dir: string, exclude: string[], state: SkillState): Promise<SkillEntry[]> {
  let dirs;
  try {
    dirs = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !exclude.includes(d.name));
  } catch {
    return [];
  }
  const entries: SkillEntry[] = [];
  for (const d of dirs) {
    const file = join(dir, d.name, 'SKILL.md');
    try {
      const text = await readFile(file, 'utf8');
      entries.push({ name: d.name, description: parseDescription(text), file, state, scope: parseSkillScope(text) });
    } catch {
      /* directory without SKILL.md - not a skill */
    }
  }
  return entries;
}

/** Sub-folder of the skills root a SKILL.md lives in, or '' for the top-level
 *  layout: skills\<name>\SKILL.md → '', skills\active\<name>\SKILL.md → 'active'.
 *  Derived from the file path: top-level and active/ entries both carry
 *  state 'active', so the state alone cannot tell the model where to read. */
function folderTag(file: string): string {
  const norm = file.replace(/\\/g, '/');
  const i = norm.lastIndexOf('/skills/');
  if (i < 0) return '';
  const parts = norm.slice(i + '/skills/'.length).split('/');
  return parts.length > 2 ? parts[0] : '';
}

/** One line per skill. The line carries the skill's sub-folder as a short tag
 *  (`- name [canary]: description`); the system prompt supplies the
 *  "tag → path" legend under the real HMH_HOME. Before 2026-11-25 the line had
 *  no location at all: SKILL.md files sit in three different folders and the
 *  model had to guess — in the session history it read a skill body in 1.9% of
 *  the sessions that had skills injected (23 of 77 reads failed on the path). */
export function skillsToPrompt(entries: SkillEntry[]): string {
  if (entries.length === 0) return '';
  return entries.map((s) => {
    const tag = folderTag(s.file);
    return `- ${s.name}${tag ? ` [${tag}]` : ''}: ${s.description || '(no description)'}`;
  }).join('\n');
}

/** The directory a candidate's draft is written to. */
export const draftDir = (home: string, name: string): string => join(home, 'skills', 'draft', sanitize(name));

/** Write (or overwrite) a draft; drafts are cheap and reversible by deletion.
 *  A draft that belongs to one workspace says so in its front matter: where a
 *  skill may go follows from what it was learned of (scope.ts), and is not
 *  the model's to say - a scope the text names already is replaced. */
export async function writeDraft(home: string, name: string, skillMd: string, scope: Scope = EVERYWHERE): Promise<string> {
  const dir = draftDir(home, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  await writeFile(file, withSkillScope(skillMd, scope), 'utf8');
  return file;
}

const TARGET_FILE = 'target.json';

/** The failure mode a skill was proposed for (plan principle 15: a proposal
 *  names what it means to fix, and its impact is measured on that). Kept
 *  beside the SKILL.md, so it travels with the skill from draft to canary to
 *  active. Written for a draft; a skill that names nothing has no file. */
export async function writeSkillTarget(home: string, name: string, failureMode: string): Promise<void> {
  const dir = draftDir(home, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, TARGET_FILE), JSON.stringify({ failureMode, since: new Date().toISOString() }) + '\n', 'utf8');
}

/** The failure mode `entry` was proposed for, or null. A file that is not
 *  there, does not parse, or names nothing is null. */
export async function skillTarget(entry: SkillEntry): Promise<string | null> {
  try {
    const v = JSON.parse(await readFile(join(entry.file, '..', TARGET_FILE), 'utf8')) as { failureMode?: unknown };
    return typeof v.failureMode === 'string' && v.failureMode ? v.failureMode : null;
  } catch {
    return null;
  }
}

/** The day a skill was seated in the canary slot - `since` in its target
 *  file - in milliseconds; null when no day is kept there. Its trial is
 *  counted from this day (trial.ts). */
export async function skillSeatedAt(entry: SkillEntry): Promise<number | null> {
  try {
    const since = (JSON.parse(await readFile(join(entry.file, '..', TARGET_FILE), 'utf8')) as { since?: unknown }).since;
    const at = typeof since === 'string' ? Date.parse(since) : NaN;
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** A skill seated in the canary slot is seated today, whatever day its draft
 *  was written: a name seated again as a new version does not inherit the
 *  records or the looks of the one before it. */
async function seatedToday(dir: string): Promise<void> {
  try {
    const v = JSON.parse(await readFile(join(dir, TARGET_FILE), 'utf8')) as { failureMode?: unknown };
    if (typeof v.failureMode !== 'string' || !v.failureMode) return;
    await writeFile(join(dir, TARGET_FILE), JSON.stringify({ failureMode: v.failureMode, since: new Date().toISOString() }) + '\n', 'utf8');
  } catch { /* names no failure mode: nothing to write */ }
}

/** The canary that holds the slot for a failure mode, other than `name`
 *  itself, or null when the slot is free. Canaries are injected into a
 *  session as one block (runner.ts), so two skills named for the same mode
 *  would share one exposed group and one control: the impact loop could not
 *  tell their effects apart and would give both the same verdict. One slot a
 *  mode. A canary of the candidate's own name is its earlier version, not an
 *  occupant - promoting replaces it. A canary that names no mode holds no
 *  slot: nothing measures it, so nothing can tell when it should leave. */
export async function slotHolder(home: string, failureMode: string, name: string): Promise<string | null> {
  for (const canary of await listCanary(home)) {
    if (canary.name === name) continue;
    if ((await skillTarget(canary)) === failureMode) return canary.name;
  }
  return null;
}

/**
 * Promote a draft. Default target is `canary` (P0: bench-passing skills
 * earn a canary slot first; full activation happens through the impact
 * loop, not on the gate alone). `{canary: false}` promotes straight to
 * active (used by the impact loop once evidence clears, and by `hmh skills
 * promote`). If a same-name skill exists at the destination it is archived
 * first (timestamped snapshot) so promotion is always reversible.
 */
export async function promoteSkill(home: string, name: string, opts: { canary?: boolean } = {}): Promise<{ file: string; archivedPrevious: boolean }> {
  const safe = sanitize(name);
  const draftDir = join(home, 'skills', 'draft', safe);
  const activeDir = join(home, 'skills', 'active', safe);
  const canaryDir = join(home, 'skills', 'canary', safe);
  const legacyDir = join(home, 'skills', safe);
  await mkdir(join(home, 'skills', 'active'), { recursive: true });
  await mkdir(join(home, 'skills', 'archive'), { recursive: true });
  if (opts.canary !== false) await mkdir(join(home, 'skills', 'canary'), { recursive: true });

  let archivedPrevious = false;
  // archive incumbents at every destination: active/legacy AND an existing
  // canary slot (re-promoting a canary skill must not rename onto an
  // occupied directory - that is EPERM on Windows). A snapshot taken from
  // the canary slot says so, so that a rollback puts the skill back there
  // and not into full active.
  for (const [existing, fromCanary] of [[activeDir, false], [legacyDir, false], [canaryDir, true]] as const) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const snapshot = join(home, 'skills', 'archive', `${stamp}_${safe}`);
      await rename(existing, snapshot);
      if (fromCanary) await writeFile(join(snapshot, FROM_CANARY), '', 'utf8');
      archivedPrevious = true;
    } catch {
      /* nothing at this path */
    }
  }
  await rename(draftDir, opts.canary === false ? activeDir : canaryDir);
  if (opts.canary !== false) await seatedToday(canaryDir);
  return { file: join(opts.canary === false ? activeDir : canaryDir, 'SKILL.md'), archivedPrevious };
}

/** Graduate a canary skill to full active (the impact loop's decision). */
export async function promoteCanary(home: string, name: string): Promise<boolean> {
  const safe = sanitize(name);
  await mkdir(join(home, 'skills', 'active'), { recursive: true });
  try {
    await rename(join(home, 'skills', 'canary', safe), join(home, 'skills', 'active', safe));
    return true;
  } catch {
    return false;
  }
}

/** Retire a canary skill back to draft (impact loop's rejection path) -
 *  nothing is ever deleted (append-only red line). */
export async function retireCanary(home: string, name: string): Promise<boolean> {
  const safe = sanitize(name);
  await mkdir(join(home, 'skills', 'draft'), { recursive: true });
  try {
    const dest = join(home, 'skills', 'draft', safe);
    try { await rm(dest, { recursive: true, force: true }); } catch { /* not there */ }
    await rename(join(home, 'skills', 'canary', safe), dest);
    return true;
  } catch {
    return false;
  }
}

/** Marks a snapshot that was taken from the canary slot. */
const FROM_CANARY = '.from-canary';

/** Every slot a version of the skill may sit in: canary, active, the Phase 0 root layout. */
function slotsOf(home: string, safe: string): string[] {
  return [join(home, 'skills', 'canary', safe), join(home, 'skills', 'active', safe), join(home, 'skills', safe)];
}

/**
 * Move every copy of the skill that sits in a slot into the archive as a
 * rejected snapshot. Nothing is deleted. True when there was a copy.
 */
async function setAside(home: string, safe: string): Promise<boolean> {
  const archiveRoot = join(home, 'skills', 'archive');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  let moved = false;
  for (const cur of slotsOf(home, safe)) {
    try {
      await mkdir(archiveRoot, { recursive: true });
      let name = `rejected-${stamp}_${safe}`;
      for (let n = 2; ; n++) {
        try { await access(join(archiveRoot, name)); name = `rejected-${stamp}-${n}_${safe}`; } catch { break; } // free: take it
      }
      await rename(cur, join(archiveRoot, name));
      moved = true;
    } catch {
      /* nothing at this path */
    }
  }
  return moved;
}

/**
 * Restore the most recent archived snapshot of a skill to the slot it was
 * in before its promotion: active, or the canary slot when that is where it
 * came from. A version that sits in a slot now is set aside as a rejected
 * snapshot. False when there is no snapshot to go back to; nothing is
 * moved then.
 */
export async function rollbackSkill(home: string, name: string): Promise<boolean> {
  const safe = sanitize(name);
  const archiveRoot = join(home, 'skills', 'archive');
  let entries: string[];
  try {
    entries = await readdir(archiveRoot);
  } catch {
    return false;
  }
  // a rejected version is history, not a version to go back to. It sorts
  // after every dated snapshot, so "the latest" used to be one.
  const latest = entries.filter((d) => d.endsWith(`_${safe}`) && !d.startsWith('rejected-')).sort().pop();
  if (!latest) return false;
  const fromCanary = await exists(join(archiveRoot, latest, FROM_CANARY));
  await setAside(home, safe);
  const dest = fromCanary ? join(home, 'skills', 'canary', safe) : join(home, 'skills', 'active', safe);
  await mkdir(dirname(dest), { recursive: true });
  await rename(join(archiveRoot, latest), dest);
  return true;
}

/**
 * Take back a promotion that failed its verification. The promoted version
 * leaves the slot the promotion put it in - kept as a rejected snapshot -
 * whether or not there is an earlier version; an earlier version returns to
 * the slot it was in.
 *
 * Until 2026-12-13 a first promotion that failed the holdout stayed in the
 * canary slot: the rollback only looked in skills/active, so the gate's "no"
 * never reached the slot that the sample of sessions reads. One real
 * candidate sat there for two days after its "rollback" (the impact ledger
 * happened to record no session exposed to it in that time).
 */
export async function withdrawPromotion(home: string, name: string): Promise<{ withdrawn: boolean; restored: boolean }> {
  const safe = sanitize(name);
  const withdrawn = await setAside(home, safe);
  return { withdrawn, restored: await rollbackSkill(home, name) };
}

/** Demote an active skill back to draft without deleting anything. */
export async function unpromoteSkill(home: string, name: string): Promise<boolean> {
  const safe = sanitize(name);
  for (const from of [join(home, 'skills', 'active', safe), join(home, 'skills', safe)]) {
    try {
      await mkdir(join(home, 'skills', 'draft'), { recursive: true });
      await rename(from, join(home, 'skills', 'draft', safe));
      return true;
    } catch {
      /* try next */
    }
  }
  return false;
}

export async function deleteDraft(home: string, name: string): Promise<boolean> {
  try {
    await rm(join(home, 'skills', 'draft', sanitize(name)), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'skill';
}

/** The frontmatter `description`: inline (optionally quoted) or a folded/literal block scalar. '' when absent. */
function frontmatterDescription(fm: string): string {
  const lines = fm.split('\n');
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i < 0) return '';
  const inline = lines[i].replace(/^description:\s*/, '').trim();
  if (!/^[>|][+-]?$/.test(inline)) return inline.replace(/^["']|["']$/g, '').trim();
  // block scalar: every following indented line belongs to it
  const folded: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (!/^\s/.test(l) || !l.trim()) break;
    folded.push(l.trim());
  }
  return folded.join(' ');
}

/** One-line description of a SKILL.md: the frontmatter `description`, else the
 *  first non-heading non-empty line of the BODY. Line endings are normalised
 *  first: 65 of 107 skills in a real library had CRLF frontmatter, which the
 *  LF-only regex missed, so their "description" came out as the frontmatter's
 *  "name: <skill>" line and the model could not tell what they were for.
 *  Frontmatter without a description falls through to the body, never to
 *  another frontmatter field. Exported for tests. */
export function parseDescription(text: string): string {
  const lf = text.replace(/\r\n/g, '\n');
  const fm = lf.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  const body = fm ? lf.slice(fm[0].length) : lf;
  const fromFm = fm ? frontmatterDescription(fm[1]) : '';
  if (fromFm) return fromFm.trim().slice(0, 120);
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (t && !t.startsWith('#') && !t.startsWith('---')) return t.slice(0, 120);
  }
  return '';
}
