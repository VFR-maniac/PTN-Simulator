// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  ActionSpec,
  BucketEntryTrace,
  BucketTrace,
  DamageBreakdown,
  DefenseKind,
  EffectAtom,
  GameDataset,
  GridPos,
  ModifierSourceType,
  ModifierSpec,
  RulesFile,
} from '../schema/index.ts';
import {
  evaluateCondition,
  evaluateFormula,
  extractReferencedTargetMarks,
} from './expr.ts';
import type { BattleSnapshot } from './state.ts';
import { roundTo } from './time.ts';
import { checkRequires, expandDamageTags } from './timeline.ts';

export interface ExtraModifierInput {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  stacks?: number;
}

export interface DamageBreakdownOptions {
  seq?: number;
  damageTagsOverride?: readonly string[];
  defenseKindOverride?: DefenseKind;
  baseMultiplierOverride?: number;
  isSingleTarget?: boolean;
  selectedBuffs?: readonly string[];
  selectedModules?: readonly string[];
  extraModifiers?: readonly ExtraModifierInput[];
}

interface CandidateModifier {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  stacks: number;
}

interface EvaluatedCandidate {
  bucketId: string;
  maxGroup?: string;
  combineOverride?: ModifierSpec['combine_override'];
  trace: BucketEntryTrace;
}

function tilesOverlap(a: readonly GridPos[], b: readonly GridPos[]): boolean {
  for (const ta of a) {
    for (const tb of b) {
      if (ta.x === tb.x && ta.y === tb.y) {
        return true;
      }
    }
  }
  return false;
}

function posInTiles(pos: GridPos, tiles: readonly GridPos[]): boolean {
  return tiles.some((t) => t.x === pos.x && t.y === pos.y);
}

function findActionAndDamageEffect(
  state: BattleSnapshot,
  dataset: GameDataset,
  casterId: string,
  actionId: string,
  explicitSeq?: number
): { action: ActionSpec | undefined; seq: number; dmgEffect: Extract<EffectAtom, { type: 'dmg' }> | undefined } {
  let action: ActionSpec | undefined;
  if (casterId === 'chief') {
    action = dataset.chiefPotestas[actionId]?.action;
  } else {
    action = dataset.convicts[casterId]?.actions.find((a) => a.id === actionId);
  }

  if (!action) {
    return { action: undefined, seq: explicitSeq ?? 1, dmgEffect: undefined };
  }

  // seq 未指定時は同フレーム activeEvents 内の該当ダメージ着弾ステップを優先参照する
  let resolvedSeq = explicitSeq;
  if (resolvedSeq === undefined) {
    const activeHit = state.activeEvents.find(
      (ev): ev is Extract<typeof ev, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' &&
        ev.actor === casterId &&
        ev.actionId === actionId &&
        ev.effect.type === 'dmg'
    );
    if (activeHit) {
      resolvedSeq = activeHit.seq;
    }
  }

  if (resolvedSeq !== undefined) {
    const step = action.events.find((s) => s.seq === resolvedSeq);
    const dmg = step?.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { action, seq: resolvedSeq, dmgEffect: dmg };
    }
  }

  for (const step of action.events) {
    const dmg = step.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { action, seq: step.seq, dmgEffect: dmg };
    }
  }

  return { action, seq: resolvedSeq ?? 1, dmgEffect: undefined };
}

function formatConditionFailureReason(
  condition: string,
  currentMarks: readonly string[]
): string {
  const referencedMarks = extractReferencedTargetMarks(condition);
  const missingMarks = referencedMarks.filter((m) => !currentMarks.includes(m));
  if (missingMarks.length > 0) {
    return `条件未達: 対象に ${missingMarks.map((m) => `'${m}'`).join(', ')} が未付与 (${condition})`;
  }
  return `条件未達: ${condition}`;
}

function collectCandidateModifiers(
  state: BattleSnapshot,
  dataset: GameDataset,
  casterId: string,
  targetEnemyId: string,
  options: DamageBreakdownOptions
): CandidateModifier[] {
  const candidates: CandidateModifier[] = [];
  const roster = dataset.rosters[state.rosterId];
  const stage = dataset.stages[state.stageId];
  const casterSnap = state.allies[casterId];
  const enemySnap = state.enemies[targetEnemyId];

  // 1. 編成メンバーの有効パッシブ・常時／戦闘開始刻印・有効バフ
  for (const ally of Object.values(state.allies)) {
    const isCaster = ally.convictId === casterId;

    for (const passive of ally.activePassives) {
      const applies =
        isCaster ||
        passive.scope === 'team' ||
        passive.scope === 'all_enemies' ||
        passive.scope === 'enemy';
      if (applies) {
        candidates.push({
          sourceUnitId: ally.convictId,
          sourceType: passive.source_type ?? 'convict',
          modifier: passive,
          stacks: 1,
        });
      }
    }

    const rosterEntry = roster?.entries.find((e) => e.convict_id === ally.convictId);
    if (rosterEntry) {
      for (const cbId of rosterEntry.crimebrands) {
        const cb = dataset.crimebrands[cbId];
        if (!cb) continue;
        // on_enter 等の時限刻印は activeBuffs 側で残F管理されるため二重計上を避ける
        if (!cb.triggers.includes('always') && !cb.triggers.includes('battle_init')) {
          continue;
        }
        for (const mod of cb.modifiers) {
          if (!checkRequires(mod.requires, rosterEntry).satisfied) {
            continue;
          }
          const applies =
            isCaster ||
            mod.scope === 'team' ||
            mod.scope === 'all_enemies' ||
            mod.scope === 'enemy';
          if (applies) {
            candidates.push({
              sourceUnitId: ally.convictId,
              sourceType: mod.source_type ?? 'crimebrand',
              modifier: mod,
              stacks: 1,
            });
          }
        }
      }
    }

    // 味方自身に付与されているバフ（発動者本人のみ対象）
    if (isCaster) {
      for (const buff of ally.activeBuffs) {
        candidates.push({
          sourceUnitId: buff.sourceUnitId,
          sourceType: buff.sourceType,
          modifier: buff.modifier,
          stacks: buff.stacks,
        });
      }
    }
  }

  // 2. 対象敵に付与されているデバフ
  if (enemySnap) {
    for (const debuff of enemySnap.debuffs) {
      candidates.push({
        sourceUnitId: debuff.sourceUnitId,
        sourceType: debuff.sourceType,
        modifier: debuff.modifier,
        stacks: debuff.stacks,
      });
    }
  }

  // 3. 設置中の力場（味方または対象敵が効果範囲内にいる場合）
  for (const field of state.fields) {
    for (const mod of field.modifiers) {
      const isEnemyScope =
        mod.scope === 'enemy' || mod.scope === 'all_enemies' || mod.scope === 'target';
      const inRange = isEnemyScope
        ? enemySnap !== undefined && tilesOverlap(field.tiles, enemySnap.footprint)
        : casterSnap !== undefined && posInTiles(casterSnap.pos, field.tiles);
      if (inRange) {
        candidates.push({
          sourceUnitId: field.sourceUnitId,
          sourceType: mod.source_type ?? 'field',
          modifier: mod,
          stacks: 1,
        });
      }
    }
  }

  // 4. ステージ選択バフ（selected_buffs）
  const selectedBuffs = options.selectedBuffs ?? state.selectedBuffs;
  if (stage) {
    for (const buffId of selectedBuffs) {
      const stageMod = stage.stage_modifiers.find((m) => m.id === buffId);
      if (stageMod) {
        candidates.push({
          sourceUnitId: 'stage',
          sourceType: stageMod.source_type ?? 'stage',
          modifier: stageMod,
          stacks: 1,
        });
      }
    }
  }

  // 5. 選択モジュール（selected_modules）
  const selectedModules = options.selectedModules ?? state.selectedModules;
  for (const modId of selectedModules) {
    const modSpec = dataset.modules[modId];
    if (!modSpec) continue;
    for (const mod of modSpec.modifiers) {
      candidates.push({
        sourceUnitId: modId,
        sourceType: mod.source_type ?? 'module',
        modifier: mod,
        stacks: 1,
      });
    }
  }

  // 6. オプション追加モディファイア（試算プレビュー・単体テスト用）
  if (options.extraModifiers) {
    for (const extra of options.extraModifiers) {
      candidates.push({
        sourceUnitId: extra.sourceUnitId,
        sourceType: extra.sourceType,
        modifier: extra.modifier,
        stacks: extra.stacks ?? 1,
      });
    }
  }

  return candidates;
}

// ダメージ計算根拠ツリー（DamageBreakdown）を純粋関数で算出する
export function evaluateDamageBreakdown(
  state: BattleSnapshot,
  rules: RulesFile,
  dataset: GameDataset,
  casterId: string,
  actionId: string,
  targetEnemyId: string,
  options: DamageBreakdownOptions = {}
): DamageBreakdown {
  const caster = dataset.convicts[casterId];
  const roster = dataset.rosters[state.rosterId];
  const rosterEntry = roster?.entries.find((e) => e.convict_id === casterId);
  const casterSnap = state.allies[casterId];
  const enemySnap = state.enemies[targetEnemyId];

  const { action, seq, dmgEffect } = findActionAndDamageEffect(
    state,
    dataset,
    casterId,
    actionId,
    options.seq
  );

  const rawTags = options.damageTagsOverride ?? dmgEffect?.damage_tags ?? [];
  const { tags: expandedTags, defenseKind } = expandDamageTags(
    rawTags,
    rules,
    options.defenseKindOverride ?? dmgEffect?.defense_kind
  );

  const baseMultiplier = options.baseMultiplierOverride ?? dmgEffect?.mult ?? 1.0;

  const currentMarks = enemySnap ? Object.keys(enemySnap.marks) : [];
  const teamMembers = (roster?.entries ?? []).map((entry) => {
    const c = dataset.convicts[entry.convict_id];
    return {
      id: entry.convict_id,
      profile: c?.profile ?? {},
      tendency: c?.tendency ?? null,
      rarity: c?.rarity ?? null,
      combat_tags: c?.combat_tags ?? [],
      shackle: entry.shackle,
      ecb_level: entry.ecb_level,
    };
  });

  const exprEnv: Record<string, unknown> = {
    caster: {
      id: casterId,
      last_ult_id: casterSnap?.lastUltId ?? null,
      profile: caster?.profile ?? {},
      tendency: caster?.tendency ?? null,
      rarity: caster?.rarity ?? null,
      combat_tags: caster?.combat_tags ?? [],
      shackle: rosterEntry?.shackle ?? 0,
      ecb_level: rosterEntry?.ecb_level ?? 0,
    },
    action: {
      id: actionId,
      category: action?.category ?? null,
    },
    target: {
      id: targetEnemyId,
      instance_id: targetEnemyId,
      classification: enemySnap?.classification ?? null,
      stat_grades: enemySnap?.statGrades ?? {},
      stats: enemySnap?.stats ?? { hp: null, def: null, mdf: null },
      core_state: enemySnap?.coreState ?? 'none',
      current_cores: enemySnap?.currentCores ?? 0,
      marks: currentMarks,
      mark_stacks: enemySnap
        ? Object.fromEntries(Object.entries(enemySnap.marks).map(([k, v]) => [k, v.stacks]))
        : {},
    },
    event: {
      damage_tags: expandedTags,
      defense_kind: defenseKind,
      seq,
    },
    team: teamMembers,
  };

  // 全候補モディファイアを評価し、バケットごとに振り分ける
  const evaluatedByBucket = new Map<string, EvaluatedCandidate[]>();
  for (const bucketRule of rules.buckets) {
    evaluatedByBucket.set(bucketRule.id, []);
  }

  // 単体対象ボーナス（定義されている場合のみ skill_scale 乗区へ記録）
  if (dmgEffect?.single_target_bonus !== undefined && evaluatedByBucket.has('skill_scale')) {
    const appearedCount = Object.values(state.enemies).filter((e) => e.appeared).length;
    const isSingle = options.isSingleTarget ?? appearedCount <= 1;
    evaluatedByBucket.get('skill_scale')?.push({
      bucketId: 'skill_scale',
      trace: {
        sourceUnitId: casterId,
        sourceType: 'convict',
        label: `${action?.name ?? actionId}（単体対象ボーナス）`,
        rawValue: dmgEffect.single_target_bonus,
        status: isSingle ? 'active' : 'inactive_condition',
        reason: isSingle ? '単体対象条件を満たしています' : `複数敵出現中（出現数: ${appearedCount}）`,
      },
    });
  }

  // コアブレイク補正の組み込み枠（ブレイク時は ×1.5 相当を active、未ブレイク時は残コア数等の理由付きで inactive_condition）
  if (evaluatedByBucket.has('core_break_mul')) {
    const isBroken = enemySnap?.coreState === 'broken';
    let breakReason: string;
    if (!enemySnap) {
      breakReason = '対象敵が見つかりません';
    } else if (isBroken) {
      breakReason = `コアブレイク中（残 ${enemySnap.breakRemainingF}F）`;
    } else if (!enemySnap.hasCore) {
      breakReason = 'コア非所持の対象';
    } else if (enemySnap.coreState === 'exposed') {
      breakReason = `コア未ブレイク（露出中・残コア ${enemySnap.currentCores}）`;
    } else {
      breakReason = `コア未露出（残コア ${enemySnap.currentCores}）`;
    }

    evaluatedByBucket.get('core_break_mul')?.push({
      bucketId: 'core_break_mul',
      trace: {
        sourceUnitId: targetEnemyId,
        sourceType: 'stage',
        label: 'コアブレイク補正 (×1.5)',
        rawValue: 0.5,
        status: isBroken ? 'active' : 'inactive_condition',
        reason: breakReason,
      },
    });
  }

  const candidates = collectCandidateModifiers(state, dataset, casterId, targetEnemyId, options);
  for (const cand of candidates) {
    const bucketList = evaluatedByBucket.get(cand.modifier.bucket);
    if (!bucketList) {
      continue;
    }

    // 数値解決（formula 優先、なければ value * stacks）
    let rawValue = 0;
    let formulaError: string | undefined;
    if (cand.modifier.formula !== undefined) {
      const fRes = evaluateFormula(cand.modifier.formula, exprEnv);
      if (!fRes.ok) {
        formulaError = fRes.error;
      } else {
        rawValue = roundTo(fRes.value * cand.stacks, 6);
      }
    } else {
      rawValue = roundTo((cand.modifier.value ?? 0) * cand.stacks, 6);
    }

    if (formulaError !== undefined) {
      bucketList.push({
        bucketId: cand.modifier.bucket,
        maxGroup: cand.modifier.max_group,
        combineOverride: cand.modifier.combine_override,
        trace: {
          sourceUnitId: cand.sourceUnitId,
          sourceType: cand.sourceType,
          label: cand.modifier.label,
          rawValue: 0,
          status: 'inactive_condition',
          reason: `数式評価エラー: ${formulaError}`,
        },
      });
      continue;
    }

    // 条件式評価
    if (cand.modifier.condition !== undefined) {
      const cRes = evaluateCondition(cand.modifier.condition, exprEnv);
      if (!cRes.ok) {
        bucketList.push({
          bucketId: cand.modifier.bucket,
          maxGroup: cand.modifier.max_group,
          combineOverride: cand.modifier.combine_override,
          trace: {
            sourceUnitId: cand.sourceUnitId,
            sourceType: cand.sourceType,
            label: cand.modifier.label,
            rawValue,
            status: 'inactive_condition',
            reason: `条件評価エラー: ${cRes.error}`,
          },
        });
        continue;
      }
      if (!cRes.value) {
        bucketList.push({
          bucketId: cand.modifier.bucket,
          maxGroup: cand.modifier.max_group,
          combineOverride: cand.modifier.combine_override,
          trace: {
            sourceUnitId: cand.sourceUnitId,
            sourceType: cand.sourceType,
            label: cand.modifier.label,
            rawValue,
            status: 'inactive_condition',
            reason: formatConditionFailureReason(cand.modifier.condition, currentMarks),
          },
        });
        continue;
      }
    }

    bucketList.push({
      bucketId: cand.modifier.bucket,
      maxGroup: cand.modifier.max_group,
      combineOverride: cand.modifier.combine_override,
      trace: {
        sourceUnitId: cand.sourceUnitId,
        sourceType: cand.sourceType,
        label: cand.modifier.label,
        rawValue,
        status: 'active',
      },
    });
  }

  // 各乗区の合成則（sum / mul / max / replace）・max_group 破棄・加算希釈伸び率を確定する
  const buckets: BucketTrace[] = [];
  let totalBucketMultiplier = 1.0;

  for (const bucketRule of rules.buckets) {
    const items = evaluatedByBucket.get(bucketRule.id) ?? [];

    // 1. max_group（または combine_override: 'max'）単位での MAX 参照破棄
    const groupMap = new Map<string, EvaluatedCandidate[]>();
    for (const item of items) {
      if (item.trace.status !== 'active') continue;
      const effectiveGroup =
        item.maxGroup ?? (item.combineOverride === 'max' ? '__override_max__' : undefined);
      if (effectiveGroup) {
        const list = groupMap.get(effectiveGroup) ?? [];
        list.push(item);
        groupMap.set(effectiveGroup, list);
      }
    }
    for (const [groupName, groupItems] of groupMap.entries()) {
      if (groupItems.length <= 1) continue;
      let winner = groupItems[0];
      for (const candidate of groupItems) {
        if (winner && candidate.trace.rawValue > winner.trace.rawValue) {
          winner = candidate;
        }
      }
      for (const candidate of groupItems) {
        if (candidate !== winner && winner) {
          candidate.trace.status = 'discarded_by_max';
          candidate.trace.reason = `MAX参照（グループ '${groupName}'）により最大値に不採用（採用: ${winner.trace.label} = ${winner.trace.rawValue}）`;
        }
      }
    }

    // 2. バケット単位の合成則適用
    let effectiveValue = 1.0;

    if (bucketRule.combine === 'max') {
      const actives = items.filter((it) => it.trace.status === 'active');
      if (actives.length > 0) {
        let winner = actives[0];
        for (const candidate of actives) {
          if (winner && candidate.trace.rawValue > winner.trace.rawValue) {
            winner = candidate;
          }
        }
        for (const candidate of actives) {
          if (candidate !== winner && winner) {
            candidate.trace.status = 'discarded_by_max';
            candidate.trace.reason = `MAX参照により最大値に不採用（採用: ${winner.trace.label} = ${winner.trace.rawValue}）`;
          }
        }
        if (winner) {
          effectiveValue = roundTo(1 + winner.trace.rawValue, 6);
          winner.trace.effectiveGainPct = roundTo(winner.trace.rawValue * 100, 2);
        }
      }
    } else if (bucketRule.combine === 'replace') {
      const actives = items.filter((it) => it.trace.status === 'active');
      if (actives.length > 0) {
        const winner = actives[actives.length - 1];
        for (const candidate of actives) {
          if (candidate !== winner && winner) {
            candidate.trace.status = 'inactive_condition';
            candidate.trace.reason = `置換ルール（replace）により後続 '${winner.trace.label}' で上書き`;
          }
        }
        if (winner) {
          effectiveValue = roundTo(1 + winner.trace.rawValue, 6);
          winner.trace.effectiveGainPct = roundTo(winner.trace.rawValue * 100, 2);
        }
      }
    } else if (bucketRule.combine === 'sum') {
      const actives = items.filter((it) => it.trace.status === 'active');
      const totalSum = actives.reduce((acc, it) => acc + it.trace.rawValue, 0);
      effectiveValue = roundTo(1 + totalSum, 6);

      // 加算希釈の実効伸び率: 当該エントリを抜いた乗区合計に対する実質増加率 (%)
      for (const item of actives) {
        const withoutSelf = 1 + (totalSum - item.trace.rawValue);
        if (withoutSelf > 0) {
          item.trace.effectiveGainPct = roundTo((item.trace.rawValue / withoutSelf) * 100, 2);
        } else {
          item.trace.effectiveGainPct = 0;
        }
      }
    } else {
      // combine === 'mul'
      const actives = items.filter((it) => it.trace.status === 'active');
      let prod = 1.0;
      for (const item of actives) {
        prod *= 1 + item.trace.rawValue;
        item.trace.effectiveGainPct = roundTo(item.trace.rawValue * 100, 2);
      }
      effectiveValue = roundTo(prod, 6);
    }

    totalBucketMultiplier *= effectiveValue;
    buckets.push({
      bucketId: bucketRule.id,
      label: bucketRule.label,
      combine: bucketRule.combine,
      effectiveValue,
      entries: items.map((it) => it.trace),
    });
  }

  // 防御・HP が未解析（null）の場合は防御減衰を省略した multiplier_only モードへフォールバックする
  const stats = enemySnap?.stats;
  const hasResolvedStats =
    stats !== undefined &&
    stats.hp !== null &&
    stats.def !== null &&
    stats.mdf !== null;
  const mode: DamageBreakdown['mode'] = hasResolvedStats ? 'estimated_damage' : 'multiplier_only';

  const totalEffectiveMultiplier = roundTo(baseMultiplier * totalBucketMultiplier, 6);

  return {
    absF: state.absF,
    subF: state.subF,
    casterId,
    actionId,
    targetEnemyId,
    baseMultiplier,
    totalEffectiveMultiplier,
    mode,
    buckets,
  };
}
