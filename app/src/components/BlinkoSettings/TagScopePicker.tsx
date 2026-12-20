import { useState } from 'react';
import { Button, Chip, Input } from '@heroui/react';
import { useTranslation } from 'react-i18next';

export function TagScopePicker({ label, options, value, restricted, onRestricted, onChange }: {
  label: string; options: string[]; value: string[]; restricted: boolean;
  onRestricted: (value: boolean) => void; onChange: (values: string[]) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const add = () => {
    const tag = draft.trim();
    if (!/^#[^/#*\s,]+(?:\/[^/#*\s,]+)*(?:\/\*)?$/.test(tag) || tag.length > 200 || value.length >= 100) { setInvalid(true); return; }
    onChange([...new Set([...value, tag])]); setDraft(''); setInvalid(false);
  };
  return <fieldset className="min-w-0 rounded-xl border border-default-200 p-3">
    <legend className="px-1 text-sm font-medium">{label}</legend>
    <div className="flex gap-2 mb-2">
      <Button size="sm" aria-pressed={!restricted} color={!restricted ? 'primary' : 'default'} variant="flat" onPress={() => onRestricted(false)}>{t('access-token-all-tags')}</Button>
      <Button size="sm" aria-pressed={restricted} color={restricted ? 'primary' : 'default'} variant="flat" onPress={() => onRestricted(true)}>{t('access-token-specific-tags')}</Button>
    </div>
    {restricted && <>
      <Input size="sm" className="mb-2" aria-label={t('access-token-tag-search')} placeholder={t('access-token-tag-search')} value={search} onValueChange={setSearch} isClearable onClear={() => setSearch('')} />
      <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto" role="group" aria-label={label}>
        {[...new Set([...options, ...value])].filter(tag => tag.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(tag => <Button key={tag} size="sm" variant="flat" color={value.includes(tag) ? 'primary' : 'default'} aria-pressed={value.includes(tag)} onPress={() => onChange(value.includes(tag) ? value.filter(v => v !== tag) : [...value, tag])}>{tag}</Button>)}
      </div>
      <div className="my-2 flex flex-wrap gap-1">{value.map(tag => <Chip key={tag} size="sm" onClose={() => onChange(value.filter(v => v !== tag))}>{tag}</Chip>)}</div>
      <div className="flex items-start gap-2"><Input size="sm" aria-label={t('access-token-add-tag')} placeholder="#..." value={draft} onValueChange={setDraft} isInvalid={invalid} errorMessage={t('access-token-invalid-tags')} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} /><Button size="sm" onPress={add}>{t('access-token-add-tag')}</Button></div>
      {!value.length && <p className="mt-1 text-xs text-default-500">{t('access-token-select-required')}</p>}
    </>}
  </fieldset>;
}
