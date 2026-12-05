// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に一切依存しない純粋 TypeScript の基礎ステータス成長補間（白値）・
// コンビクト充溢（眼目の鍵 0/+3%/+6%/+10%・緑値乗区）・刻印部位ステータス（slot_stats）合算モジュール。
//
// 重要仕様（白値と緑値の厳密分離）：
// - 基礎ステータス（白値）は Lv1〜90 補間値 ＋ 服従度 4 ステータス加算（HP/ATK/DEF/MDF）＋ 再構築深化 ATK 加算のみ。
// - コンビクト充溢（眼目の鍵）は白値ではなく「緑値（ATK%/HP%/DEF%/MDF% 乗区）」であり、
//   枷・刻印パネル ATK%・スキルバフ等と同一の ATK% 乗区へ加算・希釈される。
//   白値参照ギミック（飲み込み基礎 ATK 参照・白値入替等）へ充溢は一切加算しない。

import {
  getConvictComplianceMaxPct,
  type ActionSpec,
  type Convict,
  type Crimebrand,
  type DefenseKind,
  type RosterEntry,
} from '../schema/index.ts';
import { getReforgeCumulativeStatBonuses } from './reforge.ts';
import { roundTo } from './time.ts';

/** 眼目の鍵（コンビクト充溢）0〜3 段階の緑値パーセンテージ加算テーブル */
export const OVERFLOW_STAT_BONUS_TABLE = [0, 0.03, 0.06, 0.1] as const;

export type OverflowLevel = 0 | 1 | 2 | 3;

export type WhiteStatSwapKind = 'atk_mdf' | 'atk_def';

export interface ResolveBaseStatsOptions {
  /** 白値入替指定（例: 離塵【破禁】中の 'atk_mdf'）。入替は白値のみに行い緑値へは混入しない */
  swapWhiteStats?: WhiteStatSwapKind | null;
}

export interface StatGrowthAnchor {
  readonly level: number;
  /** Lv1 = 0.0, Lv90 = 1.0 に正規化した単調増加成長係数 */
  readonly progress: number;
}

/**
 * 無期迷途の Lv1〜90 基礎ステータス成長曲線（ランク 0→1→2→3 昇格ジャンプ込みの区分線形モデル）。
 * 将来実機検算データが得られた際に本アンカーテーブル差し替えのみで全コンビクトへ反映可能。
 */
export const BASE_STAT_GROWTH_ANCHORS: readonly StatGrowthAnchor[] = [
  { level: 1, progress: 0.0 },
  { level: 20, progress: 0.182 }, // P0 上限
  { level: 21, progress: 0.218 }, // P1 昇格ジャンプ
  { level: 40, progress: 0.409 }, // P1 上限
  { level: 41, progress: 0.455 }, // P2 昇格ジャンプ
  { level: 70, progress: 0.768 }, // P2 上限（Lv90 比 約 82%）
  { level: 71, progress: 0.812 }, // P3 昇格ジャンプ
  { level: 80, progress: 0.906 }, // Lv80（Lv90 比 約 93%）
  { level: 90, progress: 1.0 },
] as const;

export interface StatQuad {
  hp: number;
  atk: number;
  def: number;
  mdf: number;
}

export type ComplianceBonusSource =
  | 'compliance_pct'
  | 'legacy_atk_fallback'
  | 'legacy_compliance'
  | 'default_max';

export interface ResolvedComplianceBonus extends StatQuad {
  /** 解決された服従度パーセント（旧 ATK 直接加算フォールバック時は null） */
  pct: number | null;
  /** 対象コンビクトの服従度上限（通常 100、200% 対応キャラは 200） */
  maxPct: number;
  /** 解決経路（compliance_pct / 旧 ATK 互換 / 旧 compliance 互換 / 省略時既定 MAX） */
  source: ComplianceBonusSource;
}

export interface ConvictEffectiveBaseStats {
  level: number;
  /** Lv1〜90 補間直後の素ステータス（白値） */
  rawLevel: StatQuad;
  /** 純粋白値（Lv 補間 + 服従度 4 ステ加算 + 再構築 ATK 加算、白値入替適用後。充溢は絶対に含めない） */
  base: StatQuad;
  /** 服従度による白値 4 ステータス加算詳細 */
  complianceBonus: ResolvedComplianceBonus;
  /** 服従度による白値 ATK 加算（後方互換ショートカット＝complianceBonus.atk） */
  complianceAtkBonus: number;
  /** 再構築段階（0 = OFF / 1..4） */
  reforgeStage: number;
  /** 再構築深化による白値 4 ステータス累計加算（HP / ATK / DEF / MDF） */
  reforgeBonus: StatQuad;
  /** 再構築深化による白値 ATK 加算（後方互換ショートカット＝reforgeBonus.atk） */
  reforgeAtkBonus: number;
  /** 編成に入力されている眼目の鍵段階 (0..3) */
  requestedOverflowLevel: OverflowLevel;
  /** 実際に適用される充溢段階（level === 90 のときのみ有効、Lv90 未満時は強制 0） */
  overflowLevel: OverflowLevel;
  /** 眼目の鍵による緑値%加算（0 | 0.03 | 0.06 | 0.10） */
  overflowBonusPct: number;
  /** UI パネル単独表示用の目安 ATK 加算値（実計算では必ず overflowBonusPct を緑値 atk_pct へ合算） */
  overflowBonusAtk: number;
  /** 白値入替（例: 離塵【破禁】の白値 ATK ⇔ MDF 入替）が適用されているか */
  whiteStatSwapped: boolean;
  attackSpeed: number;
  block: number;
}

export interface EquippedSlotStatItem {
  crimebrandId: string;
  slot: '1' | '2' | '3';
  stat: string;
  value: number;
  unit: 'pct' | 'flat';
}

export interface EquippedCrimebrandSlotStatsSummary {
  entries: EquippedSlotStatItem[];
  totals: Record<string, number>;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function resolveGrowthProgress(level: number): number {
  if (level <= 1) return 0;
  if (level >= 90) return 1;

  for (let i = 0; i < BASE_STAT_GROWTH_ANCHORS.length - 1; i += 1) {
    const lo = BASE_STAT_GROWTH_ANCHORS[i]!;
    const hi = BASE_STAT_GROWTH_ANCHORS[i + 1]!;
    if (level >= lo.level && level <= hi.level) {
      if (hi.level === lo.level) return hi.progress;
      const ratio = (level - lo.level) / (hi.level - lo.level);
      return lo.progress + (hi.progress - lo.progress) * ratio;
    }
  }
  return 1;
}

/**
 * Lv1 / Lv90 の基礎ステータスから任意 Lv (1〜90) の白値ステータスを区分線形＋昇格ジャンプで補間する。
 * 境界厳密保証：level <= 1 で厳密に lv1Value、level >= 90 で厳密に lv90Value を返す。
 */
export function interpolateBaseStat(lv1Value: number, lv90Value: number, level: number): number {
  if (!Number.isFinite(level) || level >= 90) {
    return lv90Value;
  }
  if (level <= 1) {
    return lv1Value;
  }
  const progress = resolveGrowthProgress(level);
  const interpolated = lv1Value + (lv90Value - lv1Value) * progress;
  return Math.round(interpolated);
}

/**
 * コンビクト固有の服従度報酬定義と編成エントリから、白値へ加算する 4 ステータス（HP / ATK / DEF / MDF）を解決する純粋ヘルパ。
 * 優先順位：
 * 1. `compliance_pct` が明示指定されている場合は最優先で適用（0 指定時は全加算 0）。
 * 2. `compliance_pct` 未指定かつ旧 `compliance_atk_bonus` または `compliance_atk` が明示指定されている場合は
 *    後方互換フォールバックとして ATK 加算のみ適用。
 * 3. 上記いずれも未指定で旧 `compliance` が明示指定されている場合はそのパーセント値を適用。
 * 4. すべて未指定の場合は対象コンビクトの最大値（通常 100%、ヘラ 200%）を自動適用。
 */
export function resolveComplianceBonus(
  convict: Pick<Convict, 'compliance_max_pct' | 'compliance_bonuses'> | undefined,
  rosterEntry:
    | Pick<RosterEntry, 'compliance_pct' | 'compliance_atk_bonus' | 'compliance_atk' | 'compliance'>
    | undefined
): ResolvedComplianceBonus {
  const maxPct = getConvictComplianceMaxPct(convict);

  const sumBonusesUpTo = (pct: number): StatQuad => {
    const clampedPct = clampInt(pct, 0, maxPct);
    let hp = 0;
    let atk = 0;
    let def = 0;
    let mdf = 0;
    for (const step of convict?.compliance_bonuses ?? []) {
      if (step.pct <= clampedPct) {
        hp += step.hp ?? 0;
        atk += step.atk ?? 0;
        def += step.def ?? 0;
        mdf += step.mdf ?? 0;
      }
    }
    return {
      hp: roundTo(hp, 4),
      atk: roundTo(atk, 4),
      def: roundTo(def, 4),
      mdf: roundTo(mdf, 4),
    };
  };

  if (
    typeof rosterEntry?.compliance_pct === 'number' &&
    Number.isFinite(rosterEntry.compliance_pct)
  ) {
    const pct = clampInt(rosterEntry.compliance_pct, 0, maxPct);
    return {
      ...sumBonusesUpTo(pct),
      pct,
      maxPct,
      source: 'compliance_pct',
    };
  }

  const legacyAtk =
    typeof rosterEntry?.compliance_atk_bonus === 'number' &&
    Number.isFinite(rosterEntry.compliance_atk_bonus)
      ? rosterEntry.compliance_atk_bonus
      : typeof rosterEntry?.compliance_atk === 'number' &&
          Number.isFinite(rosterEntry.compliance_atk)
        ? rosterEntry.compliance_atk
        : undefined;
  if (legacyAtk !== undefined) {
    return {
      hp: 0,
      atk: roundTo(Math.max(0, legacyAtk), 4),
      def: 0,
      mdf: 0,
      pct: null,
      maxPct,
      source: 'legacy_atk_fallback',
    };
  }

  if (
    typeof rosterEntry?.compliance === 'number' &&
    Number.isFinite(rosterEntry.compliance)
  ) {
    const pct = clampInt(rosterEntry.compliance, 0, maxPct);
    return {
      ...sumBonusesUpTo(pct),
      pct,
      maxPct,
      source: 'legacy_compliance',
    };
  }

  return {
    ...sumBonusesUpTo(maxPct),
    pct: maxPct,
    maxPct,
    source: 'default_max',
  };
}

/**
 * コンビクト定義と編成エントリから、純粋白値（base）と眼目の鍵充溢（緑値 overflowBonusPct）を厳密分離して解決する。
 * convict.base_stats 未定義時は null を返す。
 */
export function resolveConvictEffectiveBaseStats(
  convict: Convict | undefined,
  rosterEntry: RosterEntry | undefined,
  options?: ResolveBaseStatsOptions
): ConvictEffectiveBaseStats | null {
  if (!convict?.base_stats) {
    return null;
  }

  const { lv1, lv90, attack_speed: attackSpeed, block } = convict.base_stats;
  const level = clampInt(rosterEntry?.level ?? 90, 1, 90);

  const rawLevel: StatQuad = {
    hp: interpolateBaseStat(lv1.hp, lv90.hp, level),
    atk: interpolateBaseStat(lv1.atk, lv90.atk, level),
    def: interpolateBaseStat(lv1.def, lv90.def, level),
    mdf: interpolateBaseStat(lv1.mdf, lv90.mdf, level),
  };

  const complianceBonus = resolveComplianceBonus(convict, rosterEntry);
  const complianceAtkBonus = complianceBonus.atk;
  const reforgeStage =
    convict.reforge && rosterEntry?.reforge?.stage && rosterEntry.reforge.stage > 0
      ? rosterEntry.reforge.stage
      : 0;
  const structuredReforgeBonus = getReforgeCumulativeStatBonuses(convict, rosterEntry);
  const legacyReforgeAtkBonus = Math.max(
    0,
    Number.isFinite(rosterEntry?.reforge_atk_bonus) ? (rosterEntry?.reforge_atk_bonus ?? 0) : 0
  );
  // 構造化再構築（stage > 0）が有効な場合は段階累計 4 ステ加算を優先し、OFF 時のみ旧 reforge_atk_bonus を後方互換フォールバック適用
  const reforgeBonus: StatQuad =
    reforgeStage > 0
      ? structuredReforgeBonus
      : { hp: 0, atk: legacyReforgeAtkBonus, def: 0, mdf: 0 };
  const reforgeAtkBonus = reforgeBonus.atk;

  // 白値（base）：stat_override が明示された場合は優先、通常は Lv補間 + 服従度4ステ + 再構築4ステ（充溢は絶対に混ぜない）
  const preSwapBaseAtk =
    typeof rosterEntry?.stat_override?.atk === 'number' &&
    Number.isFinite(rosterEntry.stat_override.atk)
      ? rosterEntry.stat_override.atk
      : roundTo(rawLevel.atk + complianceBonus.atk + reforgeBonus.atk, 4);
  const baseHp =
    typeof rosterEntry?.stat_override?.hp === 'number' &&
    Number.isFinite(rosterEntry.stat_override.hp)
      ? rosterEntry.stat_override.hp
      : roundTo(rawLevel.hp + complianceBonus.hp + reforgeBonus.hp, 4);
  const preSwapBaseDef = roundTo(rawLevel.def + complianceBonus.def + reforgeBonus.def, 4);
  const preSwapBaseMdf = roundTo(rawLevel.mdf + complianceBonus.mdf + reforgeBonus.mdf, 4);

  const swapKind = options?.swapWhiteStats ?? null;
  let baseAtk = preSwapBaseAtk;
  let baseDef = preSwapBaseDef;
  let baseMdf = preSwapBaseMdf;
  let whiteStatSwapped = false;

  // 白値入替（例: 離塵【破禁】は服従度 MDF+45 を加算済みの白値 MDF と白値 ATK を入替。眼目の鍵・2/5枷等の緑値バフは入替後の白値へ掛かる）
  if (swapKind === 'atk_mdf') {
    baseAtk = preSwapBaseMdf;
    baseMdf = preSwapBaseAtk;
    whiteStatSwapped = true;
  } else if (swapKind === 'atk_def') {
    baseAtk = preSwapBaseDef;
    baseDef = preSwapBaseAtk;
    whiteStatSwapped = true;
  }

  const base: StatQuad = {
    hp: baseHp,
    atk: baseAtk,
    def: baseDef,
    mdf: baseMdf,
  };

  // コンビクト充溢（眼目の鍵）：Lv90 到達時のみ緑値%加算を有効化、Lv90 未満時は強制 0
  const requestedOverflowLevel = clampInt(rosterEntry?.overflow_level ?? 0, 0, 3) as OverflowLevel;
  const overflowLevel: OverflowLevel = level === 90 ? requestedOverflowLevel : 0;
  const overflowBonusPct = OVERFLOW_STAT_BONUS_TABLE[overflowLevel];
  const overflowBonusAtk = Math.round(base.atk * overflowBonusPct);

  return {
    level,
    rawLevel,
    base,
    complianceBonus,
    complianceAtkBonus,
    reforgeStage,
    reforgeBonus,
    reforgeAtkBonus,
    requestedOverflowLevel,
    overflowLevel,
    overflowBonusPct,
    overflowBonusAtk,
    whiteStatSwapped,
    attackSpeed,
    block,
  };
}

/**
 * 編成ユニットが装着している全刻印の部位ステータス（slot_stats: I / II / III）を収集・集計する純粋ヘルパ。
 */
export function collectEquippedCrimebrandSlotStats(
  rosterEntry: RosterEntry | undefined,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): EquippedCrimebrandSlotStatsSummary {
  const entries: EquippedSlotStatItem[] = [];
  const totals: Record<string, number> = {};

  if (!rosterEntry) {
    return { entries, totals };
  }

  for (const cbId of rosterEntry.crimebrands) {
    const cb = crimebrandMaster[cbId];
    if (!cb?.slot_stats) continue;

    for (const slotKey of ['1', '2', '3'] as const) {
      const slotStat = cb.slot_stats[slotKey];
      if (!slotStat || !Number.isFinite(slotStat.value) || slotStat.value === 0) continue;
      entries.push({
        crimebrandId: cbId,
        slot: slotKey,
        stat: slotStat.stat,
        value: slotStat.value,
        unit: slotStat.unit ?? 'pct',
      });
      totals[slotStat.stat] = roundTo((totals[slotStat.stat] ?? 0) + slotStat.value, 6);
    }
  }

  return { entries, totals };
}

/**
 * 刻印の部位ステータス（stat 名）が、今回の攻撃（damage_tags / defenseKind / action.category）の
 * どの乗区バケットへ合算されるかを判定する純粋マッピング関数。
 */
export function resolveSlotStatTargetBucket(
  stat: string,
  expandedTags: readonly string[],
  defenseKind: DefenseKind,
  actionCategory: ActionSpec['category'] | undefined
): string | null {
  switch (stat) {
    case 'atk_pct':
      return 'atk_pct';
    case 'dmg_up':
    case 'dmg_pct':
      return 'dmg_up';
    case 'skill_dmg':
    case 'skill_dmg_pct':
      if (
        expandedTags.includes('skill') ||
        expandedTags.includes('ult') ||
        expandedTags.includes('ecb') ||
        actionCategory === 'ult' ||
        actionCategory === 'ecb'
      ) {
        return 'dmg_up';
      }
      return null;
    case 'normal_dmg':
    case 'normal_dmg_pct':
      if (expandedTags.includes('normal') || actionCategory === 'normal') {
        return 'dmg_up';
      }
      return null;
    case 'physical_dmg':
    case 'phys_dmg_pct':
      if (defenseKind === 'physical' || expandedTags.includes('physical')) {
        return 'dmg_up';
      }
      return null;
    case 'magic_dmg':
    case 'magic_dmg_pct':
      if (defenseKind === 'magic' || expandedTags.includes('magic')) {
        return 'dmg_up';
      }
      return null;
    case 'elemental_dmg':
    case 'elemental_dmg_pct':
      if (
        expandedTags.includes('burn') ||
        expandedTags.includes('freeze') ||
        expandedTags.includes('electro') ||
        expandedTags.includes('magic')
      ) {
        return 'elemental_dmg_up';
      }
      return null;
    case 'freeze_dmg':
      if (expandedTags.includes('freeze')) {
        return 'elemental_dmg_up';
      }
      return null;
    case 'summon_dmg':
      if (expandedTags.includes('summon')) {
        return 'dmg_up';
      }
      return null;
    case 'crit_rate':
    case 'crit_rate_pct':
      return 'crit_rate';
    case 'crit_dmg':
    case 'crit_dmg_pct':
      return 'crit_dmg';
    default:
      return null;
  }
}
