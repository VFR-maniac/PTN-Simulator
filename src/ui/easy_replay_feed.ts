// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  formatCommandActorLabel,
  isAreaSpecBoardWide,
  type DamageLedger,
  type PotestasImpactOutcome,
  type SimulationTimeline,
  type TimelineEvent,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, resolveLocalizedText, translate, type Locale } from '../i18n/index.ts';
import type { ActionSpec, ChartCommand, GridPos } from '../schema/index.ts';
import type {
  CommandCausalIndex,
  EasyReplayActionItem,
  EasyReplayActionKind,
  HighlightedActionPreview,
} from './types.ts';
import { getTendencyColor, resolveActionLabel, resolveActorName } from './view_helpers.ts';

export type { EasyReplayActionItem, EasyReplayActionKind, HighlightedActionPreview };

const CHIEF_ACCENT_COLOR = '#fbbf24';

type CommandInputEvent = Extract<TimelineEvent, { kind: 'command_input' }>;
type UnitMoveEvent = Extract<TimelineEvent, { kind: 'unit_move' }>;
type EffectHitEvent = Extract<TimelineEvent, { kind: 'effect_hit' }>;

function getMoveEventKey(mv: UnitMoveEvent): string {
  return mv.summonId ? `summon:${mv.actor}:${mv.summonId}` : mv.actor;
}

function samePos(a: GridPos, b: GridPos): boolean {
  return a.x === b.x && a.y === b.y;
}

function dedupeTiles(tiles: readonly GridPos[]): GridPos[] {
  const seen = new Set<string>();
  const result: GridPos[] = [];
  for (const tile of tiles) {
    const key = `${tile.x},${tile.y}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ x: tile.x, y: tile.y });
    }
  }
  return result;
}

function resolveActionKind(
  cmd: ChartCommand,
  actionCategory: ActionSpec['category'] | 'move'
): EasyReplayActionKind {
  if (cmd.actor === 'chief') {
    return 'potestas';
  }
  if (actionCategory === 'move' || cmd.action_id === 'move') {
    return 'move';
  }
  if (actionCategory === 'ult') {
    return 'ult';
  }
  if (actionCategory === 'ecb') {
    return 'ecb';
  }
  return 'other';
}

function resolveActorColor(sim: SimulationTimeline, actorId: string): string {
  if (actorId === 'chief') {
    return CHIEF_ACCENT_COLOR;
  }
  const convict = sim.dataset.convicts[actorId];
  return getTendencyColor(convict?.tendency);
}

function resolveEnemyOrActorName(
  sim: SimulationTimeline,
  unitId: string,
  locale: Locale
): string {
  const enemy = sim.stage.enemies.find((e) => e.instance_id === unitId);
  if (enemy) {
    return resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id);
  }
  return resolveActorName(sim.dataset, unitId, locale);
}

function resolvePotestasOutcome(hits: readonly EffectHitEvent[]): PotestasImpactOutcome | null {
  let outcome: PotestasImpactOutcome | null = null;
  for (const hit of hits) {
    if (!hit.potestasOutcome) {
      continue;
    }
    if (hit.potestasOutcome === 'missed') {
      return 'missed';
    }
    if (hit.potestasOutcome === 'retargeted') {
      outcome = 'retargeted';
    } else if (outcome === null) {
      outcome = 'hit';
    }
  }
  return outcome;
}

/**
 * タイムラインの操作コマンド列から、高密度「かんたんリプレイ」アクションストリップ用の
 * 構造化モデル EasyReplayActionItem[] を純粋関数で構築する。
 *
 * - 同一フレーム（または連続 sub_f）で発生した 2 人位置交換（A: p1→p2, B: p2→p1）は
 *   1 行の swap 項目へ統合し、操作主体と交換相手（道の果てバフ対象）を一目で追えるようにする。
 * - 既存の計算エンジン・ダメージ台帳・因果索引から指定マス・効果範囲・着弾ディレイ・
 *   実効倍率合計・破核数・局長権能着弾判定を漏れなく集約する。
 */
export function buildEasyReplayFeed(
  sim: SimulationTimeline,
  damageLedger?: DamageLedger | null,
  causalIndex?: CommandCausalIndex | null,
  locale: Locale = DEFAULT_LOCALE
): EasyReplayActionItem[] {
  const commandEvents: CommandInputEvent[] = [];
  const unitMoveByCommandId = new Map<string, UnitMoveEvent>();
  const hitsByCommandId = new Map<string, EffectHitEvent[]>();

  for (const ev of sim.events) {
    if (ev.kind === 'command_input') {
      commandEvents.push(ev);
    } else if (ev.kind === 'unit_move') {
      unitMoveByCommandId.set(ev.commandId, ev);
    } else if (ev.kind === 'effect_hit') {
      const list = hitsByCommandId.get(ev.commandId);
      if (list) {
        list.push(ev);
      } else {
        hitsByCommandId.set(ev.commandId, [ev]);
      }
    }
  }

  // ダメージ台帳からコマンドごとの合計実効倍率・合計推定ダメージを事前集計
  const damageSumByCommandId = new Map<
    string,
    { total: number; estDmgSum: number; hasEstDmg: boolean; count: number }
  >();
  if (damageLedger) {
    for (const hit of damageLedger.hits) {
      const current = damageSumByCommandId.get(hit.commandId);
      if (current) {
        current.total += hit.effectiveMultiplier;
        if (hit.estimatedDamage !== null) {
          current.estDmgSum += hit.estimatedDamage;
          current.hasEstDmg = true;
        }
        current.count += 1;
      } else {
        damageSumByCommandId.set(hit.commandId, {
          total: hit.effectiveMultiplier,
          estDmgSum: hit.estimatedDamage ?? 0,
          hasEstDmg: hit.estimatedDamage !== null,
          count: 1,
        });
      }
    }
  }

  const consumedIndices = new Set<number>();
  const items: EasyReplayActionItem[] = [];

  for (let i = 0; i < commandEvents.length; i += 1) {
    if (consumedIndices.has(i)) {
      continue;
    }

    const ev = commandEvents[i]!;
    const cmd = ev.command;
    const baseKind = resolveActionKind(cmd, ev.actionCategory);
    const phaseTag = resolveLocalizedText(cmd.phase, locale) || undefined;
    const note = resolveLocalizedText(cmd.memo, locale) || undefined;

    // 2 人スワップ移動の統合検知（同一フレームかつ同 sub_f または連続 sub_f+1 で座標が完全交換）
    if (baseKind === 'move') {
      const moveA = unitMoveByCommandId.get(cmd.id);
      if (moveA && !samePos(moveA.fromPos, moveA.toPos)) {
        let swapPartnerIdx = -1;
        let swapMoveB: UnitMoveEvent | null = null;
        for (let j = i + 1; j < commandEvents.length; j += 1) {
          if (consumedIndices.has(j)) continue;
          const candEv = commandEvents[j]!;
          if (candEv.abs_f !== ev.abs_f) {
            break;
          }
          if (candEv.sub_f > ev.sub_f + 1) {
            break;
          }
          if (resolveActionKind(candEv.command, candEv.actionCategory) !== 'move') {
            continue;
          }
          const candMove = unitMoveByCommandId.get(candEv.command.id);
          if (
            candMove &&
            getMoveEventKey(candMove) !== getMoveEventKey(moveA) &&
            samePos(candMove.fromPos, moveA.toPos) &&
            samePos(candMove.toPos, moveA.fromPos)
          ) {
            swapPartnerIdx = j;
            swapMoveB = candMove;
            break;
          }
        }

        if (swapPartnerIdx >= 0 && swapMoveB) {
          consumedIndices.add(swapPartnerIdx);
          const partnerCmd = commandEvents[swapPartnerIdx]!.command;
          const partnerNote = resolveLocalizedText(partnerCmd.memo, locale) || undefined;
          const partnerLabel = formatCommandActorLabel(
            sim.dataset,
            swapMoveB.actor,
            swapMoveB.summonId,
            locale
          );
          const mergedNote = note ?? partnerNote;

          items.push({
            id: `er:${cmd.id}+${partnerCmd.id}`,
            index: items.length + 1,
            commandId: cmd.id,
            secondaryCommandId: partnerCmd.id,
            absF: ev.abs_f,
            subF: ev.sub_f,
            kind: 'swap',
            actorId: cmd.actor,
            actorLabel: formatCommandActorLabel(sim.dataset, cmd.actor, cmd.summon_id, locale),
            actorColor: resolveActorColor(sim, cmd.actor),
            actionId: 'swap',
            actionLabel: translate(locale, 'easyReplay.actionSwap'),
            phaseTag: phaseTag ?? (resolveLocalizedText(partnerCmd.phase, locale) || undefined),
            fromPos: { x: moveA.fromPos.x, y: moveA.fromPos.y },
            targetPos: { x: moveA.toPos.x, y: moveA.toPos.y },
            targetLabel: partnerLabel,
            swapPartnerId: swapMoveB.actor,
            swapPartnerLabel: partnerLabel,
            areaCells: dedupeTiles([moveA.fromPos, moveA.toPos]),
            totalDamageMultiplier: null,
            potestasOutcome: null,
            cancelBadge: cmd.purpose === 'cancel' || partnerCmd.purpose === 'cancel' || undefined,
            tier: cmd.tier,
            note: mergedNote,
          });
          continue;
        }
      }

      // 単独移動
      const fromPos = moveA ? { x: moveA.fromPos.x, y: moveA.fromPos.y } : null;
      const toPos = moveA
        ? { x: moveA.toPos.x, y: moveA.toPos.y }
        : cmd.target_pos
          ? { x: cmd.target_pos.x, y: cmd.target_pos.y }
          : null;

      items.push({
        id: `er:${cmd.id}`,
        index: items.length + 1,
        commandId: cmd.id,
        absF: ev.abs_f,
        subF: ev.sub_f,
        kind: 'move',
        actorId: cmd.actor,
        actorLabel: formatCommandActorLabel(sim.dataset, cmd.actor, cmd.summon_id, locale),
        actorColor: resolveActorColor(sim, cmd.actor),
        actionId: cmd.action_id,
        actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale),
        phaseTag,
        fromPos,
        targetPos: toPos,
        areaCells: toPos ? [toPos] : [],
        totalDamageMultiplier: null,
        potestasOutcome: null,
        cancelBadge: cmd.purpose === 'cancel' || undefined,
        tier: cmd.tier,
        note,
      });
      continue;
    }

    // 必殺 / 専属 / 局長権能 / 切替・その他スキル
    const hits = hitsByCommandId.get(cmd.id) ?? [];
    const firstHit = hits[0];
    const lockedHit = hits.find((h) => h.lockedPos !== undefined);
    const potestasOutcome = baseKind === 'potestas' ? resolvePotestasOutcome(hits) : null;

    // 効果範囲マス一覧の集約
    const rawAreaTiles: GridPos[] = [];
    for (const h of hits) {
      for (const tile of h.affectedTiles) {
        rawAreaTiles.push(tile);
      }
    }

    // 指定マス解決
    let targetPos: GridPos | null = null;
    if (baseKind === 'potestas') {
      if (isAreaSpecBoardWide(firstHit?.area) && !cmd.target_pos && !cmd.target_unit && !lockedHit) {
        targetPos = null;
      } else {
        const pos = lockedHit?.lockedPos ?? cmd.target_pos ?? firstHit?.targetPos;
        targetPos = pos ? { x: pos.x, y: pos.y } : null;
      }
    } else if (cmd.target_pos) {
      targetPos = { x: cmd.target_pos.x, y: cmd.target_pos.y };
    } else if (firstHit) {
      if (isAreaSpecBoardWide(firstHit.area) && !cmd.target_unit) {
        targetPos = null;
      } else if (firstHit.area === 'self') {
        targetPos = { x: firstHit.casterPos.x, y: firstHit.casterPos.y };
      } else {
        targetPos = { x: firstHit.targetPos.x, y: firstHit.targetPos.y };
      }
    }

    const areaCells =
      rawAreaTiles.length > 0
        ? dedupeTiles(rawAreaTiles)
        : targetPos
          ? [{ x: targetPos.x, y: targetPos.y }]
          : [];

    // 対象ラベル解決（敵名・味方名・権能誤爆先・全盤面・自身）
    let targetLabel: string | undefined;
    if (baseKind === 'potestas') {
      const potEnemyIds: string[] = [];
      const seenPotEnemyIds = new Set<string>();
      for (const h of hits) {
        if (h.effect.type === 'dmg' || h.effect.type === 'core' || h.effect.type === 'mark') {
          for (const eid of h.targetEnemyIds) {
            if (!seenPotEnemyIds.has(eid)) {
              seenPotEnemyIds.add(eid);
              potEnemyIds.push(eid);
            }
          }
        }
      }
      if (potestasOutcome === 'retargeted' && lockedHit?.resolvedAllyId) {
        targetLabel = resolveActorName(sim.dataset, lockedHit.resolvedAllyId, locale);
      } else if (potestasOutcome === 'hit') {
        const hitAllyId = lockedHit?.resolvedAllyId ?? cmd.target_unit;
        if (hitAllyId) {
          targetLabel = resolveActorName(sim.dataset, hitAllyId, locale);
        }
      } else if (potestasOutcome === 'missed') {
        const intendedId = lockedHit?.intendedTargetUnit ?? cmd.target_unit;
        if (intendedId) {
          targetLabel = resolveActorName(sim.dataset, intendedId, locale);
        }
      } else if (potEnemyIds.length > 0) {
        const firstEnemyName = resolveEnemyOrActorName(sim, potEnemyIds[0]!, locale);
        targetLabel =
          potEnemyIds.length > 1 ? `${firstEnemyName} +${potEnemyIds.length - 1}` : firstEnemyName;
      } else if (cmd.target_unit) {
        targetLabel = resolveEnemyOrActorName(sim, cmd.target_unit, locale);
      } else if (isAreaSpecBoardWide(firstHit?.area)) {
        targetLabel = translate(locale, 'easyReplay.targetGlobal');
      }
    } else {
      const uniqueEnemyIds: string[] = [];
      const seenEnemyIds = new Set<string>();
      for (const h of hits) {
        for (const eid of h.targetEnemyIds) {
          if (!seenEnemyIds.has(eid)) {
            seenEnemyIds.add(eid);
            uniqueEnemyIds.push(eid);
          }
        }
      }
      if (uniqueEnemyIds.length > 0) {
        const firstEnemyName = resolveEnemyOrActorName(sim, uniqueEnemyIds[0]!, locale);
        targetLabel =
          uniqueEnemyIds.length > 1
            ? `${firstEnemyName} +${uniqueEnemyIds.length - 1}`
            : firstEnemyName;
      } else if (cmd.target_unit) {
        targetLabel = resolveEnemyOrActorName(sim, cmd.target_unit, locale);
      } else if (isAreaSpecBoardWide(firstHit?.area)) {
        targetLabel = translate(locale, 'easyReplay.targetGlobal');
      } else if (firstHit?.area === 'self') {
        targetLabel = translate(locale, 'easyReplay.targetSelf');
      }
    }

    // 着弾ディレイ（正のディレイのうち最速着弾を採用）
    let minPositiveDelayF: number | undefined;
    for (const h of hits) {
      const d = h.abs_f - cmd.input_f;
      if (d > 0 && (minPositiveDelayF === undefined || d < minPositiveDelayF)) {
        minPositiveDelayF = d;
      }
    }

    // 合計コアダメージ集計
    let coreDamageSum = 0;
    for (const h of hits) {
      if (h.effect.type === 'core' && h.effect.value > 0) {
        coreDamageSum += h.effect.value;
      }
    }

    const dmgSummary = damageSumByCommandId.get(cmd.id);
    const causal = causalIndex?.byCommandId.get(cmd.id);

    items.push({
      id: `er:${cmd.id}`,
      index: items.length + 1,
      commandId: cmd.id,
      absF: ev.abs_f,
      subF: ev.sub_f,
      kind: baseKind,
      actorId: cmd.actor,
      actorLabel: resolveActorName(sim.dataset, cmd.actor, locale),
      actorColor: resolveActorColor(sim, cmd.actor),
      actionId: cmd.action_id,
      actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale),
      phaseTag,
      targetPos,
      fromPos: null,
      targetLabel,
      areaCells,
      impactDelayF: minPositiveDelayF,
      totalDamageMultiplier: dmgSummary ? dmgSummary.total : null,
      totalEstimatedDamage: dmgSummary && dmgSummary.hasEstDmg ? dmgSummary.estDmgSum : null,
      coreBreakCount: coreDamageSum > 0 ? coreDamageSum : undefined,
      potestasOutcome,
      cancelBadge: cmd.purpose === 'cancel' || undefined,
      tier: cmd.tier,
      instanceLabel: causal?.instanceLabel || undefined,
      note,
    });
  }

  return items;
}

/**
 * かんたんリプレイ行で行動種別バッジの隣に表示する行動名を整形する純粋ヘルパ。
 *
 * - 移動・位置入替は種別バッジと座標経路で十分なため重複表示を省く（null 返却）。
 * - 必殺・専属は先頭の重複カテゴリ接頭辞（例: 「必殺『…』」「専属 …」「Ult: …」）のみを
 *   数字付き区別名（例: 「必殺4 …」「Ult 4: …」「第二必殺…」）を損なわない範囲で取り除き、
 *   スキル固有名称を切り詰めずに読みやすく残す。
 */
export function formatEasyReplayActionName(
  actionLabel: string,
  kind: EasyReplayActionKind,
  kindLabel: string
): string | null {
  if (kind === 'move' || kind === 'swap') {
    return null;
  }
  const trimmed = actionLabel.trim();
  if (!trimmed || trimmed === kindLabel) {
    return null;
  }
  if (kind === 'ult' || kind === 'ecb') {
    const stripped = trimmed
      .replace(/^(?:必殺|専属)(?=[『「【(（])/, '')
      .replace(/^(?:必殺|専属|Ult|ECB)(?:\s*[:：]\s*|\s+(?![0-9０-９]))/i, '')
      .trim();
    if (stripped.length > 0 && stripped !== kindLabel) {
      return stripped;
    }
  }
  return trimmed;
}

/**
 * 移動・スワップ表示トグルに応じたフィルタリングを行う純粋ヘルパ。
 */
export function filterEasyReplayFeed(
  items: readonly EasyReplayActionItem[],
  options: { showMoves: boolean }
): EasyReplayActionItem[] {
  if (options.showMoves) {
    return [...items];
  }
  return items.filter((item) => item.kind !== 'move' && item.kind !== 'swap');
}

/**
 * フィード内の移動・スワップ項目件数を返す純粋ヘルパ。
 */
export function countEasyReplayMoveItems(items: readonly EasyReplayActionItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.kind === 'move' || item.kind === 'swap') {
      count += 1;
    }
  }
  return count;
}

/**
 * 現在の再生フレーム currentFrame（および任意の currentSubF）に対し、
 * 現在実行中（同 F 優先）または直近通過済みのアクションインデックスを返す純粋ヘルパ。
 * 最初のアクションより前、または空配列の場合は -1 を返す。
 */
export function findActiveEasyReplayIndex(
  items: readonly EasyReplayActionItem[],
  currentFrame: number,
  currentSubF?: number
): number {
  if (items.length === 0) {
    return -1;
  }

  let exactSameFIdx = -1;
  let lastPassedIdx = -1;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.absF === currentFrame) {
      if (currentSubF !== undefined) {
        if (item.subF === currentSubF) {
          return i;
        }
        if (item.subF < currentSubF) {
          exactSameFIdx = i;
        } else if (exactSameFIdx === -1) {
          exactSameFIdx = i;
        }
      } else if (exactSameFIdx === -1) {
        exactSameFIdx = i;
      }
    } else if (item.absF < currentFrame) {
      lastPassedIdx = i;
    } else {
      break;
    }
  }

  if (exactSameFIdx >= 0) {
    return exactSameFIdx;
  }
  return lastPassedIdx;
}
