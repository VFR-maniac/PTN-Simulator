// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  CombineRule,
  CritEvalMode,
  DamageRouting,
  DefenseKind,
  LocalizedText,
  ModifierSourceType,
  PendingVerificationScope,
  PendingVerificationStatus,
  PeriodicDotEvaluationMode,
  VerificationCategory,
} from './common.ts';

export type BucketEntryStatus = 'active' | 'discarded_by_max' | 'inactive_condition';

export type AssumedActionRequirement =
  | 'move'
  | 'front_tile'
  | 'reposition'
  | 'potestas'
  | 'ult'
  | 'core_break'
  | 'enemy_defeat';

export type DependencyKind =
  | 'mark'
  | 'core_break'
  | 'field'
  | 'buff'
  | 'last_ult'
  | 'passive_always';

export interface DependencyTrace {
  kind: DependencyKind;
  label: string;
  sourceUnitId: string;
  commandId?: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF?: number;
  effectSubF?: number;
  effectPriority?: number;
  seq?: number;
  stateKey?: string;
  detail?: string;
}

export interface BucketEntryTrace {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  label: string;
  rawValue: number;
  status: BucketEntryStatus;
  reason?: string;
  effectiveGainPct?: number;
  dependencies?: DependencyTrace[];
  conditionExpr?: string;
  modifierId?: string;
  /** 発動仮定モードで仮定充足・仮定発火に依存した場合の要アクション種別 */
  assumedRequirements?: AssumedActionRequirement[];
}

export interface BucketTrace {
  bucketId: string;
  label: string;
  combine: CombineRule;
  effectiveValue: number;
  /** false の場合は effectiveMultiplier に乗算せず攻防ステータス計算のみへ接続する */
  appliesToMultiplier?: boolean;
  /** 数値表示単位（既定 'pct'） */
  valueUnit?: 'pct' | 'flat';
  entries: BucketEntryTrace[];
}

export interface AppliedSlotStatEntry {
  crimebrandId: string;
  slot: '1' | '2' | '3';
  stat: string;
  value: number;
  unit: 'pct' | 'flat';
  bucketId: string | null;
  applied: boolean;
}

export interface AppliedStatModifierEntry {
  kind: 'def_down_pct' | 'penetration_pct' | 'penetration_flat' | 'atk_flat' | 'atk_down_pct';
  sourceUnitId: string;
  label: string;
  value: number;
  unit: 'pct' | 'flat';
  modifierId?: string;
}

export interface DamageStatContext {
  level: number;
  overflowLevel: number;
  /** 眼目の鍵・充溢による緑値%加算分（0 | 0.03 | 0.06 | 0.10）。白値 baseAtk には一切含めない */
  overflowBonusPct: number;
  /** Lv1〜90 補間直後の素ステータス（白値・白値入替時は入替元の素値） */
  rawLevelAtk: number;
  /** 服従度による白値加算（白値入替時は入替元の服従度加算） */
  complianceAtkBonus: number;
  /** 解決された服従度パーセント（旧 ATK 直接加算フォールバック時は null） */
  compliancePct?: number | null;
  /** 再構築深化による白値基礎 ATK 加算 */
  reforgeAtkBonus: number;
  /** 再構築段階（0 = OFF / 1..4） */
  reforgeStage?: number;
  /** 再構築深化による白値 4 ステータス累計加算（HP / ATK / DEF / MDF） */
  reforgeStatBonus?: {
    hp: number;
    atk: number;
    def: number;
    mdf: number;
  };
  /** 純粋白値: rawLevel + complianceBonus + reforgeStatBonus（白値入替時は入替後白値、充溢は含めない） */
  baseAtk: number;
  /** 緑値合計: スキル・枷・刻印セット効果・刻印部位 slot_stats・コンビクト充溢 overflowBonusPct の ATK% 合計 */
  atkPctUp: number;
  /** ATK ダウン合計 */
  atkPctDown: number;
  /** 固定加算 ATK 合計 */
  atkFlat: number;
  /** 最終 ATK: baseAtk * (1 + atkPctUp) * Math.max(0, 1 - atkPctDown) + atkFlat */
  finalAtk: number;
  defenseKind: DefenseKind;
  /** 敵基礎防御（物理なら def、魔法なら mdf、防御無視なら 0） */
  enemyBaseDef: number;
  enemyDefSource: 'override' | 'stage' | 'fallback_zero';
  /** DEF/MDF ダウン合計（魔法ダメージ時は凍結マーク 1 層につき -2% 最大 5 層=-10% を自動合算） */
  defDownPct: number;
  /** 凍結マーク由来の MDF ダウン分（0..0.10） */
  freezeMdfDownPct: number;
  /** 物理／魔法貫通合計 */
  penetrationPct: number;
  /** 固定貫通合計 */
  penetrationFlat: number;
  /** 最終防御: defenseKind === 'true' ? 0 : Math.max(0, enemyBaseDef * Math.max(0, 1 - defDownPct) * Math.max(0, 1 - penetrationPct) - penetrationFlat) */
  finalDef: number;
  /** 有効攻防差: Math.max(finalAtk - finalDef, finalAtk * 0.05) */
  effectiveAttackTerm: number;
  /** 最低保証 5% 保底発動フラグ（finalAtk - finalDef < finalAtk * 0.05） */
  isMinimumGuaranteed: boolean;
  /** 刻印部位ステ（slot_stats）が反映されたか */
  slotStatsApplied: boolean;
  /** 反映された刻印部位ステの明細配列 */
  slotStatsBreakdown: AppliedSlotStatEntry[];
  /** 白値入替（例: 離塵【破禁】の白値 ATK ⇔ MDF 入替）が発動しているか */
  whiteStatSwapped?: boolean;
  /** 適用された減防・貫通・固定ATK・ATKダウンの由来明細（凍結マーク分含む） */
  statModifiersBreakdown?: AppliedStatModifierEntry[];
}

export type VerificationSourceType =
  | 'convict'
  | 'crimebrand'
  | 'potestas'
  | 'stage'
  | 'rules'
  | 'engine';

export type VerificationItemOrigin =
  | 'explicit'
  | 'event_confidence'
  | 'frame_accuracy'
  | 'engine_builtin';

export interface VerificationItem {
  /** 全データ横断で一意なキー（重複排除・active/global 照合用） */
  itemKey: string;
  sourceType: VerificationSourceType;
  sourceId: string;
  sourceLabel: LocalizedText;
  /** リポジトリ相対パス（例: 'data/master/convicts/requiem.yaml' / 'src/engine/stats.ts'） */
  filePath: string;
  fieldPath: string;
  status: PendingVerificationStatus;
  category: VerificationCategory;
  currentValue: string;
  summary: LocalizedText;
  howToVerify: LocalizedText;
  /** 何が実測・確定されれば仮置きが解除されるかの明示 */
  resolutionHint: LocalizedText;
  scope?: PendingVerificationScope;
  origin: VerificationItemOrigin;
}

export interface DamageVerificationSummary {
  assumedCount: number;
  estimatedCount: number;
  totalPendingCount: number;
  items: VerificationItem[];
}

export interface AppliedCritSourceEntry {
  kind:
    | 'base_crit_rate'
    | 'crit_rate'
    | 'crit_dmg'
    | 'overflow_conversion'
    | 'enable_skill_crit'
    | 'guaranteed_crit';
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  label: string;
  value: number;
  modifierId?: string;
}

export type CritEligibilityReason =
  | 'normal_default'
  | 'action_allowed'
  | 'skill_crit_enabled'
  | 'guaranteed_crit'
  | 'skill_default_disabled'
  | 'periodic_dot_disabled'
  | 'forbidden';

export interface DamageCritContext {
  critMode: CritEvalMode;
  canCrit: boolean;
  canCritReason: CritEligibilityReason;
  guaranteedCrit: boolean;
  /** コンビクト基礎クリティカル率（既定 0） */
  baseCritRate: number;
  /** クランプ前の動的クリティカル率合計（>= 0） */
  rawCritRate: number;
  /** 判定用クランプ済みクリティカル率（0..1） */
  effectiveCritRate: number;
  /** 100% 超過クリティカル率: Math.max(0, rawCritRate - 1.0) */
  overflowCritRate: number;
  /** 超過クリ率→クリダメ変換係数の合計 */
  overflowConversionRatio: number;
  /** 超過クリ率から変換加算されたクリダメ分 */
  overflowConvertedCritDmg: number;
  /** 基礎クリティカルダメージ倍率（1.50） */
  baseCritDmgMult: number;
  /** 加算クリダメ合計（変換加算を除く） */
  critDmgBonus: number;
  /** 最終クリダメ倍率: 1.50 + critDmgBonus + overflowConvertedCritDmg */
  critDmgMult: number;
  /** 現在の評価モード（expected / guaranteed / all_crit）で実際に適用されたクリティカル乗区倍率 */
  appliedCritMultiplier: number;
  /** 全クリモードでクリティカル発動対象となるヒットか（canCrit && (guaranteedCrit || effectiveCritRate > 0)） */
  isCritEligibleHit: boolean;
  /** 非確定クリ可能ヒットか（canCrit && !guaranteedCrit && 0 < effectiveCritRate < 1） */
  isUncertainCritHit: boolean;
  /** 確定クリまたはクリ率 100% 以上ヒットか（canCrit && (guaranteedCrit || effectiveCritRate >= 1)） */
  isGuaranteedOrFullCritHit: boolean;
  /** 単発ヒットのクリティカル発生確率（確定クリ=1、クリ不可=0、それ以外=effectiveCritRate） */
  hitCritProbability: number;
  /** 適用されたクリ系ソース内訳 */
  sources: AppliedCritSourceEntry[];
}

export interface DamageBreakdown {
  absF: number;
  subF: number;
  evalMaxPriority?: number;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  baseMultiplier: number;
  totalEffectiveMultiplier: number;
  mode: 'multiplier_only' | 'estimated_damage';
  /** 推定実ダメージ（base_stats 未定義時は null） */
  estimatedDamage?: number | null;
  /** 基礎ステータス（白値）・充溢（緑値）・攻防減算・5% 保底の内訳 */
  statContext?: DamageStatContext | null;
  /** ヒット単位の動的クリティカル評価内訳（生値クリ率・超過変換・3モード適用倍率） */
  critContext?: DamageCritContext | null;
  buckets: BucketTrace[];
  /** 周期 DoT ティック由来のダメージ計算か */
  isPeriodicDot?: boolean;
  /** 周期 DoT 定義 ID（例: 'lichen_departing_flame_dot'） */
  dotId?: string;
  /** 周期 DoT の発生源マークタグ（例: 'burn_mark'） */
  dotSourceMark?: string;
  /** 当該マーク付与セッション内の 1 始まりティック番号 */
  dotTickIndex?: number;
  /** 周期 DoT のステータス評価方式（動的評価 / 付与時スナップショット） */
  dotEvaluationMode?: PeriodicDotEvaluationMode;
  /** 敵扱い召喚物向けダメージルーティング区分（'normal_enemy' | 'ignore_in_score' | 'transfer_to_linked_enemy'） */
  damageRouting?: DamageRouting;
  /** true の場合は実効ダメージ集計・ファインダースコアから除外（ヒット内訳のみ透明確認用） */
  excludedFromScore?: boolean;
  /** damageRouting === 'transfer_to_linked_enemy' 時の転送先敵インスタンス ID */
  transferredToEnemyId?: string | null;
  /** このダメージ計算イベントに直接影響した仮置き・推定項目の依存トレース（高速探索時は省略可） */
  verification?: DamageVerificationSummary;
}
