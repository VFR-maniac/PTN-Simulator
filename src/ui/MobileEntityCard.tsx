// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect } from 'react';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { TooltipAccent } from './types.ts';

export type MobileEntityKind = 'ally' | 'ally_summon' | 'enemy' | 'summon' | 'drop' | 'chief';

export interface MobileEntityCardData {
  id: string;
  kind: MobileEntityKind;
  title: string;
  badge?: string;
  accent?: TooltipAccent;
  pos?: { x: number; y: number };
  lines: readonly string[];
  enemyId?: string;
}

export interface MobileEntityCardProps {
  card: MobileEntityCardData | null;
  onClose: () => void;
  onOpenFormula?: (enemyId: string) => void;
}

export function MobileEntityCard({ card, onClose, onOpenFormula }: MobileEntityCardProps) {
  const { t } = useLocale();

  useEffect(() => {
    if (!card) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [card, onClose]);

  if (!card) {
    return null;
  }

  const kindLabel =
    card.kind === 'ally'
      ? t('mobile.entityCardKindAlly')
      : card.kind === 'ally_summon'
        ? t('mobile.entityCardKindAllySummon')
        : card.kind === 'summon'
          ? t('mobile.entityCardKindSummon')
          : card.kind === 'drop'
            ? t('mobile.entityCardKindDrop')
            : card.kind === 'chief'
              ? t('mobile.entityCardKindChief')
              : t('mobile.entityCardKindEnemy');

  return (
    <div
      className={`mobile-entity-card accent-${card.accent ?? 'cyan'}`}
      role="region"
      aria-label={t('mobile.entityCardAria')}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mobile-entity-card-head">
        <div className="mobile-entity-card-title-wrap">
          <span className={`mobile-entity-kind-tag kind-${card.kind}`}>{kindLabel}</span>
          <strong className="mobile-entity-card-title">{card.title}</strong>
          {card.badge && <span className="mobile-entity-card-badge">{card.badge}</span>}
          {card.pos && (
            <span className="mobile-entity-card-pos">
              {t('mobile.entityCardPos', { x: card.pos.x, y: card.pos.y })}
            </span>
          )}
        </div>
        <div className="mobile-entity-card-actions">
          {card.enemyId && onOpenFormula && (
            <button
              type="button"
              className="btn btn-sm btn-primary mobile-entity-formula-btn"
              onClick={() => {
                onOpenFormula(card.enemyId!);
                onClose();
              }}
            >
              {t('mobile.entityCardOpenFormula')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm mobile-entity-close-btn"
            aria-label={t('mobile.entityCardClose')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </div>
      {card.lines.length > 0 && (
        <ul className="mobile-entity-card-lines">
          {card.lines.map((line, idx) => (
            <li key={`${card.id}_line_${idx}`}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
