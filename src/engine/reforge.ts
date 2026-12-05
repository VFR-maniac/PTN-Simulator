// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に一切依存しない完全データ駆動の汎用再構築（Reforge）純粋モジュール。
// 特定コンビクト ID のハードコードを一切持たず、マスタ側 Convict.reforge 定義と
// 編成側 RosterEntry.reforge 設定から、検証・コスト上限算出・白値 4 ステ累計加算・
// 選択アンカーのモディファイア／アクションパッチ／解放アクション解決を一元提供する。

import type {
  AreaShackleOverride,
  Convict,
  EffectArea,
  MarkConsumeReactionSpec,
  ModifierSpec,
  ReforgeActionPatch,
  ReforgeAnchorSpec,
  ReforgeSpec,
  ReforgeStageNumber,
  RosterEntry,
  RosterFile,
  RosterReforgeStage,
} from '../schema/index.ts';
import { roundTo } from './time.ts';

export interface ReforgeStatQuad {
  hp: number;
  atk: number;
  def: number;
  mdf: number;
}

export type ReforgeValidationIssueCode =
  | 'REFORGE_UNSUPPORTED'
  | 'REFORGE_UNKNOWN_ANCHOR'
  | 'REFORGE_DUPLICATE_ANCHOR'
  | 'REFORGE_ANCHOR_STAGE_LOCKED'
  | 'REFORGE_EXCLUSIVE_GROUP_CONFLICT'
  | 'REFORGE_COST_EXCEEDED';

export interface ReforgeValidationIssue {
  code: ReforgeValidationIssueCode;
  convictId: string;
  anchorId?: string;
  exclusiveGroup?: string;
  requiredStage?: ReforgeStageNumber;
  currentStage?: RosterReforgeStage;
  usedCost?: number;
  maxCost?: number;
}

export interface ReforgeCostCapSummary {
  baseCostCap: number;
  jumpCostBonus: number;
  maxCost: number;
  hasJumpOption: boolean;
}

export interface ResolvedUnitReforge {
  supported: boolean;
  stage: RosterReforgeStage;
  jumpUnlocked: boolean;
  baseCostCap: number;
  jumpCostBonus: number;
  maxCost: number;
  hasJumpOption: boolean;
  usedCost: number;
  remainingCost: number;
  statBonuses: ReforgeStatQuad;
  selectedAnchors: ReforgeAnchorSpec[];
  selectedAnchorIdSet: ReadonlySet<string>;
  modifiers: ModifierSpec[];
  actionPatches: ReforgeActionPatch[];
  actionPatchesByActionId: ReadonlyMap<string, ReforgeActionPatch[]>;
  onMarkReactions: MarkConsumeReactionSpec[];
  unlockedActionIds: ReadonlySet<string>;
  allUnlockableActionIds: ReadonlySet<string>;
  lockedActionIds: ReadonlySet<string>;
  issues: ReforgeValidationIssue[];
}

export const ZERO_REFORGE_STATS: Readonly<ReforgeStatQuad> = {
  hp: 0,
  atk: 0,
  def: 0,
  mdf: 0,
};

const EMPTY_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_PATCH_MAP: ReadonlyMap<string, ReforgeActionPatch[]> = new Map<
  string,
  ReforgeActionPatch[]
>();

export const EMPTY_RESOLVED_REFORGE: Readonly<ResolvedUnitReforge> = {
  supported: false,
  stage: 0,
  jumpUnlocked: false,
  baseCostCap: 0,
  jumpCostBonus: 0,
  maxCost: 0,
  hasJumpOption: false,
  usedCost: 0,
  remainingCost: 0,
  statBonuses: ZERO_REFORGE_STATS,
  selectedAnchors: [],
  selectedAnchorIdSet: EMPTY_SET,
  modifiers: [],
  actionPatches: [],
  actionPatchesByActionId: EMPTY_PATCH_MAP,
  onMarkReactions: [],
  unlockedActionIds: EMPTY_SET,
  allUnlockableActionIds: EMPTY_SET,
  lockedActionIds: EMPTY_SET,
  issues: [],
};

function clampStage(stage: number | undefined): RosterReforgeStage {
  if (stage === 1 || stage === 2 || stage === 3 || stage === 4) {
    return stage;
  }
  return 0;
}

/**
 * マスタ定義と到達段階・ジャンプ解放状態から有効コスト上限を算出する純粋関数。
 * - stage === 0 のときコスト上限は 0。
 * - jump_stages 指定時は到達段階以下の該当段階ジャンプのみ有効化。
 * - jump_bonus_mode === 'cumulative' の場合は到達段階までの全ジャンプ加算を累計、
 *   既定の 'stage_only' の場合は到達段階以下の最大有効ジャンプ加算（通常は最終段階）を適用する。
 */
export function resolveReforgeCostCap(
  reforge: ReforgeSpec | undefined,
  stage: RosterReforgeStage,
  jumpUnlocked: boolean,
  jumpStages?: readonly ReforgeStageNumber[]
): ReforgeCostCapSummary {
  if (!reforge || stage === 0) {
    return { baseCostCap: 0, jumpCostBonus: 0, maxCost: 0, hasJumpOption: false };
  }

  const stageSpec = reforge.stages.find((s) => s.stage === stage);
  const baseCostCap = stageSpec?.base_cost_cap ?? 0;

  const eligibleJumpStages = reforge.stages
    .filter((s) => s.stage <= stage && (s.jump_cost_bonus ?? 0) > 0)
    .sort((a, b) => a.stage - b.stage);
  const hasJumpOption = eligibleJumpStages.length > 0;

  const jumpStageSet =
    jumpStages && jumpStages.length > 0 ? new Set<number>(jumpStages) : null;
  const activeJumpStages = eligibleJumpStages.filter((s) =>
    jumpStageSet ? jumpStageSet.has(s.stage) : jumpUnlocked
  );

  let jumpCostBonus = 0;
  if (activeJumpStages.length > 0) {
    if (reforge.jump_bonus_mode === 'cumulative') {
      for (const s of activeJumpStages) {
        jumpCostBonus += s.jump_cost_bonus ?? 0;
      }
    } else {
      const top = activeJumpStages[activeJumpStages.length - 1]!;
      jumpCostBonus = top.jump_cost_bonus ?? 0;
    }
  }

  return {
    baseCostCap,
    jumpCostBonus,
    maxCost: baseCostCap + jumpCostBonus,
    hasJumpOption,
  };
}

/**
 * 到達段階 1..stage の深化白値ボーナス（HP / ATK / DEF / MDF）を累計合算する純粋関数。
 */
export function getReforgeCumulativeStatBonuses(
  convict: Pick<Convict, 'reforge'> | undefined,
  rosterEntry: Pick<RosterEntry, 'reforge'> | undefined
): ReforgeStatQuad {
  const reforge = convict?.reforge;
  if (!reforge || !rosterEntry?.reforge || rosterEntry.reforge.stage === 0) {
    return ZERO_REFORGE_STATS;
  }
  const stage = clampStage(rosterEntry.reforge.stage);
  if (stage === 0) {
    return ZERO_REFORGE_STATS;
  }

  let hp = 0;
  let atk = 0;
  let def = 0;
  let mdf = 0;
  for (const st of reforge.stages) {
    if (st.stage <= stage) {
      hp += st.stat_bonuses.hp ?? 0;
      atk += st.stat_bonuses.atk ?? 0;
      def += st.stat_bonuses.def ?? 0;
      mdf += st.stat_bonuses.mdf ?? 0;
    }
  }

  return {
    hp: roundTo(hp, 4),
    atk: roundTo(atk, 4),
    def: roundTo(def, 4),
    mdf: roundTo(mdf, 4),
  };
}

/**
 * コンビクトの reforge.anchors に定義された全 unlock_action_ids の和集合を返す純粋関数。
 */
export function getAllReforgeUnlockableActionIds(
  convict: Pick<Convict, 'reforge'> | undefined
): Set<string> {
  const ids = new Set<string>();
  if (!convict?.reforge) return ids;
  for (const anchor of convict.reforge.anchors) {
    for (const actionId of anchor.unlock_action_ids) {
      ids.add(actionId);
    }
  }
  return ids;
}

/**
 * 編成ユニットの再構築設定を完全解決し、検証結果・コスト・白値加算・有効アンカー・
 * モディファイア・アクションパッチ・解放／未解放アクションを一括返却する純粋関数。
 */
export function resolveUnitReforge(
  convict: Pick<Convict, 'id' | 'reforge'> | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined
): ResolvedUnitReforge {
  const reforge = convict?.reforge;
  const config = rosterEntry?.reforge;
  if (!reforge && !config) {
    return EMPTY_RESOLVED_REFORGE;
  }
  const convictId = convict?.id ?? rosterEntry?.convict_id ?? '';
  const requestedStage = clampStage(config?.stage);
  const requestedAnchorIds = config?.selected_anchor_ids ?? [];
  if (!reforge) {
    if (requestedStage === 0 && requestedAnchorIds.length === 0) {
      return EMPTY_RESOLVED_REFORGE;
    }
    return {
      ...EMPTY_RESOLVED_REFORGE,
      issues: [
        {
          code: 'REFORGE_UNSUPPORTED',
          convictId,
          currentStage: requestedStage,
        },
      ],
    };
  }
  const jumpUnlocked = Boolean(
    config?.jump_unlocked || (config?.jump_stages && config.jump_stages.length > 0)
  );
  const issues: ReforgeValidationIssue[] = [];
  const allUnlockableActionIds = getAllReforgeUnlockableActionIds(convict);

  const costCap = resolveReforgeCostCap(reforge, requestedStage, jumpUnlocked, config?.jump_stages);
  const statBonuses = getReforgeCumulativeStatBonuses(convict, rosterEntry);

  const anchorById = new Map<string, ReforgeAnchorSpec>();
  for (const anchor of reforge.anchors) {
    anchorById.set(anchor.id, anchor);
  }

  const seenAnchorIds = new Set<string>();
  const seenExclusiveGroup = new Map<string, string>();
  const validSelectedAnchors: ReforgeAnchorSpec[] = [];
  let usedCost = 0;

  for (const anchorId of requestedAnchorIds) {
    if (seenAnchorIds.has(anchorId)) {
      issues.push({
        code: 'REFORGE_DUPLICATE_ANCHOR',
        convictId,
        anchorId,
      });
      continue;
    }
    seenAnchorIds.add(anchorId);

    const anchor = anchorById.get(anchorId);
    if (!anchor) {
      issues.push({
        code: 'REFORGE_UNKNOWN_ANCHOR',
        convictId,
        anchorId,
      });
      continue;
    }

    if (anchor.min_stage > requestedStage) {
      issues.push({
        code: 'REFORGE_ANCHOR_STAGE_LOCKED',
        convictId,
        anchorId,
        requiredStage: anchor.min_stage,
        currentStage: requestedStage,
      });
      continue;
    }

    if (anchor.exclusive_group) {
      const prevAnchorId = seenExclusiveGroup.get(anchor.exclusive_group);
      if (prevAnchorId) {
        issues.push({
          code: 'REFORGE_EXCLUSIVE_GROUP_CONFLICT',
          convictId,
          anchorId,
          exclusiveGroup: anchor.exclusive_group,
        });
        continue;
      }
      seenExclusiveGroup.set(anchor.exclusive_group, anchor.id);
    }

    usedCost += anchor.cost;
    validSelectedAnchors.push(anchor);
  }

  if (usedCost > costCap.maxCost) {
    issues.push({
      code: 'REFORGE_COST_EXCEEDED',
      convictId,
      usedCost,
      maxCost: costCap.maxCost,
    });
  }

  const selectedAnchorIdSet = new Set<string>();
  const modifiers: ModifierSpec[] = [];
  const actionPatches: ReforgeActionPatch[] = [];
  const actionPatchesByActionId = new Map<string, ReforgeActionPatch[]>();
  const onMarkReactions: MarkConsumeReactionSpec[] = [];
  const unlockedActionIds = new Set<string>();

  for (const anchor of validSelectedAnchors) {
    selectedAnchorIdSet.add(anchor.id);
    for (const mod of anchor.modifiers) {
      modifiers.push(mod);
    }
    for (const patch of anchor.action_patches) {
      actionPatches.push(patch);
      const list = actionPatchesByActionId.get(patch.target_action_id) ?? [];
      list.push(patch);
      actionPatchesByActionId.set(patch.target_action_id, list);
    }
    for (const rx of anchor.on_mark_reactions ?? []) {
      onMarkReactions.push(rx);
    }
    for (const actionId of anchor.unlock_action_ids) {
      unlockedActionIds.add(actionId);
    }
  }

  const lockedActionIds = new Set<string>();
  for (const actionId of allUnlockableActionIds) {
    if (!unlockedActionIds.has(actionId)) {
      lockedActionIds.add(actionId);
    }
  }

  return {
    supported: true,
    stage: requestedStage,
    jumpUnlocked,
    baseCostCap: costCap.baseCostCap,
    jumpCostBonus: costCap.jumpCostBonus,
    maxCost: costCap.maxCost,
    hasJumpOption: costCap.hasJumpOption,
    usedCost,
    remainingCost: costCap.maxCost - usedCost,
    statBonuses,
    selectedAnchors: validSelectedAnchors,
    selectedAnchorIdSet,
    modifiers,
    actionPatches,
    actionPatchesByActionId,
    onMarkReactions,
    unlockedActionIds,
    allUnlockableActionIds,
    lockedActionIds,
    issues,
  };
}

/**
 * 編成ユニットの再構築整合性チェックを実行し、問題一覧を返す純粋関数。
 */
export function validateUnitReforge(
  convict: Pick<Convict, 'id' | 'reforge'> | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined
): ReforgeValidationIssue[] {
  return resolveUnitReforge(convict, rosterEntry).issues;
}

/**
 * 指定アクションが再構築アンカー解放限定であり、現在未解放であるかを判定する純粋関数。
 */
export function isActionLockedByReforge(
  convict: Pick<Convict, 'id' | 'reforge'> | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined,
  actionId: string
): { locked: boolean; requiredAnchorIds: string[] } {
  if (!convict?.reforge) {
    return { locked: false, requiredAnchorIds: [] };
  }
  const requiredAnchorIds = convict.reforge.anchors
    .filter((a) => a.unlock_action_ids.includes(actionId))
    .map((a) => a.id);
  if (requiredAnchorIds.length === 0) {
    return { locked: false, requiredAnchorIds: [] };
  }
  const resolved = resolveUnitReforge(convict, rosterEntry);
  return {
    locked: !resolved.unlockedActionIds.has(actionId),
    requiredAnchorIds,
  };
}

/**
 * 再構築パッチによるアクション範囲上書き（area_override）を解決する純粋関数。
 */
export function resolveReforgeActionAreaOverride(
  actionId: string,
  resolvedReforge: ResolvedUnitReforge | undefined
): EffectArea | undefined {
  const patches = resolvedReforge?.actionPatchesByActionId.get(actionId);
  if (!patches || patches.length === 0) return undefined;
  let area: EffectArea | undefined;
  for (const patch of patches) {
    if (patch.area_override !== undefined) {
      area = patch.area_override;
    }
  }
  return area;
}

/**
 * 枷オーバーライドおよび再構築パッチを統合してアクションの実効範囲を解決する純粋関数。
 */
export function resolvePatchedActionArea(
  actionId: string,
  baseArea: EffectArea,
  shackleOverrides: readonly AreaShackleOverride[] | undefined,
  shackle: number,
  resolvedReforge: ResolvedUnitReforge | undefined
): EffectArea {
  let effective = baseArea;
  if (shackleOverrides && shackleOverrides.length > 0) {
    for (const ov of shackleOverrides) {
      if (shackle >= ov.min_shackle) {
        effective = ov.area;
      }
    }
  }
  const patched = resolveReforgeActionAreaOverride(actionId, resolvedReforge);
  return patched ?? effective;
}

/**
 * 再構築パッチにより、バフ継続中の自然 EG 回復停止が解除されているかを判定する純粋関数。
 */
export function allowsPassiveEnergyRegenDuringBuff(
  actionId: string,
  resolvedReforge: ResolvedUnitReforge | undefined
): boolean {
  const patches = resolvedReforge?.actionPatchesByActionId.get(actionId);
  if (!patches || patches.length === 0) return false;
  return patches.some((p) => p.allow_passive_energy_regen_during_buff === true);
}

/**
 * 再構築パッチにより加算されるアクション別ダメージボーナス合計を算出する純粋関数。
 */
export function getReforgeActionDmgBonus(
  actionId: string,
  resolvedReforge: ResolvedUnitReforge | undefined
): number {
  const patches = resolvedReforge?.actionPatchesByActionId.get(actionId);
  if (!patches || patches.length === 0) return 0;
  let sum = 0;
  for (const p of patches) {
    if (typeof p.dmg_bonus === 'number' && Number.isFinite(p.dmg_bonus)) {
      sum += p.dmg_bonus;
    }
  }
  return roundTo(sum, 6);
}

/**
 * 再構築パッチにより有効化されたターゲットマークフィルタを取得する純粋関数。
 */
export function getReforgeActionTargetMarkFilter(
  actionId: string,
  resolvedReforge: ResolvedUnitReforge | undefined
): string | undefined {
  const patches = resolvedReforge?.actionPatchesByActionId.get(actionId);
  if (!patches || patches.length === 0) return undefined;
  let markTag: string | undefined;
  for (const p of patches) {
    if (p.enable_target_mark_filter !== undefined) {
      markTag = p.enable_target_mark_filter;
    }
  }
  return markTag;
}

/**
 * 編成全体の再構築設定を一意に表す決定論的キャッシュ署名を生成する純粋関数。
 */
export function buildRosterReforgeSignature(roster: RosterFile | undefined): string {
  if (!roster) return '';
  return roster.entries
    .map((entry) => {
      const rf = entry.reforge;
      if (!rf || rf.stage === 0) return `${entry.convict_id}:0`;
      const anchors = [...rf.selected_anchor_ids].sort().join(',');
      const jump = rf.jump_stages?.length
        ? `j[${[...rf.jump_stages].sort().join(',')}]`
        : rf.jump_unlocked
          ? 'j1'
          : 'j0';
      return `${entry.convict_id}:${rf.stage}:${jump}:${anchors}`;
    })
    .join('|');
}
