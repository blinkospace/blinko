import { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Button, Card, CardBody, Input } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { RootStore } from '@/store';
import { UserStore } from '@/store/user';
import { api } from '@/lib/trpc';
import { Copy } from '../Common/Copy';

export const MasterTokenCard = observer(() => {
  const { t } = useTranslation();
  const user = RootStore.Get(UserStore);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return <Card shadow="none" className="border border-default-200"><CardBody className="gap-3">
    <h2 className="font-semibold">{t('access-token-master')}</h2>
    <p className="text-sm text-default-600">{t('access-token-master-help')}</p>
    <div className="flex flex-wrap gap-2">
      <Input aria-label={t('access-token-master')} className="min-w-0 flex-1" isReadOnly type={visible ? 'text' : 'password'} value={user.userInfo.value?.token ?? ''} endContent={<Copy size={20} content={user.userInfo.value?.token ?? ''} />} />
      <Button onPress={() => setVisible(!visible)}>{t(visible ? 'access-token-hide' : 'access-token-show')}</Button>
      <Button isLoading={busy} onPress={async () => {
        setBusy(true); setError(false);
        try { await api.users.regenToken.mutate(); await user.userInfo.call(Number(user.id)); }
        catch { setError(true); } finally { setBusy(false); }
      }}>{t('access-token-reset')}</Button>
    </div>
    {error && <p role="alert" className="text-danger">{t('access-token-save-error')}</p>}
  </CardBody></Card>;
});
