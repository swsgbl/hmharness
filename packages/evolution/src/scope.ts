/**
 * @hmharness/evolution - scope
 *
 * Where a learned thing may be delivered (2026-12-16). A scope is a grant,
 * not an origin: a thing with no workspace holds everywhere; a thing with a
 * workspace may be delivered in that workspace only. A thing derived from
 * several is allowed exactly where all of them are - the intersection of
 * their grants. So a lesson distilled from a global note and one of workspace
 * x belongs to x, and one made from a note of x and a note of y is nobody's
 * to use until somebody says whose it is.
 *
 * What an agent learned somewhere is that environment's authorisation
 * (arXiv:2612.07857): what it was allowed to learn in one project does not
 * by itself carry into another.
 *
 * The label is a project, for now. A session or a purpose could be labelled
 * the same way; nothing produces such a label yet, so none is read.
 */

export interface Scope {
  /** The one workspace a thing may be delivered in; null where it holds everywhere. */
  workspace: string | null;
}

/** Holds everywhere. */
export const EVERYWHERE: Scope = { workspace: null };

export const scopeOf = (workspace: string | null | undefined): Scope => (workspace ? { workspace } : EVERYWHERE);

/** May a thing of this scope be delivered in this context? Outside every workspace only what holds everywhere is. */
export function scopeAllows(scope: Scope, context: Scope): boolean {
  return scope.workspace === null || scope.workspace === context.workspace;
}

/** What several scopes together still allow: the intersection of their grants, or null where that is nothing. */
export function combineScopes(scopes: readonly Scope[]): Scope | null {
  const named = scopes.map((s) => s.workspace).filter((w): w is string => w !== null);
  const first = named[0];
  return first === undefined ? EVERYWHERE : named.every((w) => w === first) ? { workspace: first } : null;
}

/* ---------------- memory notes: the `[ws:<name>]` tag at the end of a note ---------------- */

const WS_TAG = /\s*\[ws:([^\]]+)\]\s*$/;

/** The scope a memory note was written with. */
export function noteScope(text: string): Scope {
  const m = text.match(WS_TAG);
  return m ? scopeOf(m[1]) : EVERYWHERE;
}

/** A memory note as it is stored under its scope: the workspace's name at its end, or nothing where it holds everywhere. */
export function tagNote(text: string, scope: Scope): string {
  return scope.workspace ? `${text} [ws:${scope.workspace}]` : text;
}

/* ---------------- skills: `scope:` in the front matter of a SKILL.md ---------------- */

const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const unquote = (s: string): string => {
  const t = s.trim();
  if (t.length >= 2 && t[0] === '"' && t.at(-1) === '"') { try { return String(JSON.parse(t)); } catch { /* kept as written */ } }
  return t.replace(/^['']|['']$/g, '');
};

/** The scope a SKILL.md names in its front matter: a workspace's name, or `global` - and a file that names none holds everywhere. */
export function parseSkillScope(text: string): Scope {
  const fm = text.replace(/\r\n/g, '\n').match(FRONT_MATTER);
  const line = fm?.[1].split('\n').find((l) => /^scope:/.test(l));
  if (!line) return EVERYWHERE;
  const name = unquote(line.replace(/^scope:\s*/, ''));
  return !name || name === 'global' ? EVERYWHERE : { workspace: name };
}

/**
 * A SKILL.md with its scope in the front matter: a line added to the front
 * matter there is - in place of any scope the text already named, for the
 * harness says where a skill may go, not the model that wrote it - or a
 * front matter made for it. Text that holds everywhere is left as it is.
 */
export function withSkillScope(text: string, scope: Scope): string {
  if (scope.workspace === null) return text;
  const lf = text.replace(/\r\n/g, '\n');
  const line = `scope: ${JSON.stringify(scope.workspace)}`;
  const fm = lf.match(FRONT_MATTER);
  if (!fm) return `---\n${line}\n---\n${lf}`;
  const kept = fm[1].split('\n').filter((l) => !/^scope:/.test(l));
  return `---\n${[...kept, line].join('\n')}\n---\n${lf.slice(fm[0].length)}`;
}
