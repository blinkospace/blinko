import { useEffect, useState } from 'react';
import { Button, Card, CardBody, Chip, Switch, Input, Select, SelectItem } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import type { RouterOutput } from '../../../../server/routerTrpc/_app';
import { api } from '@/lib/trpc';
import { MasterTokenCard } from './MasterTokenCard';
import { readMatrix, capabilities } from './AccessTokenMatrix';
import { AccessTokenDialogs } from './AccessTokenDialogs';

export type TokenItem = RouterOutput['accessTokens']['list'][number];
export type TokenDialog =
  | { kind: 'edit'; item?: TokenItem; template?: TokenItem }
  | { kind: 'secret'; token: string; channels: string[] }
  | { kind: 'revoke' | 'delete'; item: TokenItem };

export function AccessTokenSetting() {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [items, setItems] = useState<TokenItem[]>();
  const [dialog, setDialog] = useState<TokenDialog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reload = async () => setItems(await api.accessTokens.list.query());
  useEffect(() => {
    reload().catch(() => setError(t('access-token-load-error')));
  }, [t]);

  const change = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
      try {
        await reload();
      } catch {
        setError(t('access-token-load-error'));
      }
    } catch (error) {
      setError(t((error as Error).message === 'access-token-secret-conflict' ? 'access-token-secret-conflict' : 'access-token-save-error'));
    } finally {
      setBusy(false);
    }
  };

  const format = (value: Date | string | null) => value
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
    : '—';

  const tagBadges = (label: string, tags: string[]) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-default-600">{label}</span>
      {tags.length ? tags.map(tag => <Chip size="sm" key={tag}>{tag}</Chip>)
        : <Chip size="sm">{t('access-token-all-tags')}</Chip>}
    </div>
  );

  const filtered = items?.filter(item => {
    const enabled = item.enabled && !item.revokedAt;
    return (status === 'all' || (status === 'enabled' ? enabled : !enabled))
      && [item.name, item.tokenPrefix, ...item.readTags, ...item.writeTags, ...readMatrix(item.tagRules).map(rule => rule.tag)].some(value => value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  });

  return (
    <section className="flex flex-col gap-4">
      <MasterTokenCard />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('access-token-title')}</h1>
          <p className="text-sm text-default-600">{t('access-token-description')}</p>
        </div>
        <Button color="primary" isDisabled={busy} onPress={() => setDialog({ kind: 'edit' })}>
          {t('access-token-new')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Input size="sm" className="min-w-48 flex-1" aria-label={t('access-token-search')} placeholder={t('access-token-search')} value={search} onValueChange={setSearch} isClearable onClear={() => setSearch('')} />
        <Select size="sm" className="w-36" aria-label={t('access-token-filter')} selectedKeys={[status]} disallowEmptySelection onSelectionChange={keys => { if (keys !== 'all') setStatus(String([...keys][0] ?? 'all')); }}>
          {['all', 'enabled', 'disabled'].map(key => <SelectItem key={key}>{t('access-token-filter-' + key)}</SelectItem>)}
        </Select>
      </div>
      {items?.length !== 0 && filtered?.length === 0 && <p className="text-default-600">{t('access-token-no-match')}</p>}
      {error && <div role="alert" className="text-danger">{error}</div>}
      {items?.length === 0 && <p className="text-default-600">{t('access-token-empty')}</p>}
      {filtered?.map(item => {
        const rules = readMatrix(item.tagRules);
        return (
        <Card key={item.id} shadow="none" className="border border-default-200">
          <CardBody className="gap-3">
            <div className="flex flex-wrap justify-between gap-2">
              <div className="min-w-0 break-words">
                <h2 className="font-semibold">{item.name}</h2>
                <code className="text-sm text-default-600">{item.tokenPrefix}…</code>
              </div>
              {item.revokedAt ? <Chip size="sm" color="danger">{t('access-token-revoked')}</Chip>
                : <Switch size="sm" isDisabled={busy} isSelected={item.enabled}
                    aria-label={t('access-token-enabled') + ' ' + item.name}
                    onValueChange={enabled => change(() => api.accessTokens.update.mutate({ id: item.id, enabled }))}>
                    {t('access-token-enabled')}
                  </Switch>}
            </div>
            <div className="flex flex-wrap gap-2">
              {item.channels.map(channel => <Chip size="sm" key={channel} color="primary" variant="flat">{t('access-token-' + channel)}</Chip>)}
              {item.actions.filter(action => !rules.length || capabilities.some(extra => extra === action)).map(action =>
                <Chip size="sm" key={action} color={action === 'delete' ? 'danger' : 'default'} variant="flat">
                  {t('access-token-' + (capabilities.some(extra => extra === action) ? 'badge-' : 'action-') + action)}
                </Chip>)}
            </div>
            {rules.length ? <div className="flex flex-wrap gap-2">
              {rules.map(rule => <Chip size="sm" key={rule.tag} variant="flat" color={rule.actions.includes('delete') ? 'warning' : 'default'}>
                {rule.tag} ({rule.actions.length ? rule.actions.map(action => t('access-token-action-' + action)).join('\u00b7') : t('access-token-no-actions')})
              </Chip>)}
            </div> : <>
              {tagBadges(t('access-token-read-tags'), item.readTags)}
              {tagBadges(t('access-token-write-tags'), item.writeTags)}
            </>}
            <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
              <div><dt className="text-default-600">{t('access-token-created')}</dt><dd>{format(item.createdAt)}</dd></div>
              <div><dt className="text-default-600">{t('access-token-last-used')}</dt><dd>{format(item.lastUsedAt)}</dd></div>
              <div><dt className="text-default-600">{t('access-token-expires')}</dt><dd>{item.expiresAt ? format(item.expiresAt) : t('access-token-never')}</dd></div>
            </dl>
            <div className="flex flex-wrap gap-2">
              {!item.revokedAt && <>
                <Button size="sm" variant="flat" isDisabled={busy} onPress={() => setDialog({ kind: 'edit', item })}>{t('access-token-edit')}</Button>
                <Button size="sm" variant="light" color="danger" isDisabled={busy} onPress={() => setDialog({ kind: 'revoke', item })}>{t('access-token-revoke')}</Button>
              </>}
                <Button size="sm" variant="light" isDisabled={busy} onPress={() => setDialog({ kind: 'edit', template: { ...item, name: item.name + t('access-token-copy-suffix') } })}>{t('access-token-clone')}</Button>
              <Button size="sm" variant="light" color="danger" isDisabled={busy} onPress={() => setDialog({ kind: 'delete', item })}>{t('access-token-delete')}</Button>
            </div>
          </CardBody>
        </Card>
      ); })}
      {dialog && <AccessTokenDialogs dialog={dialog} busy={busy} error={error}
        onClose={() => { setDialog(undefined); setError(''); }} setDialog={next => { setDialog(next); setError(''); }} change={change} />}
    </section>
  );
}
