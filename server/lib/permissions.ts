export const LOW_PERMISSION_TOKEN_PERMISSIONS = ['notes.list', 'notes.detail', 'notes.upsert'] as const;

const toolScopes = new Map([
  ['searchBlinko', 'notes.list'],
  ['upsertBlinko', 'notes.upsert'],
  ['updateBlinko', 'notes.upsert'],
  ['createComment', 'comments.create'],
  ['deleteBlinko', 'notes.trashMany'],
  ['webSearch', 'ai.web'],
  ['webExtra', 'ai.web'],
  ['createScheduledTask', 'ai.scheduledTask'],
  ['deleteScheduledTask', 'ai.scheduledTask'],
  ['listScheduledTasks', 'ai.scheduledTask'],
]);

// Only omission denotes a full token. Invalid or mixed claims grant nothing.
export function isScopeGranted(permissions: unknown, scope: string): boolean {
  return permissions === undefined || (
    Array.isArray(permissions) &&
    permissions.every(permission => typeof permission === 'string') &&
    permissions.includes(scope)
  );
}

export function isMcpToolAllowed(name: string, permissions: unknown): boolean {
  const scope = toolScopes.get(name);
  return permissions === undefined || (scope !== undefined && isScopeGranted(permissions, scope));
}
