// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// データ信頼度 ＆ 情報募集中（未検証・仮置き）レジストリおよびダメージ計算項別トレーサ。
// React・DOM・ブラウザ API に一切依存しない純粋 TypeScript モジュールとして実装し、
// 全マスタ横断カタログ収集・ダメージ項ごとの厳密な仮置き依存トレース・チャート影響集計・
// 実測報告 Markdown テンプレート生成を一元提供する。

import { DEFAULT_LOCALE, resolveLocalizedText, type Locale } from '../i18n/index.ts';
import type {
  ActionEventStep,
  BucketEntryStatus,
  ChiefPotestas,
  Convict,
  Crimebrand,
  DamageBreakdown,
  DamageStatContext,
  DamageVerificationSummary,
  DefenseKind,
  GameDataset,
  LocalizedText,
  ModifierSourceType,
  PendingVerification,
  PendingVerificationScope,
  RosterEntry,
  RosterFile,
  RulesFile,
  Stage,
  Timing,
  VerificationCategory,
  VerificationItem,
} from '../schema/index.ts';
import type { DamageLedger } from './damage_ledger.ts';
import type { ResourceAnalysisResult } from './resources.ts';
import type { BattleSnapshot } from './state.ts';
import type { SimulationTimeline } from './timeline.ts';

export const BASE_STAT_INTERPOLATION_ITEM_KEY = 'engine:stats:base_stat_interpolation';

export interface IntermediateLevelUnitRef {
  unitId: string;
  label: LocalizedText;
  level: number;
}

export interface EvaluatedModifierRef {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifierId: string;
  status: BucketEntryStatus;
  crimebrandId?: string;
  provenanceActionId?: string;
  provenanceActorId?: string;
  transferTargetUnitId?: string;
  formula?: string;
  condition?: string;
}

export interface DamageVerificationTraceInput {
  dataset: GameDataset;
  state: BattleSnapshot;
  casterId: string;
  actionId: string;
  seq: number;
  targetEnemyId: string;
  defenseKind: DefenseKind;
  statContext: DamageStatContext | null;
  evaluatedModifiers: readonly EvaluatedModifierRef[];
  casterRosterEntry?: RosterEntry;
  roster?: RosterFile;
  /** 周期 DoT ティック由来ヒットの場合の厳密識別子（DoT 実発生時のみ専用仮置きを計上） */
  periodicDot?: {
    dotId: string;
    sourceMark: string;
    verificationIds?: readonly string[];
  };
}

export interface ActiveVerificationEntry {
  item: VerificationItem;
  affectedHitCount: number;
  affectedCasterIds: string[];
  affectedActionIds: string[];
  affectedTargetIds: string[];
  affectedUnitIds: string[];
}

export interface ChartVerificationAnalysis {
  stageId: string;
  rosterId: string;
  chartId: string;
  activeItems: ActiveVerificationEntry[];
  globalItems: VerificationItem[];
  activeAssumedCount: number;
  activeEstimatedCount: number;
  activeTotalCount: number;
  globalAssumedCount: number;
  globalEstimatedCount: number;
  globalTotalCount: number;
  affectedHitCount: number;
  totalHitCount: number;
}

const crimebrandByModifierIdCache = new WeakMap<
  Readonly<Record<string, Crimebrand>>,
  ReadonlyMap<string, Crimebrand>
>();

function getCrimebrandByModifierId(
  crimebrands: Readonly<Record<string, Crimebrand>>,
  modifierId: string
): Crimebrand | undefined {
  let map = crimebrandByModifierIdCache.get(crimebrands);
  if (!map) {
    const built = new Map<string, Crimebrand>();
    for (const cb of Object.values(crimebrands)) {
      for (const mod of cb.modifiers) {
        if (!built.has(mod.id)) {
          built.set(mod.id, cb);
        }
      }
      for (const trig of cb.triggers) {
        if (typeof trig === 'object' && trig !== null) {
          for (const mod of trig.modifiers) {
            if (!built.has(mod.id)) {
              built.set(mod.id, cb);
            }
          }
        }
      }
    }
    crimebrandByModifierIdCache.set(crimebrands, built);
    map = built;
  }
  return map.get(modifierId);
}

function formatTimingSummary(timing: Timing): string {
  switch (timing.mode) {
    case 'fixed':
      return `${timing.offset_f}F (fixed)`;
    case 'axis_scan':
      return `axis_scan(start_x=${timing.start_x}, base=${timing.base_f}F, ${timing.f_per_col}F/col)`;
    case 'distance':
      return `distance(base=${timing.base_f}F, ${timing.f_per_tile}F/tile, ${timing.metric})`;
  }
}

function buildDefaultResolutionHint(
  category: VerificationCategory,
  fieldPath: string
): LocalizedText {
  switch (category) {
    case 'frame_timing':
      return {
        ja: `グローバル版 15fps 録画で ${fieldPath} の実測フレーム値を確定し、confidence を measured（または frame_accuracy を measured_gl）へ更新すると解除されます。`,
        en: `Resolved once ${fieldPath} is confirmed from a Global 15fps recording and updated to verified status.`,
      };
    case 'enemy_spec':
      return {
        ja: `実機検証で ${fieldPath} の確定ステータスまたは出現・コア露出フレームを記録・反映すると解除されます。`,
        en: `Resolved once true stats or spawn/core-expose timings for ${fieldPath} are verified in-game and updated.`,
      };
    case 'base_stat_curve':
      return {
        ja: `各昇格節目（Lv20/21/40/41/70/71/80）の実機素ステータス検算で補間アンカーを確定するか、Lv1 または Lv90 ユニットを使用すると解除されます。`,
        en: `Resolved by calibrating growth anchors against Lv20/21/40/41/70/71/80 in-game base stats, or by using Lv1 / Lv90 units.`,
      };
    case 'multiplier_or_formula':
      return {
        ja: `実測ダメージ検証により ${fieldPath} の正確な計算式・乗区順序を確定すると解除されます。`,
        en: `Resolved once ${fieldPath} formula scaling or bucket ordering is confirmed via in-game damage measurements.`,
      };
    case 'resource_or_trigger':
      return {
        ja: `実機録画で ${fieldPath} のリソース回復周期・トリガー発火条件を確定すると解除されます。`,
        en: `Resolved once ${fieldPath} resource recovery intervals or trigger conditions are verified in-game.`,
      };
    case 'other':
      return {
        ja: `実機検証により ${fieldPath} の確定仕様を反映すると解除されます。`,
        en: `Resolved once ${fieldPath} is verified against live Global behavior.`,
      };
  }
}

function toExplicitItem(
  pv: PendingVerification,
  sourceType: VerificationItem['sourceType'],
  sourceId: string,
  sourceLabel: LocalizedText,
  filePath: string
): VerificationItem {
  return {
    itemKey: `${sourceType}:${sourceId}:${pv.id}`,
    sourceType,
    sourceId,
    sourceLabel,
    filePath,
    fieldPath: pv.field_path,
    status: pv.status,
    category: pv.category,
    currentValue: pv.current_value,
    summary: pv.summary,
    howToVerify: pv.how_to_verify,
    resolutionHint: buildDefaultResolutionHint(pv.category, pv.field_path),
    ...(pv.scope ? { scope: pv.scope } : {}),
    origin: 'explicit',
  };
}

function isActionTimingCoveredByExplicit(
  explicitEntries: readonly PendingVerification[],
  actionId: string
): boolean {
  for (const pv of explicitEntries) {
    const isTimingRelated = pv.category === 'frame_timing' || pv.scope?.affects_timing === true;
    if (!isTimingRelated) continue;
    if (pv.scope?.skill_ids?.includes(actionId)) {
      return true;
    }
    if (
      pv.field_path.includes(`actions.${actionId}`) ||
      pv.field_path.includes(`skills.${actionId}`) ||
      pv.field_path.startsWith('action.events')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 組み込みの中間レベル基礎ステータス補間（Lv2〜Lv89）推定項目を生成する。
 * Lv1 および Lv90 の境界では確定値を使用するため、この項目は 1 < level < 90 の場合にのみ動的に発火する。
 */
export function createBaseStatInterpolationVerificationItem(options?: {
  units?: readonly IntermediateLevelUnitRef[];
}): VerificationItem {
  const units = options?.units ?? [];
  const hasUnits = units.length > 0;

  const currentValue = hasUnits
    ? units
        .map((u) => `${resolveLocalizedText(u.label, 'en', undefined, u.unitId)} Lv.${u.level}`)
        .join(', ') + ' (piecewise-linear + promotion jumps)'
    : 'Piecewise-linear + promotion jumps (Lv2-Lv89)';

  const unitListJa = hasUnits
    ? units
        .map((u) => `${resolveLocalizedText(u.label, 'ja', undefined, u.unitId)} (Lv.${u.level})`)
        .join('・')
    : '';
  const unitListEn = hasUnits
    ? units
        .map((u) => `${resolveLocalizedText(u.label, 'en', undefined, u.unitId)} (Lv.${u.level})`)
        .join(', ')
    : '';

  const summary: LocalizedText = hasUnits
    ? {
        ja: `中間レベル対象（${unitListJa}）の基礎ステータスは Lv1・Lv90 確定値からの区分線形＋昇格ジャンプ補間（推定値）を使用しています。`,
        en: `Intermediate-level unit(s) (${unitListEn}) use piecewise-linear + promotion-jump interpolation between verified Lv1 and Lv90 stats.`,
      }
    : {
        ja: 'Lv2〜Lv89 の中間レベル基礎ステータスは Lv1・Lv90 確定値からの区分線形＋昇格ジャンプ補間（推定値）を使用します（Lv1 / Lv90 では確定値を使用）。',
        en: 'Intermediate levels (Lv2-Lv89) use piecewise-linear + promotion-jump interpolation between verified Lv1 and Lv90 stats (Lv1 and Lv90 use exact verified stats).',
      };

  return {
    itemKey: BASE_STAT_INTERPOLATION_ITEM_KEY,
    sourceType: 'engine',
    sourceId: 'stats',
    sourceLabel: {
      ja: '基礎ステータス成長補間エンジン',
      en: 'Base Stat Growth Interpolation Engine',
    },
    filePath: 'src/engine/stats.ts',
    fieldPath: 'BASE_STAT_GROWTH_ANCHORS',
    status: 'estimated',
    category: 'base_stat_curve',
    currentValue,
    summary,
    howToVerify: {
      ja: '対象コンビクトの昇格境界（Lv20/21/40/41/70/71/80）での刻印未装着・服従度0%素ステータス（HP/ATK/DEF/MDF）をゲーム内で記録し、成長係数を照合してください。',
      en: 'Record unequipped, 0% compliance base stats (HP/ATK/DEF/MDF) at promotion boundaries (Lv20/21/40/41/70/71/80) in-game to calibrate the growth anchor table.',
    },
    resolutionHint: buildDefaultResolutionHint('base_stat_curve', 'BASE_STAT_GROWTH_ANCHORS'),
    scope: { affects_damage: true },
    origin: 'engine_builtin',
  };
}

/** 単一コンビクトの明示 pending_verifications とレガシー confidence / frame_accuracy を重複なく統合抽出する */
export function collectConvictPendingVerifications(convict: Convict): VerificationItem[] {
  const filePath = `data/master/convicts/${convict.id}.yaml`;
  const explicitEntries = convict.pending_verifications ?? [];
  const items: VerificationItem[] = [];
  const seenKeys = new Set<string>();

  for (const pv of explicitEntries) {
    const item = toExplicitItem(pv, 'convict', convict.id, convict.name, filePath);
    if (!seenKeys.has(item.itemKey)) {
      seenKeys.add(item.itemKey);
      items.push(item);
    }
  }

  // イベント単位の confidence === 'assumed' を自動統合（明示 pending_verifications でカバー済みなら重複排除）
  for (const action of convict.actions) {
    if (isActionTimingCoveredByExplicit(explicitEntries, action.id)) {
      continue;
    }
    action.events.forEach((step: ActionEventStep, idx: number) => {
      if (step.confidence !== 'assumed') return;
      const itemKey = `convict:${convict.id}:event_timing:${action.id}:seq${step.seq}`;
      if (seenKeys.has(itemKey)) return;
      seenKeys.add(itemKey);
      const fieldPath = `actions.${action.id}.events[${idx}].timing`;
      const actionJa = resolveLocalizedText(action.name, 'ja', undefined, action.id);
      const actionEn = resolveLocalizedText(action.name, 'en', undefined, action.id);
      items.push({
        itemKey,
        sourceType: 'convict',
        sourceId: convict.id,
        sourceLabel: convict.name,
        filePath,
        fieldPath,
        status: 'assumed',
        category: 'frame_timing',
        currentValue: `${formatTimingSummary(step.timing)} (assumed)`,
        summary: {
          ja: `${actionJa}（seq ${step.seq}）の着弾タイミングは未実測の仮置き（confidence: assumed）です。`,
          en: `${actionEn} (seq ${step.seq}) hit timing is an unmeasured placeholder (confidence: assumed).`,
        },
        howToVerify: {
          ja: 'グローバル版 15fps 録画でアクション発動フレームから効果着弾フレームまでの差を計測してください。',
          en: 'Measure the 15fps frame delta from action cast to effect impact in a Global live recording.',
        },
        resolutionHint: buildDefaultResolutionHint('frame_timing', fieldPath),
        scope: { skill_ids: [action.id], affects_timing: true },
        origin: 'event_confidence',
      });
    });
  }

  // frame_accuracy !== 'measured_gl' の補完統合（個別 frame_timing 項目が既に網羅していれば重複出力しない）
  if (convict.frame_accuracy && convict.frame_accuracy !== 'measured_gl') {
    const hasTimingItem = items.some((it) => it.category === 'frame_timing');
    const hasEstimatedTimingItem = items.some(
      (it) => it.category === 'frame_timing' && it.status === 'estimated'
    );
    const needsFallback =
      convict.frame_accuracy === 'measured_cn' ? !hasEstimatedTimingItem : !hasTimingItem;

    if (needsFallback) {
      const itemKey = `convict:${convict.id}:frame_accuracy`;
      if (!seenKeys.has(itemKey)) {
        seenKeys.add(itemKey);
        const isCn = convict.frame_accuracy === 'measured_cn';
        items.push({
          itemKey,
          sourceType: 'convict',
          sourceId: convict.id,
          sourceLabel: convict.name,
          filePath,
          fieldPath: 'frame_accuracy',
          status: isCn ? 'estimated' : 'assumed',
          category: 'frame_timing',
          currentValue: convict.frame_accuracy,
          summary: convict.frame_notes
            ? convict.frame_notes
            : isCn
              ? {
                  ja: '大陸版実測値ベース（measured_cn）のため、グローバル版実機での15fps再検算を募集しています。',
                  en: 'Based on CN measurements (measured_cn); awaiting Global 15fps live cross-check.',
                }
              : {
                  ja: 'モーション着弾フレームが暫定値（provisional）です。15fps実機計測値を募集しています。',
                  en: 'Skill impact frames are provisional; seeking Global 15fps live measurements.',
                },
          howToVerify: {
            ja: 'グローバル版 15fps 録画で主要スキル発動から着弾・バフ適用までのフレーム数を計測してください。',
            en: 'Record key skill casts at 15fps on Global and measure frames from cast to hit/buff application.',
          },
          resolutionHint: buildDefaultResolutionHint('frame_timing', 'frame_accuracy'),
          scope: { affects_timing: true },
          origin: 'frame_accuracy',
        });
      }
    }
  }

  return items;
}

/** 単一局長権能の pending_verifications とイベント confidence === 'assumed' を重複なく統合抽出する */
export function collectPotestasPendingVerifications(pot: ChiefPotestas): VerificationItem[] {
  const filePath = 'data/master/chief_potestas.yaml';
  const explicitEntries = pot.pending_verifications ?? [];
  const items: VerificationItem[] = [];
  const seenKeys = new Set<string>();

  for (const pv of explicitEntries) {
    const item = toExplicitItem(pv, 'potestas', pot.id, pot.name, filePath);
    if (!seenKeys.has(item.itemKey)) {
      seenKeys.add(item.itemKey);
      items.push(item);
    }
  }

  if (!isActionTimingCoveredByExplicit(explicitEntries, pot.action.id)) {
    pot.action.events.forEach((step: ActionEventStep, idx: number) => {
      if (step.confidence !== 'assumed') return;
      const itemKey = `potestas:${pot.id}:event_timing:${pot.action.id}:seq${step.seq}`;
      if (seenKeys.has(itemKey)) return;
      seenKeys.add(itemKey);
      const fieldPath = `potestas.${pot.id}.action.events[${idx}].timing`;
      const nameJa = resolveLocalizedText(pot.name, 'ja', undefined, pot.id);
      const nameEn = resolveLocalizedText(pot.name, 'en', undefined, pot.id);
      items.push({
        itemKey,
        sourceType: 'potestas',
        sourceId: pot.id,
        sourceLabel: pot.name,
        filePath,
        fieldPath,
        status: 'assumed',
        category: 'frame_timing',
        currentValue: `${formatTimingSummary(step.timing)} (assumed)`,
        summary: {
          ja: `局長権能『${nameJa}』（seq ${step.seq}）の着弾フレームは未実測の仮置きです。`,
          en: `Chief Potestas '${nameEn}' (seq ${step.seq}) impact frame is an unmeasured placeholder.`,
        },
        howToVerify: {
          ja: '15fps 録画で権能発動フレームから効果発生フレームまでの差を計測してください。',
          en: 'Measure the 15fps frame delta from Potestas cast to effect application.',
        },
        resolutionHint: buildDefaultResolutionHint('frame_timing', fieldPath),
        scope: { skill_ids: [pot.action.id], affects_timing: true },
        origin: 'event_confidence',
      });
    });
  }

  return items;
}

export function collectCrimebrandPendingVerifications(cb: Crimebrand): VerificationItem[] {
  const filePath = 'data/master/crimebrands.yaml';
  const items: VerificationItem[] = [];
  const seenKeys = new Set<string>();
  for (const pv of cb.pending_verifications ?? []) {
    const item = toExplicitItem(pv, 'crimebrand', cb.id, cb.name, filePath);
    if (!seenKeys.has(item.itemKey)) {
      seenKeys.add(item.itemKey);
      items.push(item);
    }
  }
  return items;
}

export function collectStagePendingVerifications(stage: Stage): VerificationItem[] {
  const filePath = `data/stages/${stage.id}.yaml`;
  const items: VerificationItem[] = [];
  const seenKeys = new Set<string>();
  for (const pv of stage.pending_verifications ?? []) {
    const item = toExplicitItem(pv, 'stage', stage.id, stage.name, filePath);
    if (!seenKeys.has(item.itemKey)) {
      seenKeys.add(item.itemKey);
      items.push(item);
    }
  }
  return items;
}

export function collectRulesPendingVerifications(rules: RulesFile): VerificationItem[] {
  const filePath = 'data/rules/rules.yaml';
  const label: LocalizedText = { ja: '共通計算ルール', en: 'Global Combat Rules' };
  const items: VerificationItem[] = [];
  const seenKeys = new Set<string>();
  for (const pv of rules.pending_verifications ?? []) {
    const item = toExplicitItem(pv, 'rules', 'rules', label, filePath);
    if (!seenKeys.has(item.itemKey)) {
      seenKeys.add(item.itemKey);
      items.push(item);
    }
  }
  return items;
}

function compareVerificationItems(a: VerificationItem, b: VerificationItem): number {
  if (a.status !== b.status) {
    return a.status === 'assumed' ? -1 : 1;
  }
  return a.itemKey.localeCompare(b.itemKey);
}

/**
 * 全データセットから未検証・仮置き・推定（「情報募集中」）項目を重複排除しつつ一貫形式で収集する。
 * すでに実測・確定済みの項目（例: requiem req_ult1 8F、全15体の Lv1/Lv90 基礎ステ・服従度報酬）は含めない。
 */
export function collectGlobalPendingVerifications(dataset: GameDataset): VerificationItem[] {
  const byKey = new Map<string, VerificationItem>();
  const register = (item: VerificationItem) => {
    if (!byKey.has(item.itemKey)) {
      byKey.set(item.itemKey, item);
    }
  };

  for (const id of Object.keys(dataset.convicts).sort()) {
    const convict = dataset.convicts[id];
    if (!convict) continue;
    for (const item of collectConvictPendingVerifications(convict)) {
      register(item);
    }
  }

  for (const id of Object.keys(dataset.crimebrands).sort()) {
    const cb = dataset.crimebrands[id];
    if (!cb) continue;
    for (const item of collectCrimebrandPendingVerifications(cb)) {
      register(item);
    }
  }

  for (const id of Object.keys(dataset.chiefPotestas).sort()) {
    const pot = dataset.chiefPotestas[id];
    if (!pot) continue;
    for (const item of collectPotestasPendingVerifications(pot)) {
      register(item);
    }
  }

  for (const id of Object.keys(dataset.stages).sort()) {
    const stage = dataset.stages[id];
    if (!stage) continue;
    for (const item of collectStagePendingVerifications(stage)) {
      register(item);
    }
  }

  for (const item of collectRulesPendingVerifications(dataset.rules)) {
    register(item);
  }

  // 組み込みの中間レベル（Lv2〜89）補間カーブ推定ルールを登録
  register(createBaseStatInterpolationVerificationItem());

  return Array.from(byKey.values()).sort(compareVerificationItems);
}

function summarizeVerificationItems(items: readonly VerificationItem[]): DamageVerificationSummary {
  const sorted = [...items].sort(compareVerificationItems);
  let assumedCount = 0;
  let estimatedCount = 0;
  for (const item of sorted) {
    if (item.status === 'assumed') {
      assumedCount += 1;
    } else {
      estimatedCount += 1;
    }
  }
  return {
    assumedCount,
    estimatedCount,
    totalPendingCount: sorted.length,
    items: sorted,
  };
}

function extractMarkTagsFromCondition(condition: string | undefined): string[] {
  if (!condition) return [];
  const tags = new Set<string>();
  const reIn = /['"]([a-zA-Z0-9_]+)['"]\s+in\s+target\.marks/g;
  let m: RegExpExecArray | null;
  while ((m = reIn.exec(condition)) !== null) {
    if (m[1]) tags.add(m[1]);
  }
  const reStacks = /target\.mark_stacks\.([a-zA-Z0-9_]+)/g;
  while ((m = reStacks.exec(condition)) !== null) {
    if (m[1]) tags.add(m[1]);
  }
  return Array.from(tags);
}

function itemMatchesAction(
  item: VerificationItem,
  actionId: string,
  seq?: number,
  stepConfidence?: ActionEventStep['confidence']
): boolean {
  const scope = item.scope;
  // 周期 DoT 専用の仮置きは通常アクションヒットへ誤計上しない（periodicDot 経路のみで厳密照合）
  if (scope?.periodic_dot_ids && scope.periodic_dot_ids.length > 0) {
    return false;
  }
  if (scope?.skill_ids && scope.skill_ids.length > 0) {
    if (!scope.skill_ids.includes(actionId)) {
      return false;
    }
    if (item.origin === 'event_confidence' && seq !== undefined) {
      return item.itemKey.endsWith(`:${actionId}:seq${seq}`);
    }
    return true;
  }
  if (scope?.modifier_ids && scope.modifier_ids.length > 0) {
    return false;
  }
  // リソース専用（ダメージ・タイミング非関与かつ skill_ids 未指定）の仮置きは、
  // ダメージ項トレースへ水増し混入させず resourceAnalysis 側で実際の発火時のみ計上する
  if (scope?.affects_resource === true && !scope.affects_damage && !scope.affects_timing) {
    return false;
  }
  // 汎用フレーム精度フォールバックは、該当ステップが実測確定 ('measured') の場合は適用しない
  if (item.origin === 'frame_accuracy' && stepConfidence === 'measured') {
    return false;
  }
  return true;
}

/**
 * 単一ダメージ計算イベント（DamageBreakdown）の計算結果に直接影響した仮置き・推定項目のみを厳密にトレースする。
 * 無関係な味方・未発動スキル・未対象敵・Lv1/Lv90 ユニットの中間補間は一切水増し計上しない。
 */
export function traceDamageVerification(
  input: DamageVerificationTraceInput
): DamageVerificationSummary {
  const {
    dataset,
    state,
    casterId,
    actionId,
    seq,
    targetEnemyId,
    defenseKind,
    statContext,
    evaluatedModifiers,
    casterRosterEntry,
    roster,
    periodicDot,
  } = input;

  const collected = new Map<string, VerificationItem>();
  const addItem = (item: VerificationItem) => {
    if (!collected.has(item.itemKey)) {
      collected.set(item.itemKey, item);
    }
  };

  const convictItemsCache = new Map<string, VerificationItem[]>();
  const getConvictItems = (unitId: string): VerificationItem[] => {
    let list = convictItemsCache.get(unitId);
    if (!list) {
      const convict = dataset.convicts[unitId];
      list = convict ? collectConvictPendingVerifications(convict) : [];
      convictItemsCache.set(unitId, list);
    }
    return list;
  };

  const addActionTimingAndSkillItems = (
    actorId: string,
    actId: string,
    explicitSeq?: number,
    timingOnly = false
  ) => {
    if (actorId === 'chief') {
      const pot = dataset.chiefPotestas[actId];
      if (!pot) return;
      const step =
        explicitSeq !== undefined
          ? pot.action.events.find((e) => e.seq === explicitSeq)
          : pot.action.events[0];
      for (const item of collectPotestasPendingVerifications(pot)) {
        if (timingOnly && item.category !== 'frame_timing' && !item.scope?.affects_timing) {
          continue;
        }
        if (itemMatchesAction(item, actId, explicitSeq, step?.confidence)) {
          addItem(item);
        }
      }
      return;
    }

    const convict = dataset.convicts[actorId];
    if (!convict) return;
    const action = convict.actions.find((a) => a.id === actId);
    const step =
      explicitSeq !== undefined
        ? action?.events.find((e) => e.seq === explicitSeq)
        : action?.events[0];
    for (const item of getConvictItems(actorId)) {
      if (timingOnly && item.category !== 'frame_timing' && !item.scope?.affects_timing) {
        continue;
      }
      if (itemMatchesAction(item, actId, explicitSeq, step?.confidence)) {
        addItem(item);
      }
    }
  };

  // 1. 攻撃者自身および発動アクション・対象ヒットステップ
  addActionTimingAndSkillItems(casterId, actionId, periodicDot ? 1 : seq, false);

  // 1b. 周期 DoT ティック実発生時のみ、該当 DoT 定義に紐付く未検証細部を厳密計上する
  if (periodicDot) {
    const explicitIds = new Set(periodicDot.verificationIds ?? []);
    for (const item of getConvictItems(casterId)) {
      const dotScopeIds = item.scope?.periodic_dot_ids;
      const matchesScope = Boolean(dotScopeIds && dotScopeIds.includes(periodicDot.dotId));
      const rawId = item.itemKey.split(':').pop() ?? '';
      const matchesExplicit = explicitIds.size > 0 && explicitIds.has(rawId);
      if (matchesScope || matchesExplicit) {
        addItem(item);
      }
    }
  }

  // 2. この計算で実際に参照・評価されたモディファイア・装備刻印・バフ元アクション
  const enemySnap = state.enemies[targetEnemyId];
  const referencedMarkTags = new Set<string>();
  const evaluatedModifierIds = new Set<string>();
  const intermediateUnitsMap = new Map<string, IntermediateLevelUnitRef>();

  const registerIntermediateIfApplicable = (
    unitId: string,
    entry: RosterEntry | undefined,
    statOverridden = false
  ) => {
    if (!entry || statOverridden) return;
    const lv = Math.round(entry.level);
    if (lv > 1 && lv < 90 && !intermediateUnitsMap.has(unitId)) {
      const convict = dataset.convicts[unitId];
      if (!convict?.base_stats) return;
      intermediateUnitsMap.set(unitId, {
        unitId,
        label: convict.name,
        level: lv,
      });
    }
  };

  for (const ref of evaluatedModifiers) {
    evaluatedModifierIds.add(ref.modifierId);
    for (const tag of extractMarkTagsFromCondition(ref.condition)) {
      referencedMarkTags.add(tag);
    }

    if (ref.sourceType === 'crimebrand') {
      const cb =
        (ref.crimebrandId ? dataset.crimebrands[ref.crimebrandId] : undefined) ??
        getCrimebrandByModifierId(dataset.crimebrands, ref.modifierId);
      if (cb) {
        for (const item of collectCrimebrandPendingVerifications(cb)) {
          const modIds = item.scope?.modifier_ids;
          if (modIds && modIds.length > 0) {
            if (modIds.includes(ref.modifierId)) {
              addItem(item);
            }
          } else if (item.scope?.affects_damage || item.scope?.affects_timing) {
            addItem(item);
          }
        }
      }
    } else if (ref.sourceType === 'chief') {
      if (ref.provenanceActionId) {
        addActionTimingAndSkillItems('chief', ref.provenanceActionId, undefined, false);
      }
    } else if (ref.sourceType === 'convict' || ref.sourceType === 'ecb' || ref.sourceType === 'field') {
      // モディファイア ID に明示紐付けされた仮置き
      for (const item of getConvictItems(ref.sourceUnitId)) {
        if (item.scope?.modifier_ids?.includes(ref.modifierId)) {
          addItem(item);
        }
      }
      // タイムライン発動由来（バフ・デバフ・力場）の場合は発動元アクションのタイミング仮置きを紐付け
      if (ref.provenanceActionId) {
        const provActor = ref.provenanceActorId ?? ref.sourceUnitId;
        addActionTimingAndSkillItems(provActor, ref.provenanceActionId, undefined, true);
      }
    }

    // 実際に適用された白値転送（stat_transfer）元・装備者ステ参照元の中間レベル補間を判定
    if (ref.status === 'active') {
      if (ref.transferTargetUnitId && roster) {
        const transferEntry = roster.entries.find((e) => e.convict_id === ref.transferTargetUnitId);
        const atkOverridden = typeof transferEntry?.stat_override?.atk === 'number';
        registerIntermediateIfApplicable(ref.transferTargetUnitId, transferEntry, atkOverridden);
      }
      if (ref.formula && /\bbearer\.(?:base_|effective_)/.test(ref.formula) && roster) {
        const bearerEntry = roster.entries.find((e) => e.convict_id === ref.sourceUnitId);
        registerIntermediateIfApplicable(ref.sourceUnitId, bearerEntry, false);
      }
    }
  }

  // 2b. コアブレイク由来・参照マーク由来のアクションタイミング
  if (enemySnap?.coreState === 'broken' && enemySnap.coreBreakProvenance) {
    for (const contrib of enemySnap.coreBreakProvenance.contributors) {
      if (contrib.actionId) {
        addActionTimingAndSkillItems(contrib.sourceUnitId, contrib.actionId, contrib.seq, true);
      }
    }
  }

  if (statContext && statContext.freezeMdfDownPct > 0) {
    referencedMarkTags.add('freeze_mark');
  }
  if (enemySnap) {
    for (const tag of referencedMarkTags) {
      const mark = enemySnap.marks[tag];
      const prov = mark?.latestProvenance ?? mark?.firstProvenance;
      if (prov?.actionId) {
        addActionTimingAndSkillItems(prov.sourceUnitId, prov.actionId, prov.seq, true);
      }
    }
  }

  // 2c. 同フレーム・後続優先度（pri > evalMaxPriority）のニアミスイベント由来タイミング
  for (const ev of state.activeEvents) {
    if (ev.kind !== 'effect_hit' || ev.priority <= state.maxPriority) {
      continue;
    }
    const touchesTargetEnemy = ev.targetEnemyIds.includes(targetEnemyId);
    let touchesCaster = ev.targetUnit === casterId;
    if (!touchesCaster && ev.effect.type === 'buff') {
      const modScope = ev.effect.modifier.scope;
      touchesCaster =
        modScope === 'team' ||
        (modScope === 'self' && ev.actor === casterId) ||
        (modScope === 'other_allies' && ev.actor !== casterId);
    }
    const isNearMissEffect =
      ((ev.effect.type === 'core' || ev.effect.type === 'mark') && touchesTargetEnemy) ||
      (ev.effect.type === 'buff' && (touchesTargetEnemy || touchesCaster));
    if (isNearMissEffect) {
      addActionTimingAndSkillItems(ev.actor, ev.actionId, ev.seq, true);
    }
  }

  // 3. 対象敵（targetEnemyId）およびステージの敵防御・スペック・選択バフ仮置き
  const stage = dataset.stages[state.stageId];
  if (stage) {
    const usesStageEnemyDef =
      defenseKind !== 'true' && statContext !== null && statContext.enemyDefSource === 'stage';

    for (const item of collectStagePendingVerifications(stage)) {
      const scope: PendingVerificationScope | undefined = item.scope;
      if (scope?.modifier_ids && scope.modifier_ids.length > 0) {
        if (scope.modifier_ids.some((id) => evaluatedModifierIds.has(id))) {
          addItem(item);
        }
        continue;
      }
      if (scope?.enemy_ids && scope.enemy_ids.length > 0) {
        if (!scope.enemy_ids.includes(targetEnemyId)) {
          continue;
        }
      }

      const isDamageOnlyEnemySpec =
        item.category === 'enemy_spec' && scope?.affects_damage === true && !scope?.affects_timing;
      if (isDamageOnlyEnemySpec) {
        if (usesStageEnemyDef) {
          addItem(item);
        }
        continue;
      }

      const isTimingEnemySpec =
        item.category === 'enemy_spec' && scope?.affects_timing === true && !scope?.affects_damage;
      if (isTimingEnemySpec) {
        const isCoreExposeItem =
          item.fieldPath.includes('core_spec') || item.fieldPath.includes('expose');
        if (!isCoreExposeItem || enemySnap?.hasCore) {
          addItem(item);
        }
        continue;
      }

      if (scope?.affects_damage && scope?.affects_timing && item.category === 'enemy_spec') {
        if (usesStageEnemyDef || enemySnap?.hasCore) {
          addItem(item);
        }
        continue;
      }

      if (!scope || scope.affects_damage || scope.affects_timing) {
        addItem(item);
      }
    }
  }

  // 4. 共通計算ルール（rules.yaml）の仮置き
  for (const item of collectRulesPendingVerifications(dataset.rules)) {
    const scope = item.scope;
    if (scope?.periodic_dot_ids && scope.periodic_dot_ids.length > 0) {
      if (periodicDot && scope.periodic_dot_ids.includes(periodicDot.dotId)) {
        addItem(item);
      }
      continue;
    }
    if (scope?.modifier_ids && scope.modifier_ids.length > 0) {
      if (scope.modifier_ids.some((id) => evaluatedModifierIds.has(id))) {
        addItem(item);
      }
    } else if (!scope || scope.affects_damage || scope.affects_timing) {
      addItem(item);
    }
  }

  // 5. 攻撃者自身の中間レベル基礎ステ補間（1 < level < 90 のみ。Lv1 / Lv90 では絶対発火させない）
  if (statContext !== null && casterRosterEntry) {
    const atkOverridden =
      !statContext.whiteStatSwapped && typeof casterRosterEntry.stat_override?.atk === 'number';
    registerIntermediateIfApplicable(casterId, casterRosterEntry, atkOverridden);
  }

  if (intermediateUnitsMap.size > 0) {
    const units = Array.from(intermediateUnitsMap.values()).sort((a, b) =>
      a.unitId.localeCompare(b.unitId)
    );
    addItem(createBaseStatInterpolationVerificationItem({ units }));
  }

  return summarizeVerificationItems(Array.from(collected.values()));
}

function isDamageLedgerInput(
  input: readonly DamageBreakdown[] | DamageLedger
): input is DamageLedger {
  return !Array.isArray(input) && typeof input === 'object' && input !== null && 'hits' in input;
}

/**
 * 現在開いているチャート・編成・ステージで「実際に計算へ影響している仮置き（activeItems）」と
 * 「全データ情報募集中カタログ（globalItems）」を明確に分離して集計する。
 */
export function analyzeChartVerifications(
  dataset: GameDataset,
  roster: RosterFile,
  stage: Stage,
  timeline: SimulationTimeline | undefined,
  breakdowns: readonly DamageBreakdown[] | DamageLedger,
  resourceAnalysis?: ResourceAnalysisResult
): ChartVerificationAnalysis {
  const globalItems = collectGlobalPendingVerifications(dataset);
  const breakdownList: readonly DamageBreakdown[] = isDamageLedgerInput(breakdowns)
    ? breakdowns.hits.map((h) => h.breakdown)
    : breakdowns;

  interface ActiveAcc {
    item: VerificationItem;
    affectedHitCount: number;
    casters: Set<string>;
    actions: Set<string>;
    targets: Set<string>;
    units: Set<string>;
  }

  const activeMap = new Map<string, ActiveAcc>();
  const ensureAcc = (item: VerificationItem): ActiveAcc => {
    let acc = activeMap.get(item.itemKey);
    if (!acc) {
      acc = {
        item,
        affectedHitCount: 0,
        casters: new Set<string>(),
        actions: new Set<string>(),
        targets: new Set<string>(),
        units: new Set<string>(),
      };
      activeMap.set(item.itemKey, acc);
    }
    return acc;
  };

  let affectedHitCount = 0;

  for (const bd of breakdownList) {
    const items = bd.verification?.items ?? [];
    if (items.length > 0) {
      affectedHitCount += 1;
    }
    for (const item of items) {
      const acc = ensureAcc(item);
      acc.affectedHitCount += 1;
      acc.casters.add(bd.casterId);
      acc.actions.add(bd.actionId);
      acc.targets.add(bd.targetEnemyId);
      if (item.sourceType === 'convict') {
        acc.units.add(item.sourceId);
      } else if (item.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY) {
        acc.units.add(bd.casterId);
      }
    }
  }

  // タイムライン上で実際に発火した非ダメージ系イベント（回復・召喚・権能連動刻印エネ回復等）も反映
  if (timeline) {
    const rosterUnitIds = new Set(roster.entries.map((e) => e.convict_id));
    for (const ev of timeline.events) {
      if (ev.kind === 'energy_gain' && ev.crimebrandId) {
        const cb = dataset.crimebrands[ev.crimebrandId];
        if (!cb) continue;
        for (const item of collectCrimebrandPendingVerifications(cb)) {
          if (item.scope?.affects_resource || item.scope?.affects_timing) {
            const acc = ensureAcc(item);
            acc.units.add(ev.sourceUnitId);
          }
        }
      } else if (ev.kind === 'command_input' && ev.actionCategory !== 'move') {
        const actor = ev.command.actor;
        const actId = ev.command.action_id;
        if (actor === 'chief') {
          const pot = dataset.chiefPotestas[actId];
          if (!pot) continue;
          for (const item of collectPotestasPendingVerifications(pot)) {
            if (itemMatchesAction(item, actId)) {
              const acc = ensureAcc(item);
              acc.actions.add(actId);
            }
          }
        } else if (rosterUnitIds.has(actor)) {
          const convict = dataset.convicts[actor];
          if (!convict) continue;
          const action = convict.actions.find((a) => a.id === actId);
          const step = action?.events[0];
          for (const item of collectConvictPendingVerifications(convict)) {
            if (itemMatchesAction(item, actId, undefined, step?.confidence)) {
              const acc = ensureAcc(item);
              acc.actions.add(actId);
              acc.units.add(actor);
            }
          }
        }
      }
    }
  }

  // リソース解析（晴れ空の霧・必殺エネルギー返還の後出しウィンドウ／回能速度推定値）の実発火分を厳密計上
  if (resourceAnalysis) {
    for (const ev of resourceAnalysis.gainEvents) {
      if (ev.kind === 'overlimit_crimebrand' && ev.crimebrandId) {
        const cb = dataset.crimebrands[ev.crimebrandId];
        if (!cb) continue;
        for (const item of collectCrimebrandPendingVerifications(cb)) {
          if (item.scope?.affects_resource || item.scope?.affects_timing) {
            const acc = ensureAcc(item);
            acc.units.add(ev.sourceUnitId);
          }
        }
      } else if (ev.kind === 'ult_energy_refund') {
        const convict = dataset.convicts[ev.sourceUnitId];
        if (!convict) continue;
        const convictItems = collectConvictPendingVerifications(convict);
        const retroId = convict.ult_energy_refund?.retroactive_verification_id;
        const usedBreakdownIds = new Set((ev.bearerBonusBreakdown ?? []).map((b) => b.id));

        for (const item of convictItems) {
          const isRetroMatch =
            ev.isRetroactive === true &&
            (retroId
              ? item.itemKey === `convict:${convict.id}:${retroId}`
              : item.category === 'resource_or_trigger' &&
                item.status === 'assumed' &&
                item.scope?.affects_resource === true);
          const isBreakdownMatch =
            item.category === 'resource_or_trigger' &&
            item.scope?.affects_resource === true &&
            Array.from(usedBreakdownIds).some(
              (bid) =>
                item.itemKey === `convict:${convict.id}:${bid}` || item.fieldPath.includes(bid)
            );

          if (isRetroMatch || isBreakdownMatch) {
            const acc = ensureAcc(item);
            acc.units.add(ev.sourceUnitId);
            if (ev.triggerActorId) {
              acc.units.add(ev.triggerActorId);
            } else if (ev.targetUnitId !== 'chief') {
              acc.units.add(ev.targetUnitId);
            }
            if (ev.activationActionId) {
              acc.actions.add(ev.activationActionId);
            }
            if (ev.triggerActionId) {
              acc.actions.add(ev.triggerActionId);
            }
          }
        }
      }
    }

    // 溢れエネルギー収集・貯蔵プール（例: L.L. 専属『交響曲第14番』）が実働した場合の仮置き紐付け
    for (const [uid, col] of Object.entries(resourceAnalysis.overflowCollectors ?? {})) {
      if (col.disabledBySummonCancel) continue;
      if (col.totalCollectedRaw <= 0 && col.totalReleased <= 0) continue;
      const convict = dataset.convicts[uid];
      if (!convict) continue;
      const convictItems = collectConvictPendingVerifications(convict);
      const vid = col.verificationId ?? convict.overflow_energy_collector?.verification_id;
      for (const item of convictItems) {
        const matches = vid
          ? item.itemKey === `convict:${convict.id}:${vid}`
          : item.category === 'resource_or_trigger' && item.scope?.affects_resource === true;
        if (matches) {
          const acc = ensureAcc(item);
          acc.units.add(uid);
        }
      }
    }

    // 局長権能トリガー型・時限回能速度バフ（例: L.L. P2『再接続』）が実発火した場合の仮置き紐付け
    for (const tr of resourceAnalysis.triggeredTimedRegen ?? []) {
      const convict = dataset.convicts[tr.unitId];
      if (!convict) continue;
      const convictItems = collectConvictPendingVerifications(convict);
      for (const item of convictItems) {
        const matches = tr.verificationId
          ? item.itemKey === `convict:${convict.id}:${tr.verificationId}`
          : item.fieldPath.includes(tr.bonusId);
        if (matches) {
          const acc = ensureAcc(item);
          acc.units.add(tr.unitId);
        }
      }
    }
  }

  const activeItems: ActiveVerificationEntry[] = Array.from(activeMap.values())
    .map((acc) => ({
      item: acc.item,
      affectedHitCount: acc.affectedHitCount,
      affectedCasterIds: Array.from(acc.casters).sort(),
      affectedActionIds: Array.from(acc.actions).sort(),
      affectedTargetIds: Array.from(acc.targets).sort(),
      affectedUnitIds: Array.from(acc.units).sort(),
    }))
    .sort((a, b) => {
      if (b.affectedHitCount !== a.affectedHitCount) {
        return b.affectedHitCount - a.affectedHitCount;
      }
      return compareVerificationItems(a.item, b.item);
    });

  let activeAssumedCount = 0;
  let activeEstimatedCount = 0;
  for (const entry of activeItems) {
    if (entry.item.status === 'assumed') activeAssumedCount += 1;
    else activeEstimatedCount += 1;
  }

  let globalAssumedCount = 0;
  let globalEstimatedCount = 0;
  for (const item of globalItems) {
    if (item.status === 'assumed') globalAssumedCount += 1;
    else globalEstimatedCount += 1;
  }

  return {
    stageId: stage.id,
    rosterId: roster.id,
    chartId: timeline?.chartId ?? '',
    activeItems,
    globalItems,
    activeAssumedCount,
    activeEstimatedCount,
    activeTotalCount: activeItems.length,
    globalAssumedCount,
    globalEstimatedCount,
    globalTotalCount: globalItems.length,
    affectedHitCount,
    totalHitCount: breakdownList.length,
  };
}

/**
 * ユーザーがコピーして GitHub / SNS 等でそのまま報告できる構造化 Markdown 実測報告テンプレートを生成する（日英対応）。
 */
export function formatVerificationReportTemplate(
  item: VerificationItem,
  locale: Locale = DEFAULT_LOCALE
): string {
  const sourceName = resolveLocalizedText(item.sourceLabel, locale, undefined, item.sourceId);
  const summary = resolveLocalizedText(item.summary, locale, undefined, '');
  const howToVerify = resolveLocalizedText(item.howToVerify, locale, undefined, '');
  const resolutionHint = resolveLocalizedText(item.resolutionHint, locale, undefined, '');

  if (locale === 'en') {
    const statusLabel =
      item.status === 'assumed' ? 'Assumed (Seeking Verification)' : 'Estimated (Seeking Cross-Check)';
    return [
      `## Verification Report: ${sourceName} (\`${item.sourceId}\`)`,
      '',
      '### Target Information',
      `- **Item Key**: \`${item.itemKey}\``,
      `- **Source**: ${sourceName} (\`${item.sourceType}\` / \`${item.sourceId}\`)`,
      `- **File Path**: \`${item.filePath}\``,
      `- **Field Path**: \`${item.fieldPath}\``,
      `- **Status / Category**: ${statusLabel} / \`${item.category}\``,
      `- **Current Value**: \`${item.currentValue}\``,
      `- **Summary**: ${summary}`,
      `- **Resolution Condition**: ${resolutionHint}`,
      '',
      '### Measured Result',
      '- **Measured Value**: <!-- Fill in measured frames / stats / damage -->',
      '- **Observed Notes**: <!-- e.g., hit frame delta, tick intervals, or damage numbers -->',
      '',
      '### Verification Environment',
      '- **Server / Region**: <!-- Global / JP / KR / etc. -->',
      '- **Recording Frame Rate**: <!-- e.g., 15fps / 30fps / 60fps -->',
      '- **Team / Build Conditions**: <!-- Level, Shackle, Skill Lv, Crimebrands, Stage -->',
      '- **Evidence (Video / Screenshot)**: <!-- Paste link or attach screenshot/clip -->',
      '',
      '### Verification Hint',
      howToVerify,
    ].join('\n');
  }

  const statusLabelJa =
    item.status === 'assumed' ? '仮置き・未実測（情報募集中）' : '合理的推定（実機再検算募集中）';
  return [
    `## 実測検証レポート：${sourceName}（\`${item.sourceId}\`）`,
    '',
    '### 対象項目',
    `- **項目キー**: \`${item.itemKey}\``,
    `- **対象ID・名称**: ${sourceName}（\`${item.sourceType}\` / \`${item.sourceId}\`）`,
    `- **対象ファイル**: \`${item.filePath}\``,
    `- **対象フィールド (` + '`field_path`' + `)**: \`${item.fieldPath}\``,
    `- **現行ステータス / カテゴリ**: ${statusLabelJa} / \`${item.category}\``,
    `- **現行の仮置き値**: \`${item.currentValue}\``,
    `- **内容**: ${summary}`,
    `- **仮置き解除条件**: ${resolutionHint}`,
    '',
    '### 実測結果',
    '- **実測値**: <!-- 実測フレーム数・ステータス・ダメージ値などを記入 -->',
    '- **補足メモ**: <!-- 発動F→着弾Fの差分、各段間隔、ダメージ実測条件など -->',
    '',
    '### 検証環境',
    '- **サーバー / 版**: <!-- グローバル版 / 日本版 など -->',
    '- **録画フレームレート**: <!-- 例: 15fps / 30fps / 60fps -->',
    '- **編成・育成条件**: <!-- キャラLv / 枷数 / スキルLv / 装着刻印 / 検証ステージ -->',
    '- **根拠（動画・スクショURL等）**: <!-- 動画リンクやスクリーンショットを添付 -->',
    '',
    '### この項目の検証手順ヒント',
    howToVerify,
  ].join('\n');
}
