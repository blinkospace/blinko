import { useState } from 'react';
import copyToClipboard from 'copy-to-clipboard';
import {
  Button, Checkbox, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader,
  Select, SelectItem,
} from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/trpc';
import {
  AccessTokenCapabilities, AccessTokenMatrix, capabilities, noteActions, readMatrix,
  type Capability, type TagRule,
} from './AccessTokenMatrix';
import { getBlinkoEndpoint } from '@/lib/blinkoEndpoint';
import type { TokenDialog, TokenItem } from './AccessTokenSetting';

const channels = ['api', 'mcp'] as const;
const expiryChoices = ['never', '30', '90', '365'] as const;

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
      <ModalContent className="flex max-h-[85vh] flex-col overflow-hidden">
        <ModalHeader className="shrink-0">{t(title)}</ModalHeader>
        {dialog.kind === 'edit' ? <TokenForm item={dialog.item} template={dialog.template} busy={busy} error={error} onClose={onClose}
          submit={async input => change(async () => {
            if (dialog.item) {
              await api.accessTokens.update.mutate({ ...input, id: dialog.item.id });
              onClose();
            } else {
              const result = await api.accessTokens.create.mutate(input);
              setDialog({ kind: 'secret', token: result.token, channels: result.channels });
            }
          })} /> : dialog.kind === 'secret' ? <>
          <ModalBody className="min-h-0 overflow-y-auto gap-3">
            <p className="font-medium text-warning-700">{t('access-token-once')}</p>
            <Input label={t('access-token-title')} isReadOnly value={dialog.token} />
            {copyStatus && <p role="status">{copyStatus}</p>}
          </ModalBody>
          <ModalFooter className="shrink-0 flex-wrap border-t border-default-200 pb-5 pt-4">
            <Button variant="flat" onPress={() => copy(dialog.token)}>{t('access-token-copy')}</Button>
            {dialog.channels.includes('mcp') && <Button variant="flat" onPress={() => copy(JSON.stringify({
              mcpServers: { blinko: { url: getBlinkoEndpoint('/mcp'), headers: { Authorization: 'Bearer ' + dialog.token } } },
            }, null, 2))}>{t('access-token-copy-mcp')}</Button>}
            <Button color="primary" onPress={onClose}>{t('access-token-close')}</Button>
          </ModalFooter>
        </> : <>
          <ModalBody className="min-h-0 overflow-y-auto gap-3">
            <p>{t('access-token-confirm-' + dialog.kind, { name: dialog.item.name })}</p>
            {error && <p role="alert" className="text-danger">{error}</p>}
          </ModalBody>
          <ModalFooter className="shrink-0 border-t border-default-200 pb-5 pt-4">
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
  customSecret?: string;
  channels: (typeof channels)[number][];
  actions: ((typeof noteActions)[number] | Capability)[];
  tagRules?: TagRule[];
  readTags: string[];
  writeTags: string[];
  expiresAt: Date | null;
};

function TokenForm({ item, template, busy, error, onClose, submit }: {
  item?: TokenItem; template?: TokenItem; busy: boolean; error: string; onClose: () => void; submit: (input: FormInput) => Promise<void>;
}) {
  const { t } = useTranslation();
  const seed = item ?? template;
  const [name, setName] = useState(seed?.name ?? '');
  const [customSecret, setCustomSecret] = useState('');
  const initialRules = readMatrix(seed?.tagRules);
  const legacyScopes = Boolean(seed && !initialRules.length && (seed.readTags.length || seed.writeTags.length));
  const initialMode = !seed || initialRules.length ? 'matrix' : legacyScopes ? 'legacy' : 'global';
  const [mode, setMode] = useState<'global' | 'matrix' | 'legacy'>(initialMode);
  const [rules, setRules] = useState(initialRules);
  const [selectedChannels, setChannels] = useState(channels.filter(channel => !seed || seed.channels.includes(channel)));
  const [selectedActions, setActions] = useState(noteActions.filter(action => seed ? seed.actions.includes(action) : action !== 'delete'));
  const initialCapabilities = capabilities.filter(action => seed ? seed.actions.includes(action)
    || (seed.tagRules == null && action === 'comment' && seed.actions.includes('create'))
    : action === 'comment' || action === 'ai');
  const [enabled, setEnabled] = useState(initialCapabilities);
  const preserveLegacy = Boolean(seed && seed.tagRules == null && mode === initialMode
    && noteActions.every(action => selectedActions.includes(action) === seed.actions.includes(action))
    && capabilities.every(action => enabled.includes(action) === initialCapabilities.includes(action)));
  const [expires, setExpires] = useState(seed ? 'keep' : 'never');
  const invalidSecret = !!customSecret && (!/^(?:blk_)?[A-Za-z0-9_-]+$/.test(customSecret) || customSecret.replace(/^blk_/, '').length < 16 || customSecret.replace(/^blk_/, '').length > 256);
  const invalid = invalidSecret || !name.trim() || !selectedChannels.length
    || (mode === 'matrix' && !rules.some(rule => rule.actions.length));
  const toggle = <T extends string,>(values: T[], value: T, checked: boolean) =>
    checked ? [...values, value] : values.filter(item => item !== value);

  return (
    <form className="flex min-h-0 flex-1 flex-col overflow-hidden" onSubmit={event => {
      event.preventDefault();
      if (invalid || busy) return;
      const expiresAt = expires === 'keep' ? (seed?.expiresAt ? new Date(seed.expiresAt) : null)
        : expires === 'never' ? null : new Date(Date.now() + Number(expires) * 86_400_000);
      void submit({
        name: name.trim(), ...(!item && customSecret ? { customSecret } : {}), channels: selectedChannels,
        actions: [...selectedActions, ...(preserveLegacy ? [] : enabled)],
        ...(preserveLegacy ? {} : { tagRules: mode === 'matrix' ? rules : [] }),
        readTags: mode === 'legacy' ? (seed?.readTags ?? []) : [],
        writeTags: mode === 'legacy' ? (seed?.writeTags ?? []) : [], expiresAt,
      });
    }}>
      <ModalBody className="min-h-0 gap-3 overflow-y-auto [scrollbar-width:thin] [scrollbar-color:color-mix(in_srgb,currentColor_22%,transparent)_transparent]">
        <Input isRequired label={t('access-token-name')} maxLength={120} value={name} onValueChange={setName} />
        <fieldset className="flex flex-wrap gap-3">
          <legend className="mb-1 text-sm font-medium">{t('access-token-channels')}</legend>
          {channels.map(channel => <Checkbox key={channel} isSelected={selectedChannels.includes(channel)}
            onValueChange={checked => setChannels(toggle(selectedChannels, channel, checked))}>{t('access-token-' + channel)}</Checkbox>)}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">{t('access-token-actions')}</legend>
          <div className="flex flex-wrap gap-2">
            {(['global', 'matrix', ...(legacyScopes ? ['legacy'] : [])] as const).map(choice =>
              <Button key={choice} size="sm" variant="flat" color={mode === choice ? 'primary' : 'default'}
                aria-pressed={mode === choice} onPress={() => {
                  if (choice === 'global' || choice === 'matrix' || choice === 'legacy') setMode(choice);
                }}>{t('access-token-mode-' + choice)}</Button>)}
          </div>
          {mode === 'matrix' ? <AccessTokenMatrix rules={rules} onChange={setRules} /> : <>
            {mode === 'legacy' && <p className="text-xs text-default-600">{t('access-token-legacy-help')}</p>}
            <div className="flex flex-wrap gap-3">
              {noteActions.map(action => <Checkbox key={action} color={action === 'delete' ? 'danger' : 'primary'}
                isSelected={selectedActions.includes(action)} onValueChange={checked => setActions(toggle(selectedActions, action, checked))}>
                {t('access-token-action-' + action)}
              </Checkbox>)}
            </div>
          </>}
          {(mode === 'matrix' ? rules.some(rule => rule.actions.includes('delete')) : selectedActions.includes('delete'))
            && <p className="text-xs text-danger">{t('access-token-delete-warning')}</p>}
        </fieldset>
        <AccessTokenCapabilities enabled={enabled} onChange={setEnabled} />
        {!item && <Input type="password" autoComplete="new-password" label={t('access-token-custom-secret')} description={t('access-token-custom-help')} value={customSecret} onValueChange={setCustomSecret} isInvalid={invalidSecret} errorMessage={t('access-token-custom-invalid')} />}
        <Select label={t('access-token-expires')} selectedKeys={[expires]} disallowEmptySelection
          onSelectionChange={keys => { if (keys !== 'all') setExpires(String([...keys][0] ?? expires)); }}>
          {(seed ? ['keep', ...expiryChoices] : expiryChoices).map(choice =>
            <SelectItem key={choice}>{t('access-token-' + choice)}</SelectItem>)}
        </Select>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </ModalBody>
      <ModalFooter className="shrink-0 border-t border-default-200 pb-5 pt-4">
        <Button variant="light" isDisabled={busy} onPress={onClose}>{t('access-token-cancel')}</Button>
        <Button color="primary" type="submit" isLoading={busy} isDisabled={invalid}>{t('access-token-save')}</Button>
      </ModalFooter>
    </form>
  );
}
