// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に一切依存しない完全データ駆動の汎用再構築（Reforge）純粋モジュール。
// 特定コンビクト ID のハードコードを一切持たず、マスタ側 Convict.reforge 定義・
// 汎用 EX（限突鋲地点）カタログ・編成側 RosterEntry.reforge 設定から、
// 検証・累計コスト上限＆深化/ジャンプ個別解放算出・白値 4 ステ累計加算・
// 選択アンカー＆EX のモディファイア／アクションパッチ／解放アクション解決を一元提供する。

import {
  DEFAULT_REFORGE_JUMP_REQUIRED_NODES,
  DEFAULT_REFORGE_STAT_REQUIRED_NODES,
  getDefaultReforgeStatNodeId,
  type AreaShackleOverride,
  type AreaSpec,
  type AttackRangePatch,
  type Convict,
  type EffectArea,
  type EnergyRecoveryBonusSpec,
  type MarkConsumeReactionSpec,
  type ModifierSourceType,
  type ModifierSpec,
  type ReforgeActionPatch,
  type ReforgeAnchorSpec,
  type ReforgeBuffMultiplierSpec,
  type ReforgeExAnchorSpec,
  type ReforgePassivePatch,
  type ReforgeSpec,
  type ReforgeStageNumber,
  type ReforgeStageSpec,
  type RosterEntry,
  type RosterFile,
  type RosterReforgeConfig,
  type RosterReforgeStage,
  type Tendency,
} from '../schema/index.ts';
import { resolveEffectiveAreaSpec } from './area.ts';
import { roundTo } from './time.ts';

export const DEFAULT_MAX_REFORGE_EX_ANCHORS = 1;

export type ReforgeExAnchorCatalog = Readonly<Record<string, ReforgeExAnchorSpec>>;

export interface ReforgeStatQuad {
  hp: number;
  atk: number;
  def: number;
  mdf: number;
}

export interface ResolvedReforgeStatNode {
  id: string;
  stage: ReforgeStageNumber;
  statBonuses: ReforgeStatQuad;
  requiredUnlockedNodes: number;
  enabled: boolean;
}

export interface ResolvedReforgeJumpNode {
  stage: ReforgeStageNumber;
  jumpIndex: number;
  costBonus: number;
  requiredUnlockedNodes: number;
  enabled: boolean;
}

export type ReforgeValidationIssueCode =
  | 'REFORGE_UNSUPPORTED'
  | 'REFORGE_UNKNOWN_ANCHOR'
  | 'REFORGE_DUPLICATE_ANCHOR'
  | 'REFORGE_ANCHOR_STAGE_LOCKED'
  | 'REFORGE_EXCLUSIVE_GROUP_CONFLICT'
  | 'REFORGE_UNKNOWN_EX_ANCHOR'
  | 'REFORGE_DUPLICATE_EX_ANCHOR'
  | 'REFORGE_EX_STAGE_LOCKED'
  | 'REFORGE_EX_TENDENCY_MISMATCH'
  | 'REFORGE_EX_LIMIT_EXCEEDED'
  | 'REFORGE_COST_EXCEEDED';

export interface ReforgeValidationIssue {
  code: ReforgeValidationIssueCode;
  convictId: string;
  anchorId?: string;
  exAnchorId?: string;
  exclusiveGroup?: string;
  requiredStage?: ReforgeStageNumber;
  currentStage?: RosterReforgeStage;
  convictTendency?: Tendency;
  allowedTendencies?: Tendency[];
  maxExAnchors?: number;
  usedCost?: number;
  maxCost?: number;
}

export interface ReforgeCostCapSummary {
  baseCostCap: number;
  jumpCostBonus: number;
  maxCost: number;
  hasJumpOption: boolean;
}

export interface ReforgeExEligibility {
  eligible: boolean;
  reason?: 'reforge_unsupported' | 'stage_locked' | 'tendency_mismatch';
  requiredStage?: ReforgeStageNumber;
  allowedTendencies?: Tendency[];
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
  statNodes: ResolvedReforgeStatNode[];
  jumpNodes: ResolvedReforgeJumpNode[];
  disabledNodeCount: number;
  selectedAnchors: ReforgeAnchorSpec[];
  selectedAnchorIdSet: ReadonlySet<string>;
  selectedExAnchors: ReforgeExAnchorSpec[];
  selectedExAnchorIdSet: ReadonlySet<string>;
  maxExAnchors: number;
  modifiers: ModifierSpec[];
  actionPatches: ReforgeActionPatch[];
  actionPatchesByActionId: ReadonlyMap<string, ReforgeActionPatch[]>;
  passivePatches?: ReforgePassivePatch[];
  passivePatchesByModifierId?: ReadonlyMap<string, ReforgePassivePatch[]>;
  buffMultipliers?: ReforgeBuffMultiplierSpec[];
  energyRecoveryBonuses?: EnergyRecoveryBonusSpec[];
  attackRangePatches?: AttackRangePatch[];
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
const EMPTY_PASSIVE_PATCH_MAP: ReadonlyMap<string, ReforgePassivePatch[]> = new Map<
  string,
  ReforgePassivePatch[]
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
  statNodes: [],
  jumpNodes: [],
  disabledNodeCount: 0,
  selectedAnchors: [],
  selectedAnchorIdSet: EMPTY_SET,
  selectedExAnchors: [],
  selectedExAnchorIdSet: EMPTY_SET,
  maxExAnchors: DEFAULT_MAX_REFORGE_EX_ANCHORS,
  modifiers: [],
  actionPatches: [],
  actionPatchesByActionId: EMPTY_PATCH_MAP,
  passivePatches: [],
  passivePatchesByModifierId: EMPTY_PASSIVE_PATCH_MAP,
  buffMultipliers: [],
  energyRecoveryBonuses: [],
  attackRangePatches: [],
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

export function resolveReforgeStageStatNodeId(stageSpec: ReforgeStageSpec): string {
  return (
    stageSpec.stat_node?.id ??
    stageSpec.stat_node_id ??
    getDefaultReforgeStatNodeId(stageSpec.stage)
  );
}

export function resolveReforgeStageStatRequiredNodes(stageSpec: ReforgeStageSpec): number {
  return (
    stageSpec.stat_node?.required_unlocked_nodes ??
    stageSpec.stat_required_unlocked_nodes ??
    DEFAULT_REFORGE_STAT_REQUIRED_NODES[stageSpec.stage]
  );
}

export function resolveReforgeStageJumpCostBonus(stageSpec: ReforgeStageSpec): number {
  return stageSpec.jump_node?.cost_bonus ?? stageSpec.jump_cost_bonus ?? 0;
}

export function resolveReforgeStageJumpRequiredNodes(stageSpec: ReforgeStageSpec): number {
  return (
    stageSpec.jump_node?.required_unlocked_nodes ??
    stageSpec.jump_required_unlocked_nodes ??
    DEFAULT_REFORGE_JUMP_REQUIRED_NODES[stageSpec.stage] ??
    0
  );
}

function getStageStatBonusesQuad(stageSpec: ReforgeStageSpec): ReforgeStatQuad {
  const src = stageSpec.stat_node?.stat_bonuses ?? stageSpec.stat_bonuses;
  return {
    hp: roundTo(src.hp ?? 0, 4),
    atk: roundTo(src.atk ?? 0, 4),
    def: roundTo(src.def ?? 0, 4),
    mdf: roundTo(src.mdf ?? 0, 4),
  };
}

/**
 * 到達段階 1..stage の深化ノード一覧（実機解放条件メタデータ・個別未開放状態付き）を解決する純粋関数。
 * disabledStatNodeIds 省略・空配列時は到達段階までの全深化ノードがデフォルト解放となる。
 */
export function resolveReforgeStatNodes(
  reforge: ReforgeSpec | undefined,
  stage: RosterReforgeStage,
  disabledStatNodeIds?: readonly string[]
): ResolvedReforgeStatNode[] {
  if (!reforge || stage === 0) {
    return [];
  }
  const disabledSet =
    disabledStatNodeIds && disabledStatNodeIds.length > 0
      ? new Set<string>(disabledStatNodeIds)
      : null;

  return reforge.stages
    .filter((s) => s.stage <= stage)
    .sort((a, b) => a.stage - b.stage)
    .map((s) => {
      const id = resolveReforgeStageStatNodeId(s);
      const statBonuses = getStageStatBonusesQuad(s);
      const requiredUnlockedNodes = resolveReforgeStageStatRequiredNodes(s);
      return {
        id,
        stage: s.stage,
        statBonuses,
        requiredUnlockedNodes,
        enabled: disabledSet ? !disabledSet.has(id) : true,
      };
    });
}

/**
 * 到達段階 1..stage のジャンプノード一覧（実機解放条件メタデータ・個別未開放状態付き）を解決する純粋関数。
 * - jump_unlocked === false が明示された既存 YAML は到達段階以下の全ジャンプを未開放として扱う後方互換を維持。
 * - jump_stages 明示時は指定段階のみ有効（disabled_jump_stages との差集合）。
 * - 上記未指定（既定）または jump_unlocked === true の場合は到達段階以下の全ジャンプを既定解放とし、
 *   disabled_jump_stages で個別未開放除外する。
 */
export function resolveReforgeJumpNodes(
  reforge: ReforgeSpec | undefined,
  stage: RosterReforgeStage,
  config?: Pick<
    RosterReforgeConfig,
    'jump_unlocked' | 'jump_stages' | 'disabled_jump_stages'
  >
): ResolvedReforgeJumpNode[] {
  if (!reforge || stage === 0) {
    return [];
  }
  const eligible = reforge.stages
    .filter((s) => s.stage <= stage && resolveReforgeStageJumpCostBonus(s) > 0)
    .sort((a, b) => a.stage - b.stage);

  const disabledSet =
    config?.disabled_jump_stages && config.disabled_jump_stages.length > 0
      ? new Set<number>(config.disabled_jump_stages)
      : null;
  const legacyWhitelist =
    config?.jump_stages && config.jump_stages.length > 0
      ? new Set<number>(config.jump_stages)
      : null;
  const legacyAllOff = config?.jump_unlocked === false && !legacyWhitelist;

  return eligible.map((s, idx) => {
    let enabled: boolean;
    if (legacyAllOff) {
      enabled = false;
    } else if (legacyWhitelist) {
      enabled = legacyWhitelist.has(s.stage) && !(disabledSet?.has(s.stage) ?? false);
    } else {
      enabled = !(disabledSet?.has(s.stage) ?? false);
    }
    return {
      stage: s.stage,
      jumpIndex: idx + 1,
      costBonus: resolveReforgeStageJumpCostBonus(s),
      requiredUnlockedNodes: resolveReforgeStageJumpRequiredNodes(s),
      enabled,
    };
  });
}

/**
 * マスタ定義と到達段階・ジャンプ解放状態から有効コスト上限を算出する純粋関数。
 * - stage === 0 のときコスト上限は 0。
 * - 既定では到達段階以下の全ジャンプが解放され、disabledJumpStages に含まれる段階のみ個別除外する。
 * - jumpUnlocked === false 指定時は全ジャンプ未開放（後方互換）。
 * - jump_bonus_mode === 'cumulative'（実機確定の既定）は有効ジャンプを累計加算、
 *   'stage_only' の場合は有効ジャンプのうち最大段階のみを加算する。
 */
export function resolveReforgeCostCap(
  reforge: ReforgeSpec | undefined,
  stage: RosterReforgeStage,
  jumpUnlocked = true,
  jumpStages?: readonly ReforgeStageNumber[],
  disabledJumpStages?: readonly ReforgeStageNumber[]
): ReforgeCostCapSummary {
  if (!reforge || stage === 0) {
    return { baseCostCap: 0, jumpCostBonus: 0, maxCost: 0, hasJumpOption: false };
  }

  const stageSpec = reforge.stages.find((s) => s.stage === stage);
  const baseCostCap = stageSpec?.base_cost_cap ?? 0;

  const jumpNodes = resolveReforgeJumpNodes(reforge, stage, {
    jump_unlocked: jumpUnlocked,
    jump_stages: jumpStages ? [...jumpStages] : undefined,
    disabled_jump_stages: disabledJumpStages ? [...disabledJumpStages] : undefined,
  });
  const hasJumpOption = jumpNodes.length > 0;
  const activeJumpNodes = jumpNodes.filter((n) => n.enabled);

  let jumpCostBonus = 0;
  if (activeJumpNodes.length > 0) {
    if (reforge.jump_bonus_mode === 'stage_only') {
      const top = activeJumpNodes[activeJumpNodes.length - 1]!;
      jumpCostBonus = top.costBonus;
    } else {
      for (const n of activeJumpNodes) {
        jumpCostBonus += n.costBonus;
      }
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
 * 到達段階 1..stage の有効な深化白値ボーナス（HP / ATK / DEF / MDF）を累計合算する純粋関数。
 * disabled_stat_node_ids に含まれる未開放深化ノードは加算から除外する。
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

  const statNodes = resolveReforgeStatNodes(
    reforge,
    stage,
    rosterEntry.reforge.disabled_stat_node_ids
  );

  let hp = 0;
  let atk = 0;
  let def = 0;
  let mdf = 0;
  for (const node of statNodes) {
    if (!node.enabled) continue;
    hp += node.statBonuses.hp;
    atk += node.statBonuses.atk;
    def += node.statBonuses.def;
    mdf += node.statBonuses.mdf;
  }

  return {
    hp: roundTo(hp, 4),
    atk: roundTo(atk, 4),
    def: roundTo(def, 4),
    mdf: roundTo(mdf, 4),
  };
}

/**
 * コンビクトが特定の EX（限突鋲地点）を装備可能かを判定する純粋ヘルパ（エンジン／UI 共通単一ソース）。
 * 絶対不変条件：convict.reforge 未定義（再構築未実装）のコンビクトは特化一致でも装備不可。
 */
export function canConvictEquipReforgeExAnchor(
  convict: (Pick<Convict, 'reforge'> & Partial<Pick<Convict, 'tendency'>>) | undefined,
  exAnchor: ReforgeExAnchorSpec,
  currentStage?: RosterReforgeStage
): ReforgeExEligibility {
  if (!convict?.reforge) {
    return { eligible: false, reason: 'reforge_unsupported' };
  }
  if (currentStage !== undefined && currentStage < exAnchor.min_stage) {
    return {
      eligible: false,
      reason: 'stage_locked',
      requiredStage: exAnchor.min_stage,
    };
  }
  if (
    exAnchor.allowed_tendencies &&
    exAnchor.allowed_tendencies.length > 0 &&
    convict.tendency &&
    !exAnchor.allowed_tendencies.includes(convict.tendency)
  ) {
    return {
      eligible: false,
      reason: 'tendency_mismatch',
      allowedTendencies: [...exAnchor.allowed_tendencies],
    };
  }
  return { eligible: true };
}

/**
 * コンビクトの reforge.anchors（および任意 EX カタログ）に定義された全 unlock_action_ids の和集合を返す純粋関数。
 */
export function getAllReforgeUnlockableActionIds(
  convict: (Pick<Convict, 'reforge'> & Partial<Pick<Convict, 'actions'>>) | undefined,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): Set<string> {
  const ids = new Set<string>();
  if (!convict?.reforge) return ids;
  for (const anchor of convict.reforge.anchors) {
    for (const actionId of anchor.unlock_action_ids) {
      ids.add(actionId);
    }
  }
  if (reforgeExAnchors && convict.actions && convict.actions.length > 0) {
    const convictActionIds = new Set(convict.actions.map((a) => a.id));
    for (const ex of Object.values(reforgeExAnchors)) {
      for (const actionId of ex.unlock_action_ids) {
        if (convictActionIds.has(actionId)) {
          ids.add(actionId);
        }
      }
    }
  }
  return ids;
}

/**
 * 編成ユニットの再構築設定（通常アンカー・深化・ジャンプ・汎用 EX）を完全解決し、
 * 検証結果・コスト・白値加算・有効アンカー＆EX・モディファイア・アクションパッチ・解放／未解放アクションを一括返却する純粋関数。
 */
export function resolveUnitReforge(
  convict: (Pick<Convict, 'id' | 'reforge'> & Partial<Pick<Convict, 'tendency' | 'actions'>>) | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): ResolvedUnitReforge {
  const reforge = convict?.reforge;
  const config = rosterEntry?.reforge;
  if (!reforge && !config) {
    return EMPTY_RESOLVED_REFORGE;
  }
  const convictId = convict?.id ?? rosterEntry?.convict_id ?? '';
  const requestedStage = clampStage(config?.stage);
  const requestedAnchorIds = config?.selected_anchor_ids ?? [];
  const requestedExAnchorIds = config?.selected_ex_anchor_ids ?? [];

  // 絶対不変条件：再構築未実装キャラはいかなる再構築段階・通常アンカー・EX 指定も拒否し効果を一切適用しない
  if (!reforge) {
    if (
      requestedStage === 0 &&
      requestedAnchorIds.length === 0 &&
      requestedExAnchorIds.length === 0
    ) {
      return EMPTY_RESOLVED_REFORGE;
    }
    return {
      ...EMPTY_RESOLVED_REFORGE,
      issues: [
        {
          code: 'REFORGE_UNSUPPORTED',
          convictId,
          currentStage: requestedStage,
          ...(requestedExAnchorIds[0] ? { exAnchorId: requestedExAnchorIds[0] } : {}),
        },
      ],
    };
  }

  const issues: ReforgeValidationIssue[] = [];
  const allUnlockableActionIds = getAllReforgeUnlockableActionIds(convict, reforgeExAnchors);

  const statNodes = resolveReforgeStatNodes(
    reforge,
    requestedStage,
    config?.disabled_stat_node_ids
  );
  const jumpNodes = resolveReforgeJumpNodes(reforge, requestedStage, config);
  const jumpUnlocked = jumpNodes.some((n) => n.enabled);
  const disabledNodeCount =
    statNodes.filter((n) => !n.enabled).length + jumpNodes.filter((n) => !n.enabled).length;

  const costCap = resolveReforgeCostCap(
    reforge,
    requestedStage,
    config?.jump_unlocked ?? true,
    config?.jump_stages,
    config?.disabled_jump_stages
  );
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

  // 汎用 EX（限突鋲地点）の検証＆解決（再構築実装済みかつ段階Ⅰ以上・特化一致・同時装備上限内のみ適用）
  const exCatalog = reforgeExAnchors ?? {};
  const seenExAnchorIds = new Set<string>();
  const validSelectedExAnchors: ReforgeExAnchorSpec[] = [];

  for (const exId of requestedExAnchorIds) {
    if (seenExAnchorIds.has(exId)) {
      issues.push({
        code: 'REFORGE_DUPLICATE_EX_ANCHOR',
        convictId,
        exAnchorId: exId,
      });
      continue;
    }
    seenExAnchorIds.add(exId);

    const exAnchor = exCatalog[exId];
    if (!exAnchor) {
      issues.push({
        code: 'REFORGE_UNKNOWN_EX_ANCHOR',
        convictId,
        exAnchorId: exId,
      });
      continue;
    }

    if (requestedStage === 0 || exAnchor.min_stage > requestedStage) {
      issues.push({
        code: 'REFORGE_EX_STAGE_LOCKED',
        convictId,
        exAnchorId: exId,
        requiredStage: exAnchor.min_stage,
        currentStage: requestedStage,
      });
      continue;
    }

    if (
      exAnchor.allowed_tendencies &&
      exAnchor.allowed_tendencies.length > 0 &&
      convict?.tendency &&
      !exAnchor.allowed_tendencies.includes(convict.tendency)
    ) {
      issues.push({
        code: 'REFORGE_EX_TENDENCY_MISMATCH',
        convictId,
        exAnchorId: exId,
        convictTendency: convict.tendency,
        allowedTendencies: [...exAnchor.allowed_tendencies],
      });
      continue;
    }

    if (validSelectedExAnchors.length >= DEFAULT_MAX_REFORGE_EX_ANCHORS) {
      issues.push({
        code: 'REFORGE_EX_LIMIT_EXCEEDED',
        convictId,
        exAnchorId: exId,
        maxExAnchors: DEFAULT_MAX_REFORGE_EX_ANCHORS,
      });
      continue;
    }

    usedCost += exAnchor.cost;
    validSelectedExAnchors.push(exAnchor);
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
  const selectedExAnchorIdSet = new Set<string>();
  const modifiers: ModifierSpec[] = [];
  const actionPatches: ReforgeActionPatch[] = [];
  const actionPatchesByActionId = new Map<string, ReforgeActionPatch[]>();
  const passivePatches: ReforgePassivePatch[] = [];
  const passivePatchesByModifierId = new Map<string, ReforgePassivePatch[]>();
  const buffMultipliers: ReforgeBuffMultiplierSpec[] = [];
  const energyRecoveryBonuses: EnergyRecoveryBonusSpec[] = [];
  const attackRangePatches: AttackRangePatch[] = [];
  const onMarkReactions: MarkConsumeReactionSpec[] = [];
  const unlockedActionIds = new Set<string>();

  const applyAnchorEffects = (
    item: Pick<
      ReforgeAnchorSpec,
      | 'modifiers'
      | 'action_patches'
      | 'passive_patches'
      | 'buff_multipliers'
      | 'energy_recovery_bonuses'
      | 'attack_range_patches'
      | 'on_mark_reactions'
      | 'unlock_action_ids'
    >
  ) => {
    for (const mod of item.modifiers) {
      modifiers.push(mod);
    }
    for (const patch of item.action_patches) {
      actionPatches.push(patch);
      const list = actionPatchesByActionId.get(patch.target_action_id) ?? [];
      list.push(patch);
      actionPatchesByActionId.set(patch.target_action_id, list);
    }
    for (const pPatch of item.passive_patches ?? []) {
      passivePatches.push(pPatch);
      const list = passivePatchesByModifierId.get(pPatch.target_modifier_id) ?? [];
      list.push(pPatch);
      passivePatchesByModifierId.set(pPatch.target_modifier_id, list);
    }
    for (const bm of item.buff_multipliers ?? []) {
      buffMultipliers.push(bm);
    }
    for (const erb of item.energy_recovery_bonuses ?? []) {
      energyRecoveryBonuses.push(erb);
    }
    for (const rangePatch of item.attack_range_patches ?? []) {
      attackRangePatches.push(rangePatch);
    }
    for (const rx of item.on_mark_reactions ?? []) {
      onMarkReactions.push(rx);
    }
    for (const actionId of item.unlock_action_ids) {
      unlockedActionIds.add(actionId);
    }
  };

  for (const anchor of validSelectedAnchors) {
    selectedAnchorIdSet.add(anchor.id);
    applyAnchorEffects(anchor);
  }

  for (const exAnchor of validSelectedExAnchors) {
    selectedExAnchorIdSet.add(exAnchor.id);
    applyAnchorEffects(exAnchor);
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
    statNodes,
    jumpNodes,
    disabledNodeCount,
    selectedAnchors: validSelectedAnchors,
    selectedAnchorIdSet,
    selectedExAnchors: validSelectedExAnchors,
    selectedExAnchorIdSet,
    maxExAnchors: DEFAULT_MAX_REFORGE_EX_ANCHORS,
    modifiers,
    actionPatches,
    actionPatchesByActionId,
    passivePatches,
    passivePatchesByModifierId,
    buffMultipliers,
    energyRecoveryBonuses,
    attackRangePatches,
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
  convict: (Pick<Convict, 'id' | 'reforge'> & Partial<Pick<Convict, 'tendency' | 'actions'>>) | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): ReforgeValidationIssue[] {
  return resolveUnitReforge(convict, rosterEntry, reforgeExAnchors).issues;
}

/**
 * 指定アクションが再構築アンカー解放限定であり、現在未解放であるかを判定する純粋関数。
 */
export function isActionLockedByReforge(
  convict: (Pick<Convict, 'id' | 'reforge'> & Partial<Pick<Convict, 'tendency' | 'actions'>>) | undefined,
  rosterEntry: Pick<RosterEntry, 'convict_id' | 'reforge'> | undefined,
  actionId: string,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): { locked: boolean; requiredAnchorIds: string[] } {
  if (!convict?.reforge) {
    return { locked: false, requiredAnchorIds: [] };
  }
  const requiredAnchorIds = convict.reforge.anchors
    .filter((a) => a.unlock_action_ids.includes(actionId))
    .map((a) => a.id);
  if (reforgeExAnchors) {
    for (const ex of Object.values(reforgeExAnchors)) {
      if (ex.unlock_action_ids.includes(actionId)) {
        requiredAnchorIds.push(ex.id);
      }
    }
  }
  if (requiredAnchorIds.length === 0) {
    return { locked: false, requiredAnchorIds: [] };
  }
  const resolved = resolveUnitReforge(convict, rosterEntry, reforgeExAnchors);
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
  baseArea: AreaSpec,
  shackleOverrides: readonly AreaShackleOverride[] | undefined,
  shackle: number,
  resolvedReforge: ResolvedUnitReforge | undefined
): AreaSpec {
  const effective = resolveEffectiveAreaSpec(baseArea, shackleOverrides, shackle);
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
 * 再構築パッチにより加算されるアクション由来バフ持続時間の増減フレーム（buff_duration_delta_f）を合算する純粋関数。
 */
export function getReforgeActionBuffDurationDeltaF(
  actionId: string,
  modifierId: string,
  resolvedReforge: ResolvedUnitReforge | undefined
): number {
  const patches = resolvedReforge?.actionPatchesByActionId.get(actionId);
  if (!patches || patches.length === 0) return 0;
  let delta = 0;
  for (const p of patches) {
    if (p.buff_duration_delta_f === undefined || p.buff_duration_delta_f === 0) continue;
    if (
      p.target_modifier_ids &&
      p.target_modifier_ids.length > 0 &&
      !p.target_modifier_ids.includes(modifierId)
    ) {
      continue;
    }
    delta += p.buff_duration_delta_f;
  }
  return delta;
}

/**
 * 再構築パッシブパッチ（無効化・空間オーラ範囲／スタック上限／対象フィルタ書換）をパッシブへ純粋適用する関数。
 * 非対象パッシブはゼロアロケーションで元参照をそのまま返却する。
 */
export function applyReforgePassivePatches(
  passive: ModifierSpec,
  resolvedReforge: ResolvedUnitReforge | undefined
): { disabled: boolean; modifier: ModifierSpec } {
  const patches = resolvedReforge?.passivePatchesByModifierId?.get(passive.id);
  if (!patches || patches.length === 0) {
    return { disabled: false, modifier: passive };
  }
  for (const p of patches) {
    if (p.disable === true) {
      return { disabled: true, modifier: passive };
    }
  }
  if (!passive.spatial_aura) {
    return { disabled: false, modifier: passive };
  }
  let nextArea = passive.spatial_aura.area;
  let nextMaxStacks = passive.spatial_aura.max_stacks;
  let nextTargetFilter = passive.spatial_aura.target_filter;
  let changed = false;
  for (const p of patches) {
    if (p.aura_area_override !== undefined) {
      nextArea = p.aura_area_override;
      changed = true;
    }
    if (p.aura_max_stacks_override !== undefined) {
      nextMaxStacks = p.aura_max_stacks_override;
      changed = true;
    }
    if (p.aura_target_filter_override !== undefined) {
      nextTargetFilter = p.aura_target_filter_override;
      changed = true;
    }
  }
  if (!changed) {
    return { disabled: false, modifier: passive };
  }
  return {
    disabled: false,
    modifier: {
      ...passive,
      spatial_aura: {
        ...passive.spatial_aura,
        area: nextArea,
        max_stacks: nextMaxStacks,
        target_filter: nextTargetFilter,
      },
    },
  };
}

const DEFAULT_REFORGE_BUFF_MULTIPLIER_SOURCE_TYPES: readonly ModifierSourceType[] = [
  'convict',
  'ecb',
];

/**
 * 発生源ユニットの再構築アンカー（buff_multipliers）による対象バフ／マーク由来バフの乗算スケールを解決する純粋関数。
 * 非対象ユニットでは即時 1 を返却しゼロコストで通過する。
 */
export function resolveReforgeBuffMultiplier(
  resolvedReforge: ResolvedUnitReforge | undefined,
  modifier: ModifierSpec,
  sourceType: ModifierSourceType,
  targetActiveBuffs: readonly { modifier: ModifierSpec }[] | undefined,
  sourceActionId?: string
): number {
  const rules = resolvedReforge?.buffMultipliers;
  if (!rules || rules.length === 0) return 1;

  const isEnemyScoped =
    modifier.scope === 'enemy' || modifier.scope === 'all_enemies' || modifier.scope === 'target';
  let factor = 1;

  for (const rule of rules) {
    if (rule.ally_buffs_only && isEnemyScoped) continue;
    const allowedSources = rule.source_types ?? DEFAULT_REFORGE_BUFF_MULTIPLIER_SOURCE_TYPES;
    if (!allowedSources.includes(sourceType)) continue;
    if (rule.exclude_modifier_ids?.includes(modifier.id)) continue;
    if (
      rule.target_modifier_ids &&
      rule.target_modifier_ids.length > 0 &&
      !rule.target_modifier_ids.includes(modifier.id)
    ) {
      continue;
    }
    if (
      rule.target_action_ids &&
      rule.target_action_ids.length > 0 &&
      (!sourceActionId || !rule.target_action_ids.includes(sourceActionId))
    ) {
      continue;
    }
    if (rule.require_target_has_buff_or_tag !== undefined) {
      const reqTag = rule.require_target_has_buff_or_tag;
      const hasTag = Boolean(
        targetActiveBuffs?.some(
          (b) => b.modifier.id === reqTag || b.modifier.state_tags?.includes(reqTag)
        )
      );
      if (!hasTag) continue;
    }
    factor *= rule.multiplier;
  }

  return factor;
}

/**
 * 編成全体の再構築設定（段階・深化/ジャンプ個別除外・通常アンカー・EX）を一意に表す決定論的キャッシュ署名を生成する純粋関数。
 */
export function buildRosterReforgeSignature(roster: RosterFile | undefined): string {
  if (!roster) return '';
  return roster.entries
    .map((entry) => {
      const rf = entry.reforge;
      if (!rf || rf.stage === 0) return `${entry.convict_id}:0`;
      const anchors = [...rf.selected_anchor_ids].sort().join(',');
      const exAnchors = [...(rf.selected_ex_anchor_ids ?? [])].sort().join(',');
      const disabledStats = [...(rf.disabled_stat_node_ids ?? [])].sort().join(',');
      const disabledJumps = [...(rf.disabled_jump_stages ?? [])].sort((a, b) => a - b).join(',');
      const jump = rf.jump_stages?.length
        ? `j[${[...rf.jump_stages].sort((a, b) => a - b).join(',')}]`
        : rf.jump_unlocked === false
          ? 'j0'
          : 'j1';
      return `${entry.convict_id}:${rf.stage}:${jump}:ds[${disabledStats}]:dj[${disabledJumps}]:a[${anchors}]:ex[${exAnchors}]`;
    })
    .join('|');
}
