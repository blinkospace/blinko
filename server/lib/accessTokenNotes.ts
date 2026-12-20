import { TRPCError } from '@trpc/server';
import type { Prisma } from '@prisma/client';
import type { Context } from '../context';
import { matchesTagScope, tokenCan, tokenNoteScopes, type NoteAction, type TokenAction } from './accessTokens';

export function noteHashtags(content: string): string[] {
  return content.replace(/\\\\/g, '').replace(/```[\s\S]*?```/g, '')
    .match(/(?<=\s|^)#[^\s#]+(?=\s|$)/g) ?? [];
}

type Tag = { id: number; name: string; parent: number; accountId: number | null };
type ScopedNote = { content: string; tags?: { tagId: number }[] };
type Db = Prisma.TransactionClient;

export function tagPaths(tags: Tag[]) {
  const byId = new Map(tags.map(tag => [tag.id, tag]));
  const paths = new Map<number, string>();
  for (const tag of tags) {
    const parts: string[] = [];
    const seen = new Set<number>();
    let current: Tag | undefined = tag;
    while (current && current.accountId === tag.accountId && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      if (!current.parent) {
        paths.set(tag.id, '#' + parts.join('/'));
        break;
      }
      current = byId.get(current.parent);
    }
  }
  return paths;
}

export function noteMatchesScope(note: ScopedNote, scopes: string[], paths: Map<number, string>) {
  const tags = noteHashtags(note.content);
  const linkedTags = (note.tags ?? []).map(relation => paths.get(relation.tagId))
    .filter((path): path is string => path !== undefined);
  const pathsOnNote = [...tags, ...linkedTags];
  for (const path of linkedTags) {
    // The writer attaches ancestors too. A leaf must not grant an exact ancestor scope.
    if (!pathsOnNote.some(tag => tag.startsWith(path + '/'))) tags.push(path);
  }
  return matchesTagScope(tags, scopes);
}

export const forbidden = () => new TRPCError({ code: 'FORBIDDEN' });

export function requireTokenAction(ctx: Context, action: TokenAction) {
  if (ctx.managedAccess && !tokenCan(ctx.managedAccess, action)) throw forbidden();
}

export async function accountTagPaths(db: Db, accountId: number) {
  return tagPaths(await db.tag.findMany({
    where: { accountId }, select: { id: true, name: true, parent: true, accountId: true },
  }));
}

export async function findScopedNoteIds(
  db: Db, where: Prisma.notesWhereInput, orderBy: Prisma.notesOrderByWithRelationInput[],
  scopes: string[], paths: Map<number, string>, offset = 0, size = Infinity,
) {
  const ids: number[] = [];
  let matched = 0;
  const batchSize = 100;
  for (let skip = 0; ids.length < size; skip += batchSize) {
    const batch = await db.notes.findMany({
      where, orderBy, skip, take: batchSize,
      select: { id: true, content: true, tags: { select: { tagId: true } } },
    });
    for (const note of batch) {
      if (noteMatchesScope(note, scopes, paths) && matched++ >= offset) ids.push(note.id);
      if (ids.length >= size) break;
    }
    if (batch.length < batchSize) break;
  }
  return ids;
}

export async function assertManagedNoteAction(db: Db, ctx: Context, action: NoteAction, ids: number[], newContent?: string | null) {
  const access = ctx.managedAccess;
  if (!access) return;
  requireTokenAction(ctx, action);
  const scopes = tokenNoteScopes(access, action);
  if (newContent != null && !matchesTagScope(noteHashtags(newContent), scopes)) throw forbidden();
  if (!ids.length) return;
  const accountId = Number(ctx.id);
  const notes = await db.notes.findMany({
    where: { id: { in: ids }, accountId },
    select: { id: true, content: true, tags: { select: { tagId: true } } },
  });
  if (notes.length !== new Set(ids).size) throw forbidden();
  if (!scopes.length) return;
  const paths = await accountTagPaths(db, accountId);
  if (notes.some(note => !noteMatchesScope(note, scopes, paths))) throw forbidden();
}

export function scrubManagedNote<T extends object>(note: T): T {
  const safe = { ...note };
  // References and share metadata can disclose other notes or credentials.
  for (const key of ['references', 'referencedBy', 'internalShares', 'shareEncryptedUrl']) {
    delete safe[key];
  }
  if ('comments' in safe && Array.isArray(safe.comments)) {
    const comments = safe.comments.map(({ guestIP, guestUA, ...comment }) => comment);
    Object.assign(safe, { comments });
  }
  if ('sharePassword' in safe) Object.assign(safe, { sharePassword: '' });
  return safe;
}

export async function filterManagedNotes<T extends ScopedNote & { accountId?: number | null }>(
  db: Db, ctx: Context, notes: T[], paths?: Map<number, string>,
) {
  if (!ctx.managedAccess) return notes;
  const accountId = Number(ctx.id);
  requireTokenAction(ctx, 'read');
  const scopes = tokenNoteScopes(ctx.managedAccess, 'read');
  const accountPaths = paths ?? (scopes.length ? await accountTagPaths(db, accountId) : new Map<number, string>());
  return notes.filter(note => note.accountId === accountId && noteMatchesScope(note, scopes, accountPaths))
    .map(scrubManagedNote);
}
