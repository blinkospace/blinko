import { useState } from 'react';
import copyToClipboard from 'copy-to-clipboard';
import {
  Button, Checkbox, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader,
  Select, SelectItem, Textarea,
} from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/trpc';
import { getBlinkoEndpoint } from '@/lib/blinkoEndpoint';
import type { TokenDialog, TokenItem } from './AccessTokenSetting';

const channels = ['api', 'mcp'] as const;
const actions = ['read', 'create', 'update', 'delete'] as const;
const expiryChoices = ['never', '30', '90', '365'] as const;
const splitTags = (input: string) => [...new Set(input.split(/[,，\n]+/).map(tag => tag.trim()).filter(Boolean))];
const tagPattern = /^#[^/#*\s,]+(?:\/[^/#*\s,]+)*(?:\/\*)?$/;

type Props = {
  dialog: TokenDialog;
  busy: boolean;
  error: string;
  onClose: () => void;
  setDialog: (dialog: TokenDialog) => void;
  change: (operation: () => Promise<void>) => Promise<void>;
};

export function AccessTokenDialogs({ dialog, busy, error, onClose, setDialog, change }: Props) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState('');
  const copy = (value: string) => {
    try {
      const copied = copyToClipboard(value);
      setCopyStatus(t(copied ? 'access-token-copied' : 'access-token-copy-error'));
    } catch {
      setCopyStatus(t('access-token-copy-error'));
    }
  };

  const title = dialog.kind === 'edit' ? (dialog.item ? 'access-token-edit' : 'access-token-new')
    : dialog.kind === 'secret' ? 'access-token-secret-title' : 'access-token-' + dialog.kind;

  return (
    <Modal isOpen onClose={onClose} isDismissable={!busy} isKeyboardDismissDisabled={busy}
      hideCloseButton={busy} scrollBehavior="inside" size="lg">
      <ModalContent>
        <ModalHeader>{t(title)}</ModalHeader>
        {dialog.kind === 'edit' ? <TokenForm item={dialog.item} busy={busy} error={error} onClose={onClose}
          submit={async input => change(async () => {
            if (dialog.item) {
              await api.accessTokens.update.mutate({ ...input, id: dialog.item.id });
              onClose();
            } else {
              const result = await api.accessTokens.create.mutate(input);
              setDialog({ kind: 'secret', token: result.token, channels: result.channels });
            }
          })} /> : dialog.kind === 'secret' ? <>
          <ModalBody>
            <p className="font-medium text-warning-700">{t('access-token-once')}</p>
            <Input label={t('access-token-title')} isReadOnly value={dialog.token} />
            {copyStatus && <p role="status">{copyStatus}</p>}
          </ModalBody>
          <ModalFooter className="flex-wrap">
            <Button variant="flat" onPress={() => copy(dialog.token)}>{t('access-token-copy')}</Button>
            {dialog.channels.includes('mcp') && <Button variant="flat" onPress={() => copy(JSON.stringify({
              mcpServers: { blinko: { url: getBlinkoEndpoint('/mcp'), headers: { Authorization: 'Bearer ' + dialog.token } } },
            }, null, 2))}>{t('access-token-copy-mcp')}</Button>}
            <Button color="primary" onPress={onClose}>{t('access-token-close')}</Button>
          </ModalFooter>
        </> : <>
          <ModalBody>
            <p>{t('access-token-confirm-' + dialog.kind, { name: dialog.item.name })}</p>
            {error && <p role="alert" className="text-danger">{error}</p>}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={busy} onPress={onClose}>{t('access-token-cancel')}</Button>
            <Button color="danger" isLoading={busy} onPress={() => change(async () => {
              await api.accessTokens[dialog.kind].mutate({ id: dialog.item.id });
              onClose();
            })}>{t('access-token-' + dialog.kind)}</Button>
          </ModalFooter>
        </>}
      </ModalContent>
    </Modal>
  );
}

type FormInput = {
  name: string;
  channels: (typeof channels)[number][];
  actions: (typeof actions)[number][];
  readTags: string[];
  writeTags: string[];
  expiresAt: Date | null;
};

function TokenForm({ item, busy, error, onClose, submit }: {
  item?: TokenItem; busy: boolean; error: string; onClose: () => void; submit: (input: FormInput) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(item?.name ?? '');
  const [selectedChannels, setChannels] = useState(channels.filter(channel => !item || item.channels.includes(channel)));
  const [selectedActions, setActions] = useState(actions.filter(action => item ? item.actions.includes(action) : action !== 'delete'));
  const [read, setRead] = useState(item?.readTags.join(', ') ?? '');
  const [write, setWrite] = useState(item?.writeTags.join(', ') ?? '');
  const [expires, setExpires] = useState(item ? 'keep' : 'never');
  const readTags = splitTags(read);
  const writeTags = splitTags(write);
  const hasInvalidTags = (tags: string[]) => tags.length > 100 || tags.some(tag => tag.length > 200 || !tagPattern.test(tag));
  const invalid = !name.trim() || !selectedChannels.length || hasInvalidTags(readTags) || hasInvalidTags(writeTags);
  const toggle = <T extends string,>(values: T[], value: T, checked: boolean) =>
    checked ? [...values, value] : values.filter(item => item !== value);

  return (
    <form onSubmit={event => {
      event.preventDefault();
      if (invalid || busy) return;
      const expiresAt = expires === 'keep' ? (item?.expiresAt ? new Date(item.expiresAt) : null)
        : expires === 'never' ? null : new Date(Date.now() + Number(expires) * 86_400_000);
      void submit({ name: name.trim(), channels: selectedChannels, actions: selectedActions, readTags, writeTags, expiresAt });
    }}>
      <ModalBody>
        <Input isRequired label={t('access-token-name')} maxLength={120} value={name} onValueChange={setName} />
        <fieldset className="flex flex-wrap gap-3">
          <legend className="mb-2 text-sm font-medium">{t('access-token-channels')}</legend>
          {channels.map(channel => <Checkbox key={channel} isSelected={selectedChannels.includes(channel)}
            onValueChange={checked => setChannels(toggle(selectedChannels, channel, checked))}>{t('access-token-' + channel)}</Checkbox>)}
        </fieldset>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="mb-2 text-sm font-medium">{t('access-token-actions')}</legend>
          {actions.map(action => <Checkbox key={action} color={action === 'delete' ? 'danger' : 'primary'}
            isSelected={selectedActions.includes(action)} onValueChange={checked => setActions(toggle(selectedActions, action, checked))}>
            {t('access-token-action-' + action)}
          </Checkbox>)}
        </fieldset>
        <p className="text-sm text-danger">{t('access-token-delete-warning')}</p>
        <Textarea label={t('access-token-read-tags')} value={read} onValueChange={setRead} minRows={2}
          isInvalid={hasInvalidTags(readTags)} errorMessage={t('access-token-invalid-tags')} description={t('access-token-tag-help')} />
        <Textarea label={t('access-token-write-tags')} value={write} onValueChange={setWrite} minRows={2}
          isInvalid={hasInvalidTags(writeTags)} errorMessage={t('access-token-invalid-tags')} description={t('access-token-tag-help')} />
        <Select label={t('access-token-expires')} selectedKeys={[expires]} disallowEmptySelection
          onSelectionChange={keys => { if (keys !== 'all') setExpires(String([...keys][0] ?? expires)); }}>
          {(item ? ['keep', ...expiryChoices] : expiryChoices).map(choice =>
            <SelectItem key={choice}>{t('access-token-' + choice)}</SelectItem>)}
        </Select>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </ModalBody>
      <ModalFooter>
        <Button variant="light" isDisabled={busy} onPress={onClose}>{t('access-token-cancel')}</Button>
        <Button color="primary" type="submit" isLoading={busy} isDisabled={invalid}>{t('access-token-save')}</Button>
      </ModalFooter>
    </form>
  );
}
