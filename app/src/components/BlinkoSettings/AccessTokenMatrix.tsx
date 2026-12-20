import { useEffect, useState } from 'react';
import { Button, Checkbox, Input } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/trpc';

export const noteActions = ['read', 'create', 'update', 'delete'] as const;
export const capabilities = ['comment', 'upload', 'ai', 'share'] as const;
export type NoteAction = typeof noteActions[number];
export type Capability = typeof capabilities[number];
export type TagRule = { tag: string; actions: NoteAction[] };

export function readMatrix(value: unknown): TagRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => typeof entry?.tag === 'string' && Array.isArray(entry.actions)
    ? [{ tag: entry.tag, actions: noteActions.filter(action => entry.actions.includes(action)) }] : []);
}

export function AccessTokenMatrix({ rules, onChange }: {
  rules: TagRule[];
  onChange: (rules: TagRule[]) => void;
}) {
  const { t } = useTranslation();
  const [choices, setChoices] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const typedTag = search.trim();
  const canAdd = (tag: string) => tag.length <= 200 && rules.length < 100
    && /^#[^/#*\s,]+(?:\/[^/#*\s,]+)*(?:\/\*)?$/.test(tag) && !rules.some(rule => rule.tag === tag);
  const add = (tag: string) => {
    if (!canAdd(tag)) return;
    onChange([...rules, { tag, actions: ['read'] }]);
    setSearch('');
  };
  useEffect(() => {
    let active = true;
    api.tags.list.query().then(tags => {
      const byId = new Map(tags.map(tag => [tag.id, tag]));
      const paths = tags.map(tag => {
        const names = [tag.name];
        const seen = new Set([tag.id]);
        let parent = tag.parent;
        while (parent && !seen.has(parent)) {
          const ancestor = byId.get(parent);
          if (!ancestor) break;
          seen.add(parent);
          names.unshift(ancestor.name);
          parent = ancestor.parent;
        }
        return '#' + names.join('/');
      });
      if (active) setChoices([...new Set(paths.flatMap(path => [path, path + '/*']))].sort());
    }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, []);
  const suggestions = choices.filter(tag => canAdd(tag)
    && tag.toLocaleLowerCase().includes(typedTag.toLocaleLowerCase().replace(/^#/, ''))).slice(0, 20);
  return <div className="space-y-2">
    <div className="flex items-start gap-2">
      <Input size="sm" aria-label={t('access-token-tag-search')} placeholder={t('access-token-tag-search')}
        value={search} onValueChange={setSearch} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); add(canAdd(typedTag) ? typedTag : (suggestions[0] ?? '')); }
        }} />
      <Button size="sm" variant="flat" isDisabled={!canAdd(typedTag)} onPress={() => add(typedTag)}>{t('access-token-add-tag')}</Button>
    </div>
    {loadFailed && <p role="status" className="text-xs text-warning-700">{t('access-token-tag-load-error')}</p>}
    {suggestions.length > 0 && <div className="flex max-h-20 flex-wrap content-start gap-1 overflow-y-auto [scrollbar-width:thin]">
      {suggestions.map(tag => <Button key={tag} size="sm" variant="flat" onPress={() => add(tag)}>{tag}</Button>)}
    </div>}
    <div className="divide-y divide-default-200 rounded-lg border border-default-200">
      {rules.map(rule => <div key={rule.tag} className="flex flex-wrap items-center gap-1.5 px-2 py-2 sm:flex-nowrap">
        <span className="min-w-0 flex-1 break-all text-sm font-medium">{rule.tag}</span>
        <div className="flex shrink-0 items-center gap-1">
          {noteActions.map(action => {
            const selected = rule.actions.includes(action);
            const label = t('access-token-action-' + action);
            return <Button key={action} size="sm" isIconOnly variant={selected ? 'flat' : 'bordered'}
              color={selected ? (action === 'delete' ? 'danger' : 'primary') : 'default'}
              aria-label={rule.tag + ' ' + label} aria-pressed={selected}
              onPress={() => onChange(rules.map(row => row === rule
                ? { ...row, actions: selected ? row.actions.filter(value => value !== action) : [...row.actions, action] } : row))}>
              {label}
            </Button>;
          })}
          <Button size="sm" variant="light" isIconOnly aria-label={t('access-token-remove-rule', { tag: rule.tag })}
            onPress={() => onChange(rules.filter(row => row !== rule))}>×</Button>
        </div>
      </div>)}
      {!rules.length && <p className="px-2 py-3 text-xs text-default-500">{t('access-token-select-required')}</p>}
    </div>
  </div>;
}

export function AccessTokenCapabilities({ enabled, onChange }: {
  enabled: Capability[];
  onChange: (enabled: Capability[]) => void;
}) {
  const { t } = useTranslation();
  return <fieldset>
    <legend className="mb-2 text-sm font-medium">{t('access-token-capabilities')}</legend>
    <div className="grid grid-cols-2 gap-2">
      {capabilities.map(action => <div key={action} className="rounded-lg border border-default-200 px-2 py-1.5">
        <Checkbox size="sm" isSelected={enabled.includes(action)}
          onValueChange={value => onChange(value ? [...enabled, action] : enabled.filter(item => item !== action))}>
          <span className="text-sm font-medium">{t('access-token-action-' + action)}</span>
        </Checkbox>
        <p className="text-xs text-default-600">{t('access-token-capability-' + action)}</p>
      </div>)}
    </div>
  </fieldset>;
}
