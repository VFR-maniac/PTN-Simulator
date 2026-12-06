// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useLocale } from '../i18n/LocaleContext.tsx';
import type { TransientBannerMessage } from './transient_warning.ts';

export interface TransientWarningBannerProps {
  warning: TransientBannerMessage | null;
  onDismiss: () => void;
}

// 画面レイアウトを 1px も動かさず（position: fixed オーバーレイ）に一時警告・ブラウザ案内を表示するバナー。
// 戦闘ログ・履歴へは一切書き込まず、任意キー押下またはクリック／閉じるボタンで即座に消去される。
export function TransientWarningBanner({ warning, onDismiss }: TransientWarningBannerProps) {
  const { t } = useLocale();

  if (!warning) {
    return null;
  }

  return (
    <div className="transient-warn-layer" aria-live="polite" aria-atomic="true">
      <div
        className="transient-warn-banner"
        role="status"
        aria-label={t('transientWarn.aria')}
        onClick={onDismiss}
      >
        <span className="transient-warn-icon" aria-hidden="true">
          ⚠
        </span>
        <div className="transient-warn-body">
          <div className="transient-warn-headline">{warning.headline}</div>
          <div className="transient-warn-meta">
            <span className="transient-warn-detail">{warning.detail}</span>
            <span className="transient-warn-hint">{warning.dismissHint}</span>
          </div>
        </div>
        <button
          type="button"
          className="transient-warn-close"
          aria-label={t('transientWarn.closeAria')}
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
