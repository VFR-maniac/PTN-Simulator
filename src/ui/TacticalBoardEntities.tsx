// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { MutableRefObject, PointerEvent as ReactPointerEvent } from 'react';
import {
  formatRemainingTime,
  resolveWaveDisplayName,
  type AllySnapshot,
  type BattleSnapshot,
  type ResourceFrameSnapshot,
  type SimulationTimeline,
} from '../engine/index.ts';
import {
  resolveMarkLabel,
  type Locale,
} from '../i18n/index.ts';
import { useLocale, type LocaleContextValue } from '../i18n/LocaleContext.tsx';
import type { GridPos } from '../schema/index.ts';
import {
  computeStandardEnergyHudLayout,
  formatHudNumber,
  resolveAllyBoardHudModel,
  type AllyBoardHudModel,
  type BoardAllySummonToken,
  type BoardFocusRangeOverlay,
} from './board_hud.ts';
import type { MobileEntityCardData, MobileEntityKind } from './MobileEntityCard.tsx';
import {
  boardTileCenter,
  buildBoardHexPoints,
  type BoardActiveUnitDragState,
  type BoardEnemyLayout,
} from './TacticalBoardOverlays.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type { BoardActorActivityState, TooltipContent } from './types.ts';
import {
  BOARD_CELL_SIZE,
  BOARD_PAD_TOP,
  BOARD_PAD_X,
  computeAllyBadgeStackLayout,
  formatEstimatedDamage,
  getTendencyBg,
  getTendencyColor,
  getTendencyDisplayName,
  getTendencyShort,
  resolveActorName,
} from './view_helpers.ts';

const CELL_SIZE = BOARD_CELL_SIZE;
const PAD_X = BOARD_PAD_X;
const PAD_TOP = BOARD_PAD_TOP;

type TranslateFn = LocaleContextValue['t'];
type GroundDropSnapshot = NonNullable<BattleSnapshot['groundDrops']>[number];

export interface BoardTappedEntitySelection {
  kind: MobileEntityKind;
  id: string;
}

function formatBoardMarkShort(sim: SimulationTimeline, locale: Locale, tag: string): string {
  return resolveMarkLabel(tag, locale, sim.dataset.rules.mark_labels);
}

function buildEnemyTooltipAndMeta(
  layout: BoardEnemyLayout,
  sim: SimulationTimeline,
  snapshot: BattleSnapshot,
  locale: Locale,
  t: TranslateFn
): {
  isEnemySummon: boolean;
  enemyTooltip: TooltipContent;
  markDetailLines: string[];
} {
  const { enemy, markList, marksTooltip, cumMult, cumEstDmg, cumHits, hitsNow, hasHitNow } = layout;

  const coreStatusLine =
    enemy.coreState === 'broken'
      ? t('board.enemyCoreBroken', {
          sec: (enemy.breakRemainingF / sim.fps).toFixed(2),
          frames: enemy.breakRemainingF,
        })
      : enemy.coreState === 'exposed'
        ? t('board.enemyCoreExposed', {
            current: enemy.currentCores,
            max: enemy.maxExposedCores,
          })
        : enemy.hasCore
          ? t('board.enemyCoreHidden')
          : t('board.enemyCoreNone');

  const isEnemySummon = Boolean(enemy.isSummon);
  const linkedEnemyName =
    enemy.linkedEnemyId && snapshot.enemies[enemy.linkedEnemyId]
      ? snapshot.enemies[enemy.linkedEnemyId]!.name
      : (enemy.linkedEnemyId ?? '');
  const summonRoutingBadge = isEnemySummon
    ? enemy.damageRouting === 'ignore_in_score'
      ? t('board.enemySummonRoutingIgnore')
      : enemy.damageRouting === 'transfer_to_linked_enemy'
        ? t('board.enemySummonRoutingTransfer', { target: linkedEnemyName })
        : t('board.enemySummonRoutingNormal')
    : null;

  const enemyWaveInfo =
    enemy.waveId !== undefined ? sim.waveResolution.waveById[enemy.waveId] : undefined;
  const enemyTipLines: string[] = [];
  if (isEnemySummon) {
    enemyTipLines.push(
      t('board.enemySummonTipSource', {
        source: resolveActorName(sim.dataset, enemy.summonSourceUnitId ?? '', locale),
        x: enemy.gridPos.x,
        y: enemy.gridPos.y,
      })
    );
    if (enemy.damageRouting === 'ignore_in_score') {
      enemyTipLines.push(t('board.enemySummonTipRoutingIgnore'));
    } else if (enemy.damageRouting === 'transfer_to_linked_enemy') {
      enemyTipLines.push(
        t('board.enemySummonTipRoutingTransfer', { target: linkedEnemyName })
      );
    } else {
      enemyTipLines.push(t('board.enemySummonTipRoutingNormal'));
    }
    if (enemy.untargetableByNormalAttack) {
      enemyTipLines.push(t('board.enemySummonTipUntargetableNormal'));
    }
    if (enemy.remainingF !== null && enemy.remainingF !== undefined) {
      enemyTipLines.push(
        t('board.enemySummonTipRemaining', {
          rem: `${(enemy.remainingF / sim.fps).toFixed(1)}s`,
          frames: enemy.remainingF,
        })
      );
    }
  }
  if (enemyWaveInfo && !enemyWaveInfo.isImplicit) {
    enemyTipLines.push(
      t('board.enemyWaveLine', {
        wave: resolveWaveDisplayName(enemyWaveInfo, locale),
      })
    );
  }
  if (enemy.defeatedAtF !== null && enemy.defeatedAtF !== undefined) {
    enemyTipLines.push(
      t('board.enemyDefeatPlanned', {
        time: `${t('header.clockRemPrefix')} ${formatRemainingTime(
          enemy.defeatedAtF,
          sim.timeLimitF,
          sim.fps
        )}`,
        frames: enemy.defeatedAtF,
      })
    );
  }
  enemyTipLines.push(
    `${coreStatusLine}${enemy.targetable ? '' : t('board.enemyUntargetableSuffix')}`,
    cumEstDmg !== null
      ? t('board.enemyCumEstDamage', {
          dmg: formatEstimatedDamage(cumEstDmg),
          mult: cumMult.toFixed(2),
          hits: cumHits,
        })
      : t('board.enemyCumDamage', { mult: cumMult.toFixed(2), hits: cumHits })
  );
  if (hitsNow.length > 0) {
    const nowSum = hitsNow.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const hitDetails = hitsNow
      .map(
        (h) =>
          `${resolveActorName(sim.dataset, h.casterId, locale)} ×${h.effectiveMultiplier.toFixed(2)}`
      )
      .join(' / ');
    enemyTipLines.push(
      t('board.enemyCurrentHits', { sum: nowSum.toFixed(2), details: hitDetails })
    );
  }
  if (markList.length > 0) {
    enemyTipLines.push(t('board.enemyMarks', { count: markList.length, marks: marksTooltip }));
  }
  enemyTipLines.push(t('board.enemyClickHint'));

  const enemyTooltip: TooltipContent = {
    title: isEnemySummon
      ? t('board.enemySummonTipTitle', { name: enemy.name })
      : `${enemy.name} (${enemy.size}${enemy.classification === 'boss' ? ' / BOSS' : ''})`,
    badge: isEnemySummon
      ? (summonRoutingBadge ?? t('board.enemySummonBadge'))
      : enemy.coreState === 'broken'
        ? 'BREAK'
        : enemy.coreState === 'exposed'
          ? t('board.enemyCoreBadgeExposedLarge', { cores: enemy.currentCores })
          : undefined,
    lines: enemyTipLines,
    accent: isEnemySummon
      ? 'violet'
      : hasHitNow
        ? 'dmg'
        : enemy.coreState === 'broken'
          ? 'cyan'
          : enemy.coreState === 'exposed'
            ? 'amber'
            : 'dmg',
  };

  const markDetailLines = markList.map((mk) => {
    const remStr =
      mk.remainingF !== null
        ? t('board.enemyMarkRemaining', {
            sec: (mk.remainingF / sim.fps).toFixed(1),
            frames: mk.remainingF,
          })
        : t('board.enemyMarkPermanent');
    return t('board.enemyMarkLine', {
      mark: formatBoardMarkShort(sim, locale, mk.tag),
      stacks: mk.stacks,
      rem: remStr,
      source: resolveActorName(sim.dataset, mk.sourceUnitId, locale),
    });
  });

  return { isEnemySummon, enemyTooltip, markDetailLines };
}

function buildGroundDropTooltip(
  drop: GroundDropSnapshot,
  sim: SimulationTimeline,
  locale: Locale,
  t: TranslateFn
): TooltipContent {
  return {
    title: t('board.groundDropTipTitle', { name: drop.label }),
    badge: t('board.groundDropBadge'),
    lines: [
      t('board.groundDropTipSource', {
        source: resolveActorName(sim.dataset, drop.sourceUnitId, locale),
        x: drop.pos.x,
        y: drop.pos.y,
        max: drop.maxActive,
      }),
      t('board.groundDropTipHint'),
    ],
    accent: 'amber',
  };
}

function buildAllyTooltip(params: {
  ally: AllySnapshot;
  allyHud: AllyBoardHudModel;
  activity: BoardActorActivityState | undefined;
  sim: SimulationTimeline;
  resourceSnapshot: ResourceFrameSnapshot | null;
  allyRangeAuraTipMap: ReadonlyMap<string, string[]>;
  isEditMode: boolean;
  locale: Locale;
  t: TranslateFn;
}): TooltipContent {
  const {
    ally,
    allyHud,
    activity,
    sim,
    resourceSnapshot,
    allyRangeAuraTipMap,
    isEditMode,
    locale,
    t,
  } = params;
  const convict = sim.dataset.convicts[ally.convictId];
  const isCasting = activity?.mode === 'casting' || activity?.mode === 'both';
  const isResolvingHit = activity?.mode === 'resolving_hit' || activity?.mode === 'both';

  const tendencyLabel = convict
    ? getTendencyDisplayName(convict.tendency, locale)
    : t('actor.allyFallback');
  const allyTipLines: string[] = [
    `${t('board.allyTipCoords', { x: ally.pos.x, y: ally.pos.y })}${
      ally.inputLockRemainingF > 0
        ? t('board.allyTipLock', { frames: ally.inputLockRemainingF })
        : ''
    }${
      ally.cancelGuardRemainingF > 0
        ? t('board.allyTipGuard', { frames: ally.cancelGuardRemainingF })
        : ''
    }`,
  ];
  if (activity && activity.casts.length > 0) {
    for (const c of activity.casts) {
      allyTipLines.push(
        t('board.allyTipCast', {
          action: c.actionName,
          inst: c.instanceLabel ? ` ${c.instanceLabel}` : '',
          instant: c.hasInstantHit ? t('board.allyTipInstantHit') : '',
        })
      );
    }
  }
  if (activity && activity.delayedHits.length > 0) {
    for (const h of activity.delayedHits) {
      allyTipLines.push(
        t('board.allyTipDelayedHit', {
          action: h.actionName,
          inst: h.instanceLabel ? ` ${h.instanceLabel}` : '',
          time: formatRemainingTime(h.castAbsF, sim.timeLimitF, sim.fps),
          delayF: h.delayF,
        })
      );
    }
  }
  if (allyHud.standardEnergyBar) {
    const bar = allyHud.standardEnergyBar;
    allyTipLines.push(
      t('board.allyHudEgLine', {
        current: formatHudNumber(bar.current),
        max: formatHudNumber(bar.max),
      })
    );
    if (bar.maxCharges > 1 || bar.readyCharges > 1) {
      allyTipLines.push(
        t('board.allyHudEgChargesLine', {
          avail: bar.readyCharges,
          max: Math.max(bar.maxCharges, bar.readyCharges),
          cost: formatHudNumber(bar.chargeCost),
        })
      );
    }
    if (bar.isAttackRegenOnly) {
      allyTipLines.push(
        bar.energyGainOnNormalAttack > 0
          ? t('board.allyHudAttackRegenLine', {
              gain: formatHudNumber(bar.energyGainOnNormalAttack),
            })
          : t('board.allyHudNoPassiveRegenLine')
      );
    }
    if (resourceSnapshot) {
      const unitCoreRefunds = resourceSnapshot.gainEventsUpToFrame.filter(
        (ev) => ev.kind === 'core_break_refund' && ev.targetUnitId === allyHud.unitId
      );
      for (const ev of unitCoreRefunds.slice(-2)) {
        allyTipLines.push(
          t('board.allyHudCoreBreakRefundLine', {
            frame: ev.abs_f,
            applied: formatHudNumber(ev.appliedAmount),
            amount: formatHudNumber(ev.amount),
          })
        );
      }
    }
    if (bar.overflowPool) {
      allyTipLines.push(
        bar.overflowPool.disabled
          ? t('board.allyHudOverflowOffLine')
          : t('board.allyHudOverflowLine', {
              stored: bar.overflowPool.stored.toFixed(1),
              max: formatHudNumber(bar.overflowPool.maxStorage),
            })
      );
    }
  }
  if (allyHud.sideGauge) {
    const sg = allyHud.sideGauge;
    const sideLabel =
      sg.resourceType === 'm_value'
        ? t('resource.kind.mValue')
        : sg.resourceType === 'inspiration'
          ? t('resource.kind.inspiration')
          : sg.resourceType === 'book'
            ? t('resource.kind.tome')
            : sg.resourceType === 'mark'
              ? t('resource.kind.mark')
              : sg.resourceType;
    allyTipLines.push(
      sg.max > 0
        ? t('board.allyHudSideLine', {
            label: sideLabel,
            current: sg.valueText,
            max: formatHudNumber(sg.max),
          })
        : t('board.allyHudSideNoCapLine', {
            label: sideLabel,
            current: sg.valueText,
          })
    );
  }
  for (const topBadge of allyHud.topBadges) {
    if (topBadge.kind === 'mobile_token') {
      allyTipLines.push(t('board.allyHudTokenLine', { label: topBadge.fullLabel }));
    } else if (topBadge.kind === 'token_linger') {
      const remF = topBadge.remainingF ?? 0;
      allyTipLines.push(
        t('board.allyHudTokenLingerLine', {
          label: topBadge.fullLabel,
          remF,
          sec: (remF / Math.max(1, sim.fps)).toFixed(1),
        })
      );
    } else if (topBadge.kind === 'state_marker') {
      allyTipLines.push(t('board.allyHudMarkerLine', { label: topBadge.fullLabel }));
    } else if (topBadge.kind === 'state_marker_promoted') {
      const remF = topBadge.remainingF ?? 0;
      allyTipLines.push(
        t('board.allyHudMarkerPromotedLine', {
          label: topBadge.fullLabel,
          remF,
          sec: (remF / Math.max(1, sim.fps)).toFixed(1),
        })
      );
    } else {
      allyTipLines.push(t('board.allyHudStatusLine', { label: topBadge.fullLabel }));
    }
  }
  if (ally.hpState) {
    const hp = ally.hpState;
    const showHpDetails =
      hp.drainPctPerSec > 0 ||
      hp.cumulativeHpDrained > 0 ||
      hp.overflowHealAtkTotal > 0 ||
      hp.overflowHealTotal > 0 ||
      hp.drainTriggerStacks > 0 ||
      allyHud.topBadges.some(
        (b) => b.kind === 'state_marker' || b.kind === 'state_marker_promoted'
      );
    if (showHpDetails) {
      allyTipLines.push(
        t('board.allyHudHpLine', {
          current: Math.round(hp.currentHp).toLocaleString(),
          max: Math.round(hp.maxHp).toLocaleString(),
          drained: Math.round(hp.cumulativeHpDrained).toLocaleString(),
        })
      );
      if (hp.drainTriggerStacks > 0 || hp.drainTriggerMaxStacks > 0) {
        allyTipLines.push(
          t('board.allyHudDrainStackLine', {
            stacks: hp.drainTriggerStacks,
            max: hp.drainTriggerMaxStacks || 10,
          })
        );
      }
      if (hp.overflowHealAtkTotal > 0 || hp.overflowHealTotal > 0) {
        allyTipLines.push(
          t('board.allyHudOverflowAtkLine', {
            atk: hp.overflowHealAtkTotal.toFixed(1),
            overflow: Math.round(hp.overflowHealTotal).toLocaleString(),
          })
        );
      }
    }
  }
  const extraRangeAuraLines = allyRangeAuraTipMap.get(ally.convictId);
  if (extraRangeAuraLines && extraRangeAuraLines.length > 0) {
    for (const line of extraRangeAuraLines) {
      allyTipLines.push(line);
    }
  }
  allyTipLines.push(isEditMode ? t('board.allyTipEditHint') : t('board.allyTipClickHint'));

  return {
    title: t('board.allyTitle', { name: ally.name, tendency: tendencyLabel }),
    badge:
      isResolvingHit && isCasting
        ? t('board.allyBadgeBoth')
        : isResolvingHit
          ? t('board.allyBadgeDelayed')
          : isCasting
            ? t('board.allyBadgeCast')
            : undefined,
    lines: allyTipLines,
    accent: isResolvingHit ? 'amber' : isCasting ? 'cyan' : 'emerald',
  };
}

function buildAllySummonTooltip(
  token: BoardAllySummonToken,
  sim: SimulationTimeline,
  t: TranslateFn
): TooltipContent {
  const summonTipLines: string[] = [
    t('board.allySummonTipOwner', {
      owner: token.ownerName,
      x: token.pos.x,
      y: token.pos.y,
    }),
    token.isPermanent
      ? t('board.allySummonTipPermanent')
      : t('board.allySummonTipRemaining', {
          sec: ((token.remainingF ?? 0) / Math.max(1, sim.fps)).toFixed(1),
          frames: token.remainingF ?? 0,
        }),
  ];
  for (const aura of token.activeAuras) {
    summonTipLines.push(
      t('board.allySummonTipAuraActive', {
        label: aura.label,
        area: aura.areaLabel,
        maxStacks: aura.maxStacks,
      })
    );
  }
  for (const aura of token.inactiveAuras) {
    summonTipLines.push(
      t('board.allySummonTipAuraInactive', {
        label: aura.label,
        reason: aura.inactiveReason ?? '',
      })
    );
  }
  if (token.movable) {
    summonTipLines.push(t('board.allySummonTipMovableHint'));
  }
  summonTipLines.push(t('board.allySummonTipClickHint'));

  return {
    title: t('board.allySummonTipTitle', { name: token.name }),
    badge: t('board.allySummonBadge'),
    lines: summonTipLines,
    accent: 'emerald',
  };
}

// 盤面エンティティのツールチップ構築ロジックと単一ソースでモバイルタップ詳細カードデータを同期解決する
export function resolveBoardTappedCardData(params: {
  tappedEntity: BoardTappedEntitySelection | null;
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  resourceSnapshot: ResourceFrameSnapshot | null;
  overlapBossLayouts: readonly BoardEnemyLayout[];
  regularEnemyLayouts: readonly BoardEnemyLayout[];
  actorActivities: Record<string, BoardActorActivityState>;
  allyRangeAuraTipMap: ReadonlyMap<string, string[]>;
  boardAllySummons: readonly BoardAllySummonToken[];
  isEditMode: boolean;
  locale: Locale;
  t: TranslateFn;
}): MobileEntityCardData | null {
  const {
    tappedEntity,
    sim,
    snapshot,
    resourceSnapshot,
    overlapBossLayouts,
    regularEnemyLayouts,
    actorActivities,
    allyRangeAuraTipMap,
    boardAllySummons,
    isEditMode,
    locale,
    t,
  } = params;
  if (!tappedEntity) {
    return null;
  }

  if (tappedEntity.kind === 'enemy' || tappedEntity.kind === 'summon') {
    const layout =
      overlapBossLayouts.find((l) => l.enemy.instanceId === tappedEntity.id) ??
      regularEnemyLayouts.find((l) => l.enemy.instanceId === tappedEntity.id);
    if (!layout) return null;
    const { isEnemySummon, enemyTooltip } = buildEnemyTooltipAndMeta(
      layout,
      sim,
      snapshot,
      locale,
      t
    );
    return {
      id: layout.enemy.instanceId,
      kind: isEnemySummon ? 'summon' : 'enemy',
      title: enemyTooltip.title,
      badge: enemyTooltip.badge,
      accent: enemyTooltip.accent,
      pos: layout.enemy.pos,
      lines: enemyTooltip.lines ?? [],
      enemyId: isEnemySummon ? undefined : layout.enemy.instanceId,
    };
  }

  if (tappedEntity.kind === 'drop') {
    const drop = (snapshot.groundDrops ?? []).find((d) => d.instanceId === tappedEntity.id);
    if (!drop) return null;
    const dropTooltip = buildGroundDropTooltip(drop, sim, locale, t);
    return {
      id: drop.instanceId,
      kind: 'drop',
      title: dropTooltip.title,
      badge: dropTooltip.badge,
      accent: dropTooltip.accent,
      pos: drop.pos,
      lines: dropTooltip.lines ?? [],
    };
  }

  if (tappedEntity.kind === 'ally') {
    const ally = snapshot.allies[tappedEntity.id];
    if (!ally) return null;
    const convict = sim.dataset.convicts[ally.convictId];
    const unitResource = resourceSnapshot?.units[ally.convictId];
    const allyHud = resolveAllyBoardHudModel({
      unitId: ally.convictId,
      convict,
      allySnapshot: ally,
      unitResource,
      battleSnapshot: snapshot,
      resourceSnapshot,
      dataset: sim.dataset,
      locale,
    });
    const allyTooltip = buildAllyTooltip({
      ally,
      allyHud,
      activity: actorActivities[ally.convictId],
      sim,
      resourceSnapshot,
      allyRangeAuraTipMap,
      isEditMode,
      locale,
      t,
    });
    return {
      id: ally.convictId,
      kind: 'ally',
      title: allyTooltip.title,
      badge: allyTooltip.badge,
      accent: allyTooltip.accent,
      pos: ally.pos,
      lines: allyTooltip.lines ?? [],
    };
  }

  if (tappedEntity.kind === 'ally_summon') {
    const token = boardAllySummons.find((s) => s.instanceId === tappedEntity.id);
    if (!token) return null;
    const summonTooltip = buildAllySummonTooltip(token, sim, t);
    return {
      id: token.instanceId,
      kind: 'ally_summon',
      title: summonTooltip.title,
      badge: summonTooltip.badge,
      accent: summonTooltip.accent,
      pos: token.pos,
      lines: summonTooltip.lines ?? [],
    };
  }

  return null;
}

export interface TacticalBoardEntitiesProps {
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  resourceSnapshot: ResourceFrameSnapshot | null;
  overlapBossLayouts: readonly BoardEnemyLayout[];
  regularEnemyLayouts: readonly BoardEnemyLayout[];
  actorActivities: Record<string, BoardActorActivityState>;
  allyRangeAuraTipMap: ReadonlyMap<string, string[]>;
  boardAllySummons: readonly BoardAllySummonToken[];
  focusRangeOverlay: BoardFocusRangeOverlay;
  selectedAllyId: string | null;
  hoveredSourceUnitId: string | null;
  hoveredCommandId: string | null;
  isEditMode: boolean;
  isMobileViewport: boolean;
  activeEditorActorId: string | null;
  unitDrag: BoardActiveUnitDragState | null;
  previewMatchedAllyId: string | null;
  suppressAllyClickUntilRef: MutableRefObject<number>;
  shouldUseTapCard: () => boolean;
  onSetTappedEntity: (entity: BoardTappedEntitySelection) => void;
  onSelectEnemy: (enemyId: string) => void;
  onSelectAlly: (allyId: string) => void;
  onSelectAllySummon: (summonInstanceId: string) => void;
  onToggleActiveEditorActor?: (actorId: string) => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
  onHoverAllySummon: (summonInstanceId: string | null) => void;
  onAllyPointerDown: (e: ReactPointerEvent<SVGGElement>, unitId: string, fromPos: GridPos) => void;
  onAllySummonPointerDown: (
    e: ReactPointerEvent<SVGGElement>,
    token: BoardAllySummonToken
  ) => void;
}

export function TacticalBoardEntities({
  sim,
  snapshot,
  resourceSnapshot,
  overlapBossLayouts,
  regularEnemyLayouts,
  actorActivities,
  allyRangeAuraTipMap,
  boardAllySummons,
  focusRangeOverlay,
  selectedAllyId,
  hoveredSourceUnitId,
  hoveredCommandId,
  isEditMode,
  isMobileViewport,
  activeEditorActorId,
  unitDrag,
  previewMatchedAllyId,
  suppressAllyClickUntilRef,
  shouldUseTapCard,
  onSetTappedEntity,
  onSelectEnemy,
  onSelectAlly,
  onSelectAllySummon,
  onToggleActiveEditorActor,
  onHoverSource,
  onHoverCommand,
  onHoverAllySummon,
  onAllyPointerDown,
  onAllySummonPointerDown,
}: TacticalBoardEntitiesProps) {
  const { locale, t } = useLocale();
  const tooltip = useTooltip();
  const formatMarkShort = (tag: string): string => formatBoardMarkShort(sim, locale, tag);

  return (
    <>
      {/* 4. 敵インスタンス（巨大ボス情報カード → 通常敵コマ。味方コマより下層に配置して味方D&D/スワップを最優先確保） */}
      {[...overlapBossLayouts, ...regularEnemyLayouts].map((layout) => {
        const {
          enemy,
          ex,
          ey,
          ew,
          eh,
          isLargeBox,
          isSelected,
          isHovered,
          markList,
          visibleMarks,
          hiddenMarkCount,
          cumHits,
          hasHitNow,
          nameFontSize,
          nameBaselineY,
          coreRect,
          untargetableRect,
          cumRect,
          markStripRect,
          cumBadgeText,
        } = layout;

        const borderColor = hasHitNow
          ? '#fb7185'
          : isSelected
            ? '#38bdf8'
            : isHovered
              ? '#fde047'
              : enemy.coreState === 'broken'
                ? '#38bdf8'
                : enemy.coreState === 'exposed'
                  ? '#fb923c'
                  : '#e11d48';

        const { isEnemySummon, enemyTooltip, markDetailLines } = buildEnemyTooltipAndMeta(
          layout,
          sim,
          snapshot,
          locale,
          t
        );

        return (
          <g
            key={enemy.instanceId}
            opacity={enemy.targetable ? 1 : 0.48}
            style={{ cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation();
              if (shouldUseTapCard()) {
                onSetTappedEntity({
                  kind: isEnemySummon ? 'summon' : 'enemy',
                  id: enemy.instanceId,
                });
                if (!isMobileViewport) {
                  onSelectEnemy(enemy.instanceId);
                }
              } else {
                onSelectEnemy(enemy.instanceId);
              }
            }}
            onMouseEnter={() => onHoverSource(enemy.instanceId)}
            onMouseLeave={() => onHoverSource(null)}
            {...tooltip.bind(enemyTooltip, { includeFocus: false })}
          >
            {hasHitNow && (
              <rect
                x={ex - 5}
                y={ey - 5}
                width={ew + 10}
                height={eh + 10}
                rx={12}
                fill="rgba(251, 113, 133, 0.16)"
                stroke="#fb7185"
                strokeWidth={3.2}
                strokeOpacity={0.95}
              />
            )}
            <rect
              x={ex}
              y={ey}
              width={ew}
              height={eh}
              rx={8}
              fill={
                isEnemySummon
                  ? hasHitNow
                    ? '#3b245e'
                    : '#1f1638'
                  : hasHitNow
                    ? enemy.coreState === 'broken'
                      ? '#2b243b'
                      : '#431826'
                    : enemy.coreState === 'broken'
                      ? '#12293e'
                      : '#2a141f'
              }
              stroke={isEnemySummon ? (hasHitNow ? '#c084fc' : '#a78bfa') : borderColor}
              strokeWidth={hasHitNow ? 2.6 : 2}
              strokeDasharray={isEnemySummon ? '5 3' : undefined}
            />

            {/* 敵扱い召喚物コーナー識別バッジ */}
            {isEnemySummon && (
              <g style={{ pointerEvents: 'none' }}>
                <rect
                  x={ex + 3}
                  y={ey + 3}
                  width={26}
                  height={12}
                  rx={3}
                  fill="rgba(109, 40, 217, 0.9)"
                  stroke="#c4b5fd"
                  strokeWidth={0.9}
                />
                <text
                  x={ex + 16}
                  y={ey + 11.4}
                  textAnchor="middle"
                  fontSize="7.6"
                  fontWeight="800"
                  fill="#f5f3ff"
                >
                  {t('board.enemySummonBadge')}
                </text>
              </g>
            )}

            {/* 敵名（動的フォントサイズで文字切れ防止） */}
            <text
              x={ex + ew / 2}
              y={nameBaselineY}
              textAnchor="middle"
              fontSize={nameFontSize}
              fontWeight="700"
              fill="#ffe4e6"
            >
              {enemy.name}
            </text>

            {/* 未索敵バッジ */}
            {untargetableRect && (
              <g>
                <rect
                  x={untargetableRect.x}
                  y={untargetableRect.y}
                  width={untargetableRect.width}
                  height={untargetableRect.height}
                  rx={4}
                  fill="#0f172a"
                  stroke="#94a3b8"
                  strokeWidth={1}
                />
                <text
                  x={untargetableRect.x + untargetableRect.width / 2}
                  y={untargetableRect.y + untargetableRect.height * 0.72}
                  textAnchor="middle"
                  fontSize={isLargeBox ? '9.8' : '9'}
                  fontWeight="700"
                  fill="#cbd5e1"
                >
                  {t('board.enemyUntargetable')}
                </text>
              </g>
            )}

            {/* コア状態バッジ */}
            {coreRect && (
              <g>
                <rect
                  x={coreRect.x}
                  y={coreRect.y}
                  width={coreRect.width}
                  height={coreRect.height}
                  rx={5}
                  fill={
                    enemy.coreState === 'broken'
                      ? 'rgba(56, 189, 248, 0.28)'
                      : enemy.coreState === 'exposed'
                        ? 'rgba(251, 146, 60, 0.28)'
                        : 'rgba(100, 116, 139, 0.25)'
                  }
                  stroke={
                    enemy.coreState === 'broken'
                      ? '#38bdf8'
                      : enemy.coreState === 'exposed'
                        ? '#fb923c'
                        : '#64748b'
                  }
                  strokeWidth={1.2}
                />
                <text
                  x={coreRect.x + coreRect.width / 2}
                  y={coreRect.y + coreRect.height * 0.7}
                  textAnchor="middle"
                  fontSize={isLargeBox ? '10.8' : '8.8'}
                  fontWeight="700"
                  fill={
                    enemy.coreState === 'broken'
                      ? '#bae6fd'
                      : enemy.coreState === 'exposed'
                        ? '#fed7aa'
                        : '#94a3b8'
                  }
                >
                  {enemy.coreState === 'broken'
                    ? isLargeBox
                      ? t('board.enemyCoreBadgeBrokenLarge', {
                          sec: (enemy.breakRemainingF / sim.fps).toFixed(1),
                        })
                      : t('board.enemyCoreBadgeBrokenSmall', {
                          sec: (enemy.breakRemainingF / sim.fps).toFixed(0),
                        })
                    : enemy.coreState === 'exposed'
                      ? isLargeBox
                        ? t('board.enemyCoreBadgeExposedLarge', { cores: enemy.currentCores })
                        : `◆${enemy.currentCores}`
                      : isLargeBox
                        ? t('board.enemyCoreBadgeHiddenLarge')
                        : t('board.enemyCoreBadgeHiddenSmall')}
                </text>
              </g>
            )}

            {/* 累積ダメージバッジ（常時表示・0 Hit時は控えめ表示） */}
            <g>
              <rect
                x={cumRect.x}
                y={cumRect.y}
                width={cumRect.width}
                height={cumRect.height}
                rx={4}
                fill={
                  hasHitNow
                    ? 'rgba(249, 115, 22, 0.36)'
                    : cumHits > 0
                      ? 'rgba(249, 115, 22, 0.22)'
                      : 'rgba(15, 23, 42, 0.56)'
                }
                stroke={
                  hasHitNow
                    ? '#fb923c'
                    : cumHits > 0
                      ? 'rgba(251, 146, 60, 0.68)'
                      : 'rgba(71, 85, 105, 0.6)'
                }
                strokeWidth={hasHitNow ? 1.4 : 1}
              />
              <text
                x={cumRect.x + cumRect.width / 2}
                y={cumRect.y + cumRect.height * 0.7}
                textAnchor="middle"
                fontSize={isLargeBox ? '10.8' : enemy.hasCore ? '8.4' : '9'}
                fontWeight="700"
                fill={
                  isEnemySummon && enemy.damageRouting === 'ignore_in_score'
                    ? '#ddd6fe'
                    : cumHits > 0
                      ? '#ffedd5'
                      : '#8496b5'
                }
              >
                {isEnemySummon && enemy.damageRouting === 'ignore_in_score'
                  ? t('board.enemySummonRoutingIgnore')
                  : cumBadgeText}
              </text>
            </g>

            {/* 付与済みマーク（コマ境界内に必ず収め、超過時は +N バッジ＋カスタムツールチップへ集約） */}
            {markStripRect && visibleMarks.length > 0 && (
              <g
                {...tooltip.bind(
                  {
                    title: t('board.enemyMarkHeader', {
                      name: enemy.name,
                      count: markList.length,
                    }),
                    badge: 'MARKS',
                    lines: markDetailLines,
                    accent: 'cyan',
                  },
                  { stopPropagation: true, includeFocus: false }
                )}
              >
                {(() => {
                  const gap = isLargeBox ? 3 : 2;
                  const overflowW = hiddenMarkCount > 0 ? (isLargeBox ? 28 : 20) : 0;
                  const availW = markStripRect.width - (hiddenMarkCount > 0 ? overflowW + gap : 0);
                  const count = visibleMarks.length;
                  const pillW = Math.min(
                    isLargeBox ? 64 : availW,
                    (availW - gap * (count - 1)) / Math.max(1, count)
                  );
                  const fontSize = isLargeBox ? 9.8 : enemy.hasCore ? 8.2 : 9.4;

                  return (
                    <>
                      {visibleMarks.map((mk, idx) => {
                        const bx = markStripRect.x + idx * (pillW + gap);
                        const isFreeze = mk.tag.includes('freeze');
                        const isBurn = mk.tag.includes('burn');
                        const isWeakspot = mk.tag === 'weakspot';
                        return (
                          <g key={mk.tag}>
                            <rect
                              x={bx}
                              y={markStripRect.y}
                              width={pillW}
                              height={markStripRect.height}
                              rx={4}
                              fill={
                                isFreeze
                                  ? 'rgba(56, 189, 248, 0.3)'
                                  : isBurn
                                    ? 'rgba(251, 113, 133, 0.32)'
                                    : isWeakspot
                                      ? 'rgba(245, 158, 11, 0.34)'
                                      : 'rgba(192, 132, 252, 0.3)'
                              }
                              stroke={
                                isFreeze
                                  ? '#38bdf8'
                                  : isBurn
                                    ? '#fb7185'
                                    : isWeakspot
                                      ? '#f59e0b'
                                      : '#c084fc'
                              }
                              strokeWidth={1}
                            />
                            <text
                              x={bx + pillW / 2}
                              y={markStripRect.y + markStripRect.height * 0.7}
                              textAnchor="middle"
                              fontSize={fontSize}
                              fontWeight="700"
                              fill="#f8fafc"
                            >
                              {formatMarkShort(mk.tag)}×{mk.stacks}
                            </text>
                          </g>
                        );
                      })}
                      {hiddenMarkCount > 0 && (
                        <g>
                          <rect
                            x={markStripRect.x + count * (pillW + gap)}
                            y={markStripRect.y}
                            width={overflowW}
                            height={markStripRect.height}
                            rx={4}
                            fill="rgba(15, 23, 42, 0.9)"
                            stroke="#94a3b8"
                            strokeWidth={1}
                          />
                          <text
                            x={markStripRect.x + count * (pillW + gap) + overflowW / 2}
                            y={markStripRect.y + markStripRect.height * 0.7}
                            textAnchor="middle"
                            fontSize={isLargeBox ? 9.5 : 8.5}
                            fontWeight="700"
                            fill="#e2e8f0"
                          >
                            +{hiddenMarkCount}
                          </text>
                        </g>
                      )}
                    </>
                  );
                })()}
              </g>
            )}
          </g>
        );
      })}

      {/* 4.5. 選択・ホバー中の敵輪郭（敵重複時でも背面の選択対象を明確に判別できる非遮蔽リング） */}
      {regularEnemyLayouts.map((layout) => {
        if (!layout.isSelected && !layout.isHovered) {
          return null;
        }
        const ringColor = layout.isSelected ? '#38bdf8' : '#fde047';
        return (
          <rect
            key={`enemy-outline-${layout.enemy.instanceId}`}
            x={layout.ex - 3}
            y={layout.ey - 3}
            width={layout.ew + 6}
            height={layout.eh + 6}
            rx={10}
            fill="none"
            stroke={ringColor}
            strokeWidth={layout.isSelected ? 2.8 : 2.3}
            strokeDasharray={layout.isSelected ? undefined : '6 3'}
            strokeOpacity={0.95}
            style={{ pointerEvents: 'none' }}
          />
        );
      })}

      {/* 4.7. 地面ドロップオブジェクト（例: 【平和の羽】・踏破回収トリガー） */}
      {(snapshot.groundDrops ?? []).map((drop, dIdx) => {
        const tileX = PAD_X + drop.pos.x * CELL_SIZE;
        const tileY = PAD_TOP + drop.pos.y * CELL_SIZE;
        // 同マスに複数枚重なる場合は左下へわずかにずらして識別可能にする
        const sameTileBefore = (snapshot.groundDrops ?? [])
          .slice(0, dIdx)
          .filter((other) => other.pos.x === drop.pos.x && other.pos.y === drop.pos.y).length;
        const markerCx = tileX + CELL_SIZE - 16 - sameTileBefore * 16;
        const markerCy = tileY + CELL_SIZE - 15;
        const dropTooltip = buildGroundDropTooltip(drop, sim, locale, t);
        return (
          <g
            key={drop.instanceId}
            style={{ cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation();
              if (shouldUseTapCard()) {
                onSetTappedEntity({ kind: 'drop', id: drop.instanceId });
              }
            }}
            {...tooltip.bind(dropTooltip, { stopPropagation: true, includeFocus: false })}
          >
            <polygon
              points={`${markerCx},${markerCy - 11} ${markerCx + 11},${markerCy} ${markerCx},${markerCy + 11} ${markerCx - 11},${markerCy}`}
              fill="rgba(251, 191, 36, 0.92)"
              stroke="#fef3c7"
              strokeWidth={1.6}
            />
            <text
              x={markerCx}
              y={markerCy + 3.4}
              textAnchor="middle"
              fontSize="8.5"
              fontWeight="800"
              fill="#451a03"
              style={{ pointerEvents: 'none' }}
            >
              {t('board.groundDropBadge')}
            </text>
          </g>
        );
      })}

      {/* 5. 味方コンビクト（円内特化エンブレム＋下部ピルでフルネーム見切れゼロ表示・発動/遅延着弾バッジ分離） */}
      {Object.values(snapshot.allies).map((ally) => {
        const convict = sim.dataset.convicts[ally.convictId];
        const color = getTendencyColor(convict?.tendency);
        const bg = getTendencyBg(convict?.tendency);
        const emblem = getTendencyShort(convict?.tendency, locale);
        const { cx, cy } = boardTileCenter(ally.pos.x, ally.pos.y);
        const circleCy = cy - 4;
        const unitResource = resourceSnapshot?.units[ally.convictId];
        const allyHud: AllyBoardHudModel = resolveAllyBoardHudModel({
          unitId: ally.convictId,
          convict,
          allySnapshot: ally,
          unitResource,
          battleSnapshot: snapshot,
          resourceSnapshot,
          dataset: sim.dataset,
          locale,
        });
        const isSelected = selectedAllyId === ally.convictId;
        const activity = actorActivities[ally.convictId];
        const isCasting = activity?.mode === 'casting' || activity?.mode === 'both';
        const isResolvingHit = activity?.mode === 'resolving_hit' || activity?.mode === 'both';
        const isCommandHovered =
          hoveredCommandId !== null &&
          Boolean(
            activity?.casts.some((c) => c.commandId === hoveredCommandId) ||
              activity?.delayedHits.some((h) => h.commandId === hoveredCommandId)
          );
        const isHovered = hoveredSourceUnitId === ally.convictId || isCommandHovered;

        const primaryCast = activity?.casts[0];
        const primaryDelayed =
          activity?.delayedHits.find((h) => h.hasDamage) ?? activity?.delayedHits[0];

        const castBadgeText = primaryCast
          ? primaryCast.instanceLabel
            ? t('board.allyCastBadgeInst', { inst: primaryCast.instanceLabel })
            : t('board.allyCastBadge')
          : t('board.allyCastBadge');
        const isAsciiCast = /^[\x20-\x7e]+$/.test(castBadgeText);
        const castBadgeW = Math.max(
          36,
          Math.ceil(castBadgeText.length * (isAsciiCast ? 6.2 : 8.4) + 10)
        );

        const hitBadgeText = primaryDelayed
          ? t('board.allyHitBadgeDelayed', { delayF: primaryDelayed.delayF })
          : t('board.allyHitBadge');
        const isAsciiHit = /^[\x20-\x7e]+$/.test(hitBadgeText);
        const hitBadgeW = Math.max(
          58,
          Math.ceil(hitBadgeText.length * (isAsciiHit ? 5.6 : 6.5) + 10)
        );

        // 上部バッジの縦積み位置（着弾 → 発動 → LOCK の順に重なりゼロ・y=0 上端クリップ防止を純粋算出で保証）
        const { hitBadgeY, castBadgeY, lockBadgeY } = computeAllyBadgeStackLayout({
          tileY: ally.pos.y,
          hasDelayedHit: isResolvingHit,
          hasCast: isCasting,
          hasLock: ally.inputLockRemainingF > 0,
        });

        const isEditorActive = isEditMode && activeEditorActorId === ally.convictId;
        const isBeingDragged =
          unitDrag !== null && !unitDrag.summonId && unitDrag.unitId === ally.convictId;
        const isPreviewTargetAlly = previewMatchedAllyId === ally.convictId;
        const isLinkedSummonOwner =
          !focusRangeOverlay.isSuppressed &&
          focusRangeOverlay.linkedOwnerUnitId === ally.convictId;

        const allyTooltip = buildAllyTooltip({
          ally,
          allyHud,
          activity,
          sim,
          resourceSnapshot,
          allyRangeAuraTipMap,
          isEditMode,
          locale,
          t,
        });

        const nameLen = ally.name.length;
        const isAsciiAlly = /^[\x20-\x7e]+$/.test(ally.name);
        const nameFontSize = isAsciiAlly
          ? nameLen <= 7
            ? 9.6
            : nameLen <= 10
              ? 8.8
              : 8.0
          : nameLen <= 5
            ? 10
            : nameLen <= 7
              ? 9
              : 8.2;
        const charWidth = isAsciiAlly ? nameFontSize * 0.66 : nameFontSize + 0.8;
        const pillW = Math.max(
          52,
          Math.min(CELL_SIZE + 18, Math.ceil(nameLen * charWidth + 12))
        );
        const pillH = 17;
        const pillY = cy + 12;

        return (
          <g
            key={ally.convictId}
            opacity={isBeingDragged ? 0.55 : 1}
            style={{
              cursor: isEditMode ? (isBeingDragged ? 'grabbing' : 'grab') : 'pointer',
              touchAction: isEditMode ? 'none' : undefined,
            }}
            onPointerDown={(e) => onAllyPointerDown(e, ally.convictId, ally.pos)}
            onClick={(e) => {
              e.stopPropagation();
              if (performance.now() < suppressAllyClickUntilRef.current) {
                suppressAllyClickUntilRef.current = 0;
                return;
              }
              if (isEditMode && onToggleActiveEditorActor) {
                onToggleActiveEditorActor(ally.convictId);
              }
              if (shouldUseTapCard()) {
                onSetTappedEntity({ kind: 'ally', id: ally.convictId });
              }
              onSelectAlly(ally.convictId);
            }}
            onMouseEnter={() => {
              onHoverSource(ally.convictId);
              const activeCmdId = primaryDelayed?.commandId ?? primaryCast?.commandId ?? null;
              if (activeCmdId) {
                onHoverCommand(activeCmdId);
              }
            }}
            onMouseLeave={() => {
              onHoverSource(null);
              onHoverCommand(null);
            }}
            {...tooltip.bind(allyTooltip, { includeFocus: false })}
          >
            {isEditorActive && (
              <>
                <circle
                  cx={cx}
                  cy={circleCy}
                  r={26.5}
                  fill="rgba(56, 189, 248, 0.16)"
                  stroke="#38bdf8"
                  strokeWidth={2.8}
                />
                <circle
                  cx={cx}
                  cy={circleCy}
                  r={23}
                  fill="none"
                  stroke="#fde047"
                  strokeWidth={1.6}
                  strokeDasharray="5 3"
                />
              </>
            )}
            {isLinkedSummonOwner && (
              <circle
                cx={cx}
                cy={circleCy}
                r={25}
                fill="none"
                stroke={color}
                strokeWidth={2.2}
                strokeDasharray="5 3"
                strokeOpacity={0.92}
                style={{ pointerEvents: 'none' }}
              />
            )}
            {isPreviewTargetAlly && (
              <circle
                cx={cx}
                cy={circleCy}
                r={27}
                fill="rgba(251, 191, 36, 0.24)"
                stroke="#fde047"
                strokeWidth={3}
              />
            )}
            {(isHovered || (isSelected && !isEditorActive)) && (
              <circle
                cx={cx}
                cy={circleCy}
                r={23.5}
                fill={isHovered ? 'rgba(253, 224, 71, 0.24)' : 'rgba(56, 189, 248, 0.18)'}
                stroke={isHovered ? '#fde047' : '#38bdf8'}
                strokeWidth={2.4}
              />
            )}
            {isCasting && (
              <circle
                cx={cx}
                cy={circleCy}
                r={20.5}
                fill="none"
                stroke="#38bdf8"
                strokeWidth={2.2}
                strokeDasharray="4 2"
              />
            )}
            {isResolvingHit && (
              <circle
                cx={cx}
                cy={circleCy}
                r={isCasting ? 22.8 : 20.5}
                fill="none"
                stroke="#fb923c"
                strokeWidth={2.2}
                strokeDasharray={isCasting ? '2 2' : '4 2'}
              />
            )}
            <circle cx={cx} cy={circleCy} r={16} fill={bg} stroke={color} strokeWidth={2.2} />
            <text
              x={cx}
              y={circleCy + (emblem.length >= 3 ? 3.4 : 4.2)}
              textAnchor="middle"
              fontSize={emblem.length >= 3 ? '9.4' : '12'}
              fontWeight="700"
              fill={color}
            >
              {emblem}
            </text>

            {/* オンユニット常時リソース HUD（頭上中央 EG 1チャージ進捗横バー＋右側チャージ完了アイコン / 左隣サークル・スタックゲージ / 上側トークン・状態チップ） */}
            {allyHud.hasAnyHud &&
              (() => {
                // 実機準拠の一貫した頭上視線位置（通常 EG / 固有リソース単独 / 両持ちで縦位置を完全統一）
                const hudPlateY = cy - 35.5;
                const hasOverflowSub = Boolean(allyHud.standardEnergyBar?.overflowPool);
                const hudPlateH = hasOverflowSub ? 15.5 : 13.5;
                const hudCenterY = hudPlateY + hudPlateH / 2;
                const sg = allyHud.sideGauge;
                const bar = allyHud.standardEnergyBar;

                const barLayout = bar
                  ? computeStandardEnergyHudLayout({
                      cx,
                      hudPlateY,
                      hudPlateH,
                      cellSize: CELL_SIZE,
                      bar,
                      sideGauge: sg,
                    })
                  : null;

                const plateW = barLayout
                  ? barLayout.plateW
                  : allyHud.layoutMode === 'side_only' && sg
                    ? Math.max(36, Math.min(58, sg.displayWidthHint + 16))
                    : 0;
                const plateX = barLayout ? barLayout.plateX : cx - plateW / 2;

                const topBadgeY = Math.max(2, hudPlateY - 12.5);
                const hasActionBadges =
                  isResolvingHit || isCasting || ally.inputLockRemainingF > 0;

                const renderSideGaugeAt = (gx: number, gy: number, compactWithBar: boolean) => {
                  if (!sg) return null;
                  if (sg.kind === 'circle') {
                    const r = compactWithBar ? 5.2 : 5.6;
                    const circ = 2 * Math.PI * r;
                    const dashOffset = circ * (1 - sg.ratio);
                    return (
                      <g>
                        {(sg.isFull || sg.isSpecialActive) && (
                          <circle
                            cx={gx}
                            cy={gy}
                            r={r + 1.8}
                            fill="none"
                            stroke={sg.isSpecialActive ? '#fbbf24' : sg.glowColor}
                            strokeWidth={1.1}
                            strokeOpacity={0.85}
                          />
                        )}
                        <circle
                          cx={gx}
                          cy={gy}
                          r={r}
                          fill="rgba(7, 11, 20, 0.96)"
                          stroke="rgba(148, 163, 184, 0.36)"
                          strokeWidth={1.9}
                        />
                        <circle
                          cx={gx}
                          cy={gy}
                          r={r}
                          fill="none"
                          stroke={sg.isSpecialActive ? '#fbbf24' : sg.color}
                          strokeWidth={2.0}
                          strokeDasharray={`${circ.toFixed(2)} ${circ.toFixed(2)}`}
                          strokeDashoffset={dashOffset.toFixed(2)}
                          strokeLinecap="round"
                          transform={`rotate(-90 ${gx} ${gy})`}
                        />
                        <text
                          x={gx}
                          y={gy + 2.3}
                          textAnchor="middle"
                          fontSize={sg.symbol.length > 1 ? '4.8' : '5.8'}
                          fontWeight="800"
                          fill={sg.glowColor}
                        >
                          {sg.symbol}
                        </text>
                      </g>
                    );
                  }
                  // スタック数型（書籍 / マーク / 最大90系カウント）: 2桁最大90まで崩れず読める幅設計
                  const badgeW = compactWithBar
                    ? Math.max(20, sg.displayWidthHint - 4)
                    : Math.max(28, sg.displayWidthHint);
                  const badgeH = 10.8;
                  const bx = gx - badgeW / 2;
                  const by = gy - badgeH / 2;
                  return (
                    <g>
                      <rect
                        x={bx}
                        y={by}
                        width={badgeW}
                        height={badgeH}
                        rx={3}
                        fill="rgba(8, 20, 34, 0.96)"
                        stroke={sg.isFull ? '#fde047' : sg.color}
                        strokeWidth={sg.isFull ? 1.15 : 0.95}
                      />
                      <polygon
                        points={`${bx + 5.2},${gy - 2.6} ${bx + 7.6},${gy} ${bx + 5.2},${gy + 2.6} ${bx + 2.8},${gy}`}
                        fill={sg.color}
                      />
                      <text
                        x={bx + badgeW - 3}
                        y={gy + 2.7}
                        textAnchor="end"
                        fontSize="7.4"
                        fontWeight="800"
                        fill={sg.isFull ? '#fef08a' : '#f8fafc'}
                      >
                        {sg.valueText}
                      </text>
                    </g>
                  );
                };

                return (
                  <g pointerEvents="none">
                    {/* 上側状態トークン／法陣・形態チップ（最大2個・詳細ツールチップ連携） */}
                    {allyHud.topBadges.length > 0 &&
                      !hasActionBadges &&
                      (() => {
                        const chipSpecs = allyHud.topBadges.map((b) => {
                          const isAsciiChip = /^[\x20-\x7e]+$/.test(b.shortLabel);
                          const w = Math.max(
                            22,
                            Math.min(
                              44,
                              Math.ceil(b.shortLabel.length * (isAsciiChip ? 5.2 : 7.6) + 7)
                            )
                          );
                          return { badge: b, w };
                        });
                        const gap = 2.5;
                        const totalW =
                          chipSpecs.reduce((sum, item) => sum + item.w, 0) +
                          Math.max(0, chipSpecs.length - 1) * gap;
                        let cursorX = cx - totalW / 2;
                        return (
                          <g>
                            {chipSpecs.map(({ badge, w }) => {
                              const x = cursorX;
                              cursorX += w + gap;
                              return (
                                <g key={badge.id}>
                                  <rect
                                    x={x}
                                    y={topBadgeY}
                                    width={w}
                                    height={11}
                                    rx={3}
                                    fill={badge.bgColor}
                                    stroke={badge.borderColor}
                                    strokeWidth={0.95}
                                    strokeDasharray={badge.dashed ? '2.2 1.5' : undefined}
                                  />
                                  <text
                                    x={x + w / 2}
                                    y={topBadgeY + 8.1}
                                    textAnchor="middle"
                                    fontSize="7.1"
                                    fontWeight="700"
                                    fill={badge.color}
                                  >
                                    {badge.shortLabel}
                                  </text>
                                </g>
                              );
                            })}
                          </g>
                        );
                      })()}

                    {/* 高コントラスト背景プレート（4×5 巨大ボス赤床の上でもパキッと可読） */}
                    {plateW > 0 && (
                      <rect
                        x={plateX}
                        y={hudPlateY}
                        width={plateW}
                        height={hudPlateH}
                        rx={3.8}
                        fill="rgba(6, 10, 19, 0.93)"
                        stroke={
                          allyHud.hasViolation
                            ? '#fb7185'
                            : bar?.isMaxFull || sg?.isFull || sg?.isSpecialActive
                              ? 'rgba(253, 224, 71, 0.85)'
                              : bar?.isReady
                                ? 'rgba(125, 211, 252, 0.78)'
                                : 'rgba(148, 163, 184, 0.45)'
                        }
                        strokeWidth={bar?.isMaxFull || bar?.isReady || sg?.isFull ? 1.15 : 0.9}
                      />
                    )}

                    {/* パターン A: 通常 EG 1チャージ単位進捗横バー＋右側チャージ完了スパークアイコン群 */}
                    {bar &&
                      barLayout &&
                      (() => {
                        const {
                          sideCenterX,
                          barX,
                          barY,
                          barW,
                          barH,
                          fillW,
                          chargeIcons,
                          compactTextPos,
                          overflow,
                        } = barLayout;
                        const fillPaint = bar.isMaxFull
                          ? 'url(#boardEgBarMaxFullGrad)'
                          : bar.isReady
                            ? 'url(#boardEgBarReadyGrad)'
                            : '#38bdf8';
                        const trackStroke = bar.isMaxFull
                          ? 'rgba(253, 224, 71, 0.85)'
                          : bar.isReady
                            ? 'rgba(125, 211, 252, 0.72)'
                            : 'rgba(148, 163, 184, 0.35)';
                        const sparkFill = bar.isMaxFull
                          ? 'url(#boardChargeSparkFullGrad)'
                          : 'url(#boardChargeSparkGrad)';
                        const sparkHalo = bar.isMaxFull
                          ? 'rgba(253, 224, 71, 0.36)'
                          : 'rgba(125, 211, 252, 0.32)';
                        const barFillClass = bar.isMaxFull
                          ? 'board-unit-eg-bar-fill is-max-full'
                          : bar.isReady
                            ? 'board-unit-eg-bar-fill is-ready'
                            : 'board-unit-eg-bar-fill';
                        const sparkClass = bar.isMaxFull
                          ? 'board-unit-eg-spark is-max-full'
                          : 'board-unit-eg-spark';

                        return (
                          <g>
                            {sg &&
                              sideCenterX !== null &&
                              renderSideGaugeAt(sideCenterX, hudCenterY, true)}
                            {/* 横バートラック（1 チャージ単位ゲージ） */}
                            <rect
                              x={barX}
                              y={barY}
                              width={barW}
                              height={barH}
                              rx={2}
                              fill="#0f172a"
                              stroke={trackStroke}
                              strokeWidth={bar.isReady || bar.isMaxFull ? 0.85 : 0.65}
                            />
                            {/* 横バー進捗（1 チャージ分の端数進捗、上限満タン時は 100% 発光） */}
                            {fillW > 0.2 && (
                              <g className={barFillClass}>
                                <rect
                                  x={barX}
                                  y={barY}
                                  width={fillW}
                                  height={barH}
                                  rx={2}
                                  fill={fillPaint}
                                />
                                {(bar.isReady || bar.isMaxFull) && fillW > 3 && (
                                  <rect
                                    x={barX + 1}
                                    y={barY + 0.65}
                                    width={Math.max(1, fillW - 2)}
                                    height={1.05}
                                    rx={0.5}
                                    fill="rgba(255, 255, 255, 0.62)"
                                  />
                                )}
                              </g>
                            )}
                            {/* バー右側：チャージ完了スパークアイコン（1〜3 個個別点灯 / 4 個以上は 1 個＋×N 集約） */}
                            {chargeIcons.map((icon, idx) => {
                              const ix = icon.cx;
                              const iy = icon.cy;
                              const rx = icon.rx;
                              const ry = icon.ry;
                              const innerX = rx * 0.42;
                              const innerY = ry * 0.34;
                              const sparkPoints = [
                                `${ix.toFixed(2)},${(iy - ry).toFixed(2)}`,
                                `${(ix + innerX).toFixed(2)},${(iy - innerY).toFixed(2)}`,
                                `${(ix + rx).toFixed(2)},${iy.toFixed(2)}`,
                                `${(ix + innerX).toFixed(2)},${(iy + innerY).toFixed(2)}`,
                                `${ix.toFixed(2)},${(iy + ry).toFixed(2)}`,
                                `${(ix - innerX).toFixed(2)},${(iy + innerY).toFixed(2)}`,
                                `${(ix - rx).toFixed(2)},${iy.toFixed(2)}`,
                                `${(ix - innerX).toFixed(2)},${(iy - innerY).toFixed(2)}`,
                              ].join(' ');
                              return (
                                <g key={idx} className={sparkClass}>
                                  <circle
                                    cx={ix}
                                    cy={iy}
                                    r={Math.max(rx, ry) + 0.35}
                                    fill={sparkHalo}
                                  />
                                  <polygon
                                    points={sparkPoints}
                                    fill={sparkFill}
                                    stroke="#020617"
                                    strokeWidth={1.15}
                                    strokeLinejoin="round"
                                    paintOrder="stroke"
                                  />
                                  <circle cx={ix} cy={iy} r={0.85} fill="#ffffff" />
                                </g>
                              );
                            })}
                            {/* 多チャージ（4 個以上）時のコンパクト集約ラベル（×N） */}
                            {bar.chargeIconMode === 'compact' &&
                              bar.compactChargeText &&
                              compactTextPos && (
                                <text
                                  x={compactTextPos.x}
                                  y={compactTextPos.y}
                                  textAnchor="end"
                                  fontSize="6.7"
                                  fontWeight="800"
                                  fill={bar.isMaxFull ? '#fef08a' : '#e0f2fe'}
                                  stroke="#020617"
                                  strokeWidth={1.3}
                                  paintOrder="stroke"
                                >
                                  {bar.compactChargeText}
                                </text>
                              )}
                            {/* 溢れ EG 貯蔵プール・サブバー＆残量（バー＆チャージアイコン直下へ安全分離） */}
                            {bar.overflowPool && overflow && (
                              <g>
                                <rect
                                  x={overflow.barX}
                                  y={overflow.barY}
                                  width={overflow.barW}
                                  height={overflow.barH}
                                  rx={1.2}
                                  fill="#0f172a"
                                  stroke="rgba(16, 185, 129, 0.38)"
                                  strokeWidth={0.5}
                                />
                                {!bar.overflowPool.disabled && overflow.fillW > 0.2 && (
                                  <rect
                                    x={overflow.barX}
                                    y={overflow.barY}
                                    width={overflow.fillW}
                                    height={overflow.barH}
                                    rx={1.2}
                                    fill="#34d399"
                                  />
                                )}
                                <text
                                  x={overflow.textX}
                                  y={overflow.textY}
                                  textAnchor="end"
                                  fontSize="5.2"
                                  fontWeight="700"
                                  fill={bar.overflowPool.disabled ? '#fb7185' : '#6ee7b7'}
                                >
                                  {bar.overflowPool.disabled
                                    ? bar.overflowPool.shortText
                                    : `+${bar.overflowPool.stored.toFixed(1)}`}
                                </text>
                              </g>
                            )}
                          </g>
                        );
                      })()}

                    {/* パターン B: 固有リソース単独（離塵・シーリン・将来の M値/共瞳 90 等） */}
                    {!bar && sg && (
                      <g>
                        {sg.kind === 'circle' ? (
                          <>
                            {renderSideGaugeAt(plateX + 9.5, hudCenterY, false)}
                            <text
                              x={plateX + plateW - 4.2}
                              y={hudCenterY + 2.7}
                              textAnchor="end"
                              fontSize="7.6"
                              fontWeight="800"
                              fill={sg.isFull || sg.isSpecialActive ? '#fef08a' : '#f8fafc'}
                            >
                              {sg.max > 0
                                ? `${sg.valueText}/${formatHudNumber(sg.max)}`
                                : sg.valueText}
                            </text>
                          </>
                        ) : (
                          renderSideGaugeAt(cx, hudCenterY, false)
                        )}
                      </g>
                    )}
                  </g>
                );
              })()}

            {/* 下部フルネームピル（1文字も見切れない動的幅） */}
            <rect
              x={cx - pillW / 2}
              y={pillY}
              width={pillW}
              height={pillH}
              rx={5}
              fill="rgba(11, 14, 21, 0.94)"
              stroke={isHovered ? '#fde047' : isSelected ? '#38bdf8' : color}
              strokeWidth={1.2}
            />
            <text
              x={cx}
              y={pillY + 12}
              textAnchor="middle"
              fontSize={nameFontSize}
              fontWeight="700"
              fill="#f8fafc"
            >
              {ally.name}
            </text>

            {/* 遅延着弾バッジ（橙〜赤系: 過去フレーム発動のスキル着弾を明示） */}
            {isResolvingHit && hitBadgeY !== null && (
              <g>
                <rect
                  x={cx - hitBadgeW / 2}
                  y={hitBadgeY}
                  width={hitBadgeW}
                  height={14}
                  rx={3.5}
                  fill="#c2410c"
                  stroke="#fdba74"
                  strokeWidth={1}
                />
                <text
                  x={cx}
                  y={hitBadgeY + 10.2}
                  textAnchor="middle"
                  fontSize="8.6"
                  fontWeight="700"
                  fill="#fff7ed"
                >
                  {hitBadgeText}
                </text>
              </g>
            )}

            {/* コマンド新規発動バッジ（青〜シアン系: 今まさに発動入力したフレームを明示） */}
            {isCasting && castBadgeY !== null && (
              <g>
                <rect
                  x={cx - castBadgeW / 2}
                  y={castBadgeY}
                  width={castBadgeW}
                  height={14}
                  rx={3.5}
                  fill="#0284c7"
                  stroke="#7dd3fc"
                  strokeWidth={1}
                />
                <text
                  x={cx}
                  y={castBadgeY + 10.2}
                  textAnchor="middle"
                  fontSize="8.8"
                  fontWeight="700"
                  fill="#f0f9ff"
                >
                  {castBadgeText}
                </text>
              </g>
            )}

            {lockBadgeY !== null && (
              <g>
                <rect
                  x={cx - 23}
                  y={lockBadgeY}
                  width={46}
                  height={13}
                  rx={3}
                  fill="rgba(15, 23, 42, 0.92)"
                  stroke="#fb7185"
                  strokeWidth={0.9}
                />
                <text
                  x={cx}
                  y={lockBadgeY + 9.5}
                  textAnchor="middle"
                  fontSize="8.2"
                  fontWeight="700"
                  fill="#fda4af"
                >
                  LOCK {ally.inputLockRemainingF}F
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* 5.2. 味方召喚物トークン（六角破線枠＋召喚主特化カラー継承＋同マス共存非干渉レイアウト） */}
      {boardAllySummons.map((token) => {
        const base = boardTileCenter(token.pos.x, token.pos.y);
        const sx = base.cx + token.offsetX;
        const sy = base.cy + token.offsetY;
        const isHighlighted = token.isSelected || token.isHovered || token.isOwnerFocused;
        const isSummonBeingDragged =
          unitDrag !== null && unitDrag.summonInstanceId === token.instanceId;
        const canDragSummon = isEditMode && token.movable;

        const summonTooltip = buildAllySummonTooltip(token, sim, t);

        const isAsciiShort = /^[\x20-\x7e]+$/.test(token.shortName);
        const nameFontSize = isAsciiShort
          ? token.shortName.length <= 6
            ? 8.8
            : 7.8
          : token.shortName.length <= 3
            ? 9.2
            : 8.4;
        const nameCharW = isAsciiShort ? nameFontSize * 0.62 : nameFontSize + 0.8;
        const namePillW = Math.max(
          38,
          Math.min(CELL_SIZE - 6, Math.ceil(token.shortName.length * nameCharW + 10))
        );
        const compactGlyph = isAsciiShort
          ? token.shortName.slice(0, 2).toUpperCase()
          : token.shortName.slice(0, 2);

        return (
          <g
            key={token.instanceId}
            className="board-ally-summon-token"
            style={{
              cursor: canDragSummon ? (isSummonBeingDragged ? 'grabbing' : 'grab') : 'pointer',
              opacity: isSummonBeingDragged ? 0.55 : 1,
            }}
            onPointerDown={(e) => {
              if (canDragSummon) {
                onAllySummonPointerDown(e, token);
                return;
              }
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (performance.now() < suppressAllyClickUntilRef.current) {
                suppressAllyClickUntilRef.current = 0;
                return;
              }
              onSelectAllySummon(token.instanceId);
              if (shouldUseTapCard()) {
                onSetTappedEntity({ kind: 'ally_summon', id: token.instanceId });
              }
            }}
            onMouseEnter={() => onHoverAllySummon(token.instanceId)}
            onMouseLeave={() => onHoverAllySummon(null)}
            {...tooltip.bind(summonTooltip, { stopPropagation: true, includeFocus: false })}
          >
            {token.isCompact ? (
              <>
                {isHighlighted && (
                  <polygon
                    points={buildBoardHexPoints(sx, sy, 13.5)}
                    fill="rgba(52, 211, 153, 0.22)"
                    stroke={token.isHovered ? '#fde047' : token.ownerColor}
                    strokeWidth={1.6}
                  />
                )}
                <polygon
                  points={buildBoardHexPoints(sx, sy, 10.5)}
                  fill={token.ownerBg}
                  stroke={token.isSelected ? '#fde047' : token.ownerColor}
                  strokeWidth={1.7}
                  strokeDasharray="3 1.5"
                />
                <polygon
                  points={buildBoardHexPoints(sx, sy, 8.2)}
                  fill="rgba(6, 12, 24, 0.55)"
                  stroke={token.ownerColor}
                  strokeWidth={0.7}
                  strokeOpacity={0.72}
                />
                <text
                  x={sx}
                  y={sy + 2.6}
                  textAnchor="middle"
                  fontSize={compactGlyph.length >= 2 ? '6.6' : '7.4'}
                  fontWeight="800"
                  fill="#f8fafc"
                  style={{ pointerEvents: 'none' }}
                >
                  {compactGlyph}
                </text>
              </>
            ) : (
              <>
                {isHighlighted && (
                  <polygon
                    points={buildBoardHexPoints(sx, sy - 2, 20.5)}
                    fill={
                      token.isHovered
                        ? 'rgba(253, 224, 71, 0.22)'
                        : 'rgba(52, 211, 153, 0.18)'
                    }
                    stroke={token.isHovered || token.isSelected ? '#fde047' : token.ownerColor}
                    strokeWidth={2}
                  />
                )}
                {/* 外周破線六角バッジ（召喚主の特化カラーを継承） */}
                <polygon
                  points={buildBoardHexPoints(sx, sy - 2, 16.5)}
                  fill={token.ownerBg}
                  stroke={token.isSelected ? '#fde047' : token.ownerColor}
                  strokeWidth={2}
                  strokeDasharray="4 2"
                />
                <polygon
                  points={buildBoardHexPoints(sx, sy - 2, 13.2)}
                  fill="rgba(8, 15, 28, 0.52)"
                  stroke={token.ownerColor}
                  strokeWidth={0.9}
                  strokeOpacity={0.72}
                />
                {/* 中央4芒星エンブレム */}
                <polygon
                  points={`${sx},${sy - 8.5} ${sx + 2.4},${sy - 4.4} ${sx + 6.5},${sy - 2} ${sx + 2.4},${sy + 0.4} ${sx},${sy + 4.5} ${sx - 2.4},${sy + 0.4} ${sx - 6.5},${sy - 2} ${sx - 2.4},${sy - 4.4}`}
                  fill={token.ownerColor}
                  opacity={0.95}
                  style={{ pointerEvents: 'none' }}
                />
                {/* 上部「召喚 / SUM」識別マーク */}
                <rect
                  x={sx - 13}
                  y={sy - 28}
                  width={26}
                  height={11}
                  rx={3.5}
                  fill="rgba(7, 17, 26, 0.94)"
                  stroke={token.ownerColor}
                  strokeWidth={0.95}
                />
                <text
                  x={sx}
                  y={sy - 20.1}
                  textAnchor="middle"
                  fontSize="7.2"
                  fontWeight="800"
                  fill={token.ownerColor}
                  style={{ pointerEvents: 'none' }}
                >
                  {t('board.allySummonBadge')}
                </text>
                {/* 有限持続時間時のコンパクト残り秒数チップ */}
                {!token.isPermanent && token.remainingF !== null && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={sx + 10}
                      y={sy - 16}
                      width={24}
                      height={10.5}
                      rx={3}
                      fill="rgba(15, 23, 42, 0.94)"
                      stroke="#fbbf24"
                      strokeWidth={0.8}
                    />
                    <text
                      x={sx + 22}
                      y={sy - 8.5}
                      textAnchor="middle"
                      fontSize="6.6"
                      fontWeight="700"
                      fontFamily="Consolas, monospace"
                      fill="#fde68a"
                    >
                      {(token.remainingF / Math.max(1, sim.fps)).toFixed(0)}s
                    </text>
                  </g>
                )}
                {/* 下部コンパクト名称ピル（セル境界内収容保証） */}
                <rect
                  x={sx - namePillW / 2}
                  y={sy + 14}
                  width={namePillW}
                  height={14.5}
                  rx={4}
                  fill="rgba(9, 14, 24, 0.94)"
                  stroke={token.isSelected ? '#fde047' : token.ownerColor}
                  strokeWidth={1.05}
                />
                <text
                  x={sx}
                  y={sy + 24}
                  textAnchor="middle"
                  fontSize={nameFontSize}
                  fontWeight="700"
                  fill="#f1f5f9"
                  style={{ pointerEvents: 'none' }}
                >
                  {token.shortName}
                </text>
              </>
            )}
          </g>
        );
      })}
    </>
  );
}
