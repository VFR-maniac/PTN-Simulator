// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  formatAreaSpecLabel,
  formatCommandActorLabel,
  formatRemainingTime,
  type RejectedCommandRecord,
  type SimulationTimeline,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, resolveLocalizedText, translate, type Locale } from '../i18n/index.ts';
import { resolveConvictSummonSpec, type CostResource } from '../schema/index.ts';
import type { ShortcutKeyEventLike } from './shortcuts.ts';
import { resolveActionLabel } from './view_helpers.ts';

// リソース不足によるコマンド不発の一時警告（ログ非残存・任意キー消去）を管理する純粋コントローラ。
// React/DOM に依存せず Vitest から直接テスト可能。

export type TransientWarningTrigger = 'edit' | 'playback';

export interface TransientResourceWarning {
  /** 同一フレーム静止・再レンダー時の重複再表示を抑止するための決定論的シグネチャ */
  signature: string;
  trigger: TransientWarningTrigger;
  primary: RejectedCommandRecord;
  extraCount: number;
  remainingClock: string;
  actorName: string;
  actionName: string;
  resourceName: string;
  headline: string;
  detail: string;
  dismissHint: string;
}

export interface TransientInfoNotice {
  signature: string;
  trigger: 'notice';
  headline: string;
  detail: string;
  dismissHint: string;
}

export type TransientBannerMessage = TransientResourceWarning | TransientInfoNotice;

const MODIFIER_ONLY_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'OS',
  'Dead',
  'Process',
  'Unidentified',
]);

/**
 * 一時警告メッセージを消去してよいキー押下かを判定する純粋関数。
 * - Shift / Control / Alt / Meta 等の修飾キー単体は無視する（false）。
 * - それ以外の任意キーは INPUT / TEXTAREA / SELECT フォーカス中も含めて即座に消去対象（true）とし、
 *   呼び出し側で preventDefault を行わず元の入力・ショートカット処理を一切阻害しない。
 */
export function isDismissableWarningKey(event: ShortcutKeyEventLike): boolean {
  const key = event.key;
  if (!key || key.trim() === '' && key !== ' ') {
    return false;
  }
  return !MODIFIER_ONLY_KEYS.has(key);
}

export function formatTransientResourceAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function resolveRejectedResourceLabel(
  resource: CostResource,
  actorId: string,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (resource === 'mark' && actorId === 'celine') {
    return translate(locale, 'resource.kind.tome');
  }
  switch (resource) {
    case 'energy':
      return translate(locale, 'resource.kind.energy');
    case 'chief_energy':
      return translate(locale, 'resource.kind.chiefEnergy');
    case 'inspiration':
      return translate(locale, 'resource.kind.inspiration');
    case 'mark':
      return translate(locale, 'resource.kind.mark');
    case 'm_value':
      return translate(locale, 'resource.kind.mValue');
    case 'none':
      return translate(locale, 'resource.kind.none');
  }
}

export function buildRejectedRecordSignature(rec: RejectedCommandRecord): string {
  const posPart =
    rec.fromPos && rec.toPos
      ? `${rec.fromPos.x},${rec.fromPos.y}->${rec.toPos.x},${rec.toPos.y}`
      : '';
  return [
    rec.commandId,
    rec.abs_f,
    rec.sub_f,
    rec.actor,
    rec.summonId ?? '',
    rec.actionId,
    rec.reason,
    rec.resource,
    formatTransientResourceAmount(rec.available),
    formatTransientResourceAmount(rec.required),
    posPart,
  ].join(':');
}

function compareRejectedOrder(a: RejectedCommandRecord, b: RejectedCommandRecord): number {
  if (a.abs_f !== b.abs_f) return a.abs_f - b.abs_f;
  if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
  return a.commandId.localeCompare(b.commandId);
}

/**
 * 編集操作前後の不発コマンド配列を比較し、新たに発生（または不足内訳が変化）した不発コマンドのみを返す。
 */
export function detectNewlyRejectedCommands(
  prevRejected: readonly RejectedCommandRecord[],
  nextRejected: readonly RejectedCommandRecord[]
): RejectedCommandRecord[] {
  if (nextRejected.length === 0) return [];
  const prevSigs = new Set(prevRejected.map(buildRejectedRecordSignature));
  const newlyAdded = nextRejected.filter((rec) => !prevSigs.has(buildRejectedRecordSignature(rec)));
  return newlyAdded.sort(compareRejectedOrder);
}

/**
 * 再生／シークによるフレーム遷移（prevFrame -> nextFrame）で到達・通過した不発コマンドを抽出する。
 * 同一フレーム静止（prevFrame === nextFrame）時は常に空配列を返し、無限再表示ループを防ぐ。
 */
export function detectReachedRejectedCommands(
  prevFrame: number,
  nextFrame: number,
  rejectedCommands: readonly RejectedCommandRecord[]
): RejectedCommandRecord[] {
  if (rejectedCommands.length === 0 || prevFrame === nextFrame) {
    return [];
  }
  const matched =
    nextFrame > prevFrame
      ? rejectedCommands.filter((rec) => rec.abs_f > prevFrame && rec.abs_f <= nextFrame)
      : rejectedCommands.filter((rec) => rec.abs_f === nextFrame);
  return matched.sort(compareRejectedOrder);
}

/**
 * 抽出された不発コマンド群から、UI 表示用の一時警告メッセージモデルを構築する。
 */
export function buildTransientResourceWarning(
  records: readonly RejectedCommandRecord[],
  sim: SimulationTimeline,
  trigger: TransientWarningTrigger,
  locale: Locale = DEFAULT_LOCALE
): TransientResourceWarning | null {
  if (records.length === 0) return null;
  // 不可分 2 人スワップ同時不発時は先頭側のみを件数カウントし、重複ノイズを抑止する
  const primaryOnly = records.filter((rec) => !rec.isSwapSecondary);
  const effectiveList = primaryOnly.length > 0 ? primaryOnly : records;
  const sorted = [...effectiveList].sort(compareRejectedOrder);
  const primary = sorted[0]!;
  const extraCount = Math.max(0, sorted.length - 1);
  const remainingClock = formatRemainingTime(primary.abs_f, sim.timeLimitF, sim.fps);
  const baseActorName = formatCommandActorLabel(
    sim.dataset,
    primary.actor,
    primary.summonId,
    locale
  );
  const actorName = primary.swapPartnerActor
    ? translate(locale, 'transientWarn.moveSwapActor', {
        actor: baseActorName,
        partner: formatCommandActorLabel(
          sim.dataset,
          primary.swapPartnerActor,
          primary.swapPartnerSummonId,
          locale
        ),
      })
    : baseActorName;
  const actionName = resolveActionLabel(sim.dataset, primary.actor, primary.actionId, locale);
  const resourceName = resolveRejectedResourceLabel(primary.resource, primary.actor, locale);
  const availableText = formatTransientResourceAmount(primary.available);
  const requiredText = formatTransientResourceAmount(primary.required);
  const deficitText = formatTransientResourceAmount(primary.deficit);

  let headline: string;
  let detail: string;

  if (primary.kind === 'summon_move_invalid') {
    const spec = primary.summonId
      ? resolveConvictSummonSpec(sim.dataset.convicts[primary.actor], primary.summonId)
      : null;
    const summonName = resolveLocalizedText(
      spec?.label,
      locale,
      undefined,
      primary.summonId ?? ''
    );
    headline =
      extraCount > 0
        ? translate(locale, 'transientWarn.summonMoveInvalidHeadlineMulti', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
            extra: extraCount,
          })
        : translate(locale, 'transientWarn.summonMoveInvalidHeadlineSingle', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
          });
    detail =
      primary.reason === 'summon_not_movable'
        ? translate(locale, 'transientWarn.summonMoveNotMovableDetail', {
            summon: summonName,
          })
        : translate(locale, 'transientWarn.summonMoveNotActiveDetail', {
            summon: summonName,
          });
  } else if (primary.kind === 'move_count') {
    headline =
      extraCount > 0
        ? translate(locale, 'transientWarn.moveCountHeadlineMulti', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
            extra: extraCount,
          })
        : translate(locale, 'transientWarn.moveCountHeadlineSingle', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
          });
    detail = translate(locale, 'transientWarn.moveCountDetail', {
      available: availableText,
    });
  } else if (primary.kind === 'move_restriction') {
    headline =
      extraCount > 0
        ? translate(locale, 'transientWarn.moveRestrictHeadlineMulti', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
            extra: extraCount,
          })
        : translate(locale, 'transientWarn.moveRestrictHeadlineSingle', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
          });
    const areaText = primary.moveRestriction
      ? formatAreaSpecLabel(primary.moveRestriction.area)
      : '';
    const anchorText =
      primary.moveRestriction?.anchor === 'board'
        ? translate(locale, 'moveRestrict.anchor.board')
        : translate(locale, 'moveRestrict.anchor.unit');
    detail = translate(locale, 'transientWarn.moveRestrictDetail', {
      fromX: primary.fromPos?.x ?? 0,
      fromY: primary.fromPos?.y ?? 0,
      toX: primary.toPos?.x ?? 0,
      toY: primary.toPos?.y ?? 0,
      area: areaText,
      anchor: anchorText,
    });
  } else {
    headline =
      extraCount > 0
        ? translate(locale, 'transientWarn.headlineMulti', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
            action: actionName,
            resource: resourceName,
            extra: extraCount,
          })
        : translate(locale, 'transientWarn.headlineSingle', {
            clock: remainingClock,
            frame: primary.abs_f,
            actor: actorName,
            action: actionName,
            resource: resourceName,
          });

    detail = translate(locale, 'transientWarn.detail', {
      available: availableText,
      required: requiredText,
      deficit: deficitText,
    });
  }

  const dismissHint = translate(locale, 'transientWarn.dismissHint');
  const signature = `${trigger}|${sorted.map(buildRejectedRecordSignature).join('|')}`;

  return {
    signature,
    trigger,
    primary,
    extraCount,
    remainingClock,
    actorName,
    actionName,
    resourceName,
    headline,
    detail,
    dismissHint,
  };
}

export function buildTransientInfoNotice(
  signature: string,
  headline: string,
  detail: string,
  locale: Locale = DEFAULT_LOCALE
): TransientInfoNotice {
  return {
    signature,
    trigger: 'notice',
    headline,
    detail,
    dismissHint: translate(locale, 'transientWarn.dismissHint'),
  };
}

/**
 * 直前に表示・消去した同一シグネチャの警告を重複再表示しないための純粋ガード。
 */
export function shouldShowTransientWarning(
  candidate: TransientResourceWarning | null,
  lastShownSignature: string | null
): candidate is TransientResourceWarning {
  if (!candidate) return false;
  return candidate.signature !== lastShownSignature;
}
