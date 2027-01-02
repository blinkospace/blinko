import { useState } from "react";
import { Button, InputOtp } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from '@/components/Common/Iconify/icons';
import { RootStore } from "@/store";
import { DialogStore } from "@/store/module/Dialog";
import { QRCodeSVG } from "qrcode.react";
import { PromiseCall } from "@/store/standard/PromiseState";
import { api } from "@/lib/trpc";
import { BlinkoStore } from "@/store/blinkoStore";
import { ToastPlugin } from "@/store/module/Toast/Toast";

interface TwoFactorModalProps {
  onConfirm?: (code: string) => void;
  isLoading?: boolean;
  qrCodeUrl: string;
  totpSecret: string;
}

export function Gen2FATokenModal({ qrCodeUrl, totpSecret }: TwoFactorModalProps) {
  const { t } = useTranslation();
  const blinko = RootStore.Get(BlinkoStore)
  const [code, setCode] = useState('')
  const [failed, setFailed] = useState(false)
  // Toasts disappear quickly, so also show the failure in the dialog.
  const fail = () => {
    setFailed(true)
    setCode('')
    store.totpToken = ''
  }
  const store = RootStore.Local(() => ({
    totpToken: '',
    showToken: false,
    showQRCode: false,
    setShowToken(value: boolean) {
      this.showToken = value;
    },
    setShowQRCode(value: boolean) {
      this.showQRCode = value;
    },
    async verify() {
      try {
        if (!/^\d{6}$/.test(store.totpToken)) return fail()
        // PromiseCall reports errors itself and resolves to undefined, so check each
        // step: 2FA must never be enabled with an unverified or unsaved secret.
        const verified = await PromiseCall(api.users.verify2FAToken.mutate({
          token: store.totpToken,
          secret: totpSecret
        }), { autoAlert: false })
        if (!verified) return fail()

        const secretSaved = await PromiseCall(api.config.update.mutate({
          key: 'twoFactorSecret',
          value: totpSecret
        }), { autoAlert: false })
        if (!secretSaved) return fail()

        const enabled = await PromiseCall(api.config.update.mutate({
          key: 'twoFactorEnabled',
          value: true
        }), { autoAlert: false })
        // Refresh even on failure: the server may have enabled 2FA although the
        // response was lost, and the switch must show the real state.
        blinko.config.call();
        if (!enabled) return fail()

        RootStore.Get(ToastPlugin).success(t('2fa-setup-successful'))
        RootStore.Get(DialogStore).close()
      } catch (error) {
        console.error('2FA verification failed:', error);
      }
    }
  }))

  return (
    <div className="flex flex-col gap-2 items-center">
      <Icon icon="hugeicons:authorized" width="30" height="30" />
      <div className="text-xl font-bold text-center">{t('scan-this-qr-code-with-your-authenticator-app')}</div>
      <div className="flex justify-center items-center bg-white rounded-xl p-2 w-fit margin-auto mt-2">
        <QRCodeSVG value={qrCodeUrl} size={200} />
      </div>
      <div className="text-desc text-xs text-center">{t('or-enter-this-code-manually')} {totpSecret}</div>
      <div className="text-desc text-xs text-center">{t('new-qr-code-each-time-tip')}</div>
      <InputOtp
        className="mt-2"
        length={6} radius="lg" size='lg'
        value={code}
        isInvalid={failed}
        errorMessage={failed ? t('verification-failed') : undefined}
        onValueChange={value => {
          setCode(value)
          store.totpToken = value
          setFailed(false)
        }}
        onComplete={e => {
          store.totpToken = e
          store.verify()
        }} />

      <Button
        className="mt-2"
        color="primary"
        isDisabled={code.length !== 6}
        onPress={async () => {
          await store.verify()
        }}
      >
        {t('verify')}
      </Button>
    </div >
  );
}


export const ShowGen2FATokenModal = (props: TwoFactorModalProps) => {
  RootStore.Get(DialogStore).setData({
    isOpen: true,
    size: 'lg',
    content: <Gen2FATokenModal {...props} />
  })
}

