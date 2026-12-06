// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ActionSpecSchema,
  ListenerSpecSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  PendingVerificationListSchema,
  RaritySchema,
  RequiresSchema,
} from './common.ts';
import { ReforgeExAnchorSpecSchema } from './convict.ts';

// 汎用刻印マスタ（data/master/crimebrands.yaml）
export const CrimebrandScopeSchema = z.enum(['self', 'team', 'other_allies']);

export const CrimebrandTriggerSchema = z.enum([
  'always',
  'battle_init',
  'on_enter',
  'on_cast',
  'on_potestas',
  'on_ult',
  'on_core_break',
  'on_move',
  'on_enemy_defeat',
  'on_damage_dealt',
  'on_normal_attack',
  'periodic',
]);

// イベント起動型刻印トリガー定義（遅延発火・CT・持続F・スタック上限・対象範囲を宣言的に記述）
export const CrimebrandTriggerEventSchema = z.enum([
  'on_potestas',
  'on_ult',
  'on_core_break',
  'on_move',
  'on_enemy_defeat',
  'on_damage_dealt',
  'on_normal_attack',
]);

export const CrimebrandTriggerActorFilterSchema = z.enum([
  'bearer',
  'any_ally',
  'chief',
  'any',
]);

export const CrimebrandTriggerTargetScopeSchema = z.enum([
  'self',
  'team',
  'other_allies',
  'other_allies_3x3',
  'enemies_all',
  'trigger_target',
]);

export const CrimebrandTriggerSpecSchema = z.object({
  id: z.string().min(1).optional(),
  event: CrimebrandTriggerEventSchema,
  actor_filter: CrimebrandTriggerActorFilterSchema.optional(),
  delay_f: z.number().int().min(0).default(0),
  cooldown_f: z.number().int().min(0).default(0),
  duration_f: z.number().int().min(1).nullable().optional(),
  max_stacks: z.number().int().min(1).default(1),
  refresh_on_add: z.boolean().default(true),
  target_scope: CrimebrandTriggerTargetScopeSchema.default('self'),
  modifiers: z.array(ModifierSpecSchema).default([]),
  energy_gain: z.number().optional(),
  move_count_gain: z.number().int().min(1).optional(),
  allow_move_overflow: z.boolean().optional(),
  condition: z.string().optional(),
  requires: RequiresSchema,
});

export const CrimebrandTriggerEntrySchema = z.union([
  CrimebrandTriggerSchema,
  CrimebrandTriggerSpecSchema,
]);

// 部位（I / II / III）ごとの最大強化基礎ステータス受け皿
export const CrimebrandSlotStatSchema = z.object({
  stat: z.string().min(1),
  value: z.number(),
  unit: z.enum(['pct', 'flat']).default('pct'),
});

export const CrimebrandSlotStatsSchema = z.object({
  '1': CrimebrandSlotStatSchema.optional(),
  '2': CrimebrandSlotStatSchema.optional(),
  '3': CrimebrandSlotStatSchema.optional(),
});

// 獲得限界突破値の累計閾値到達で装備者のエネルギーを回復する汎用トリガー定義（例: 『晴れ空の霧』チーム累計200点毎 +4・CT 75F）
export const CrimebrandOverlimitEnergyTriggerScopeSchema = z.enum(['team', 'self']);
export type CrimebrandOverlimitEnergyTriggerScope = z.infer<
  typeof CrimebrandOverlimitEnergyTriggerScopeSchema
>;

export const CrimebrandOverlimitEnergyTriggerSchema = z.object({
  // カウント対象（既定 'team': チーム全体共有プールの累計獲得分、'self': 装備者個人の獲得分のみ）
  scope: CrimebrandOverlimitEnergyTriggerScopeSchema.default('team'),
  threshold: z.number().positive(),
  energy_gain: z.number().positive(),
  cooldown_f: z.number().int().min(0).default(0),
});

export const CrimebrandSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  rarity: RaritySchema.default('S'),
  set_size: z.number().int().min(1).max(3).default(3),
  slots: z.array(z.number().int().min(1).max(3)).default([1, 2, 3]),
  // 部位 I / II / III の最大強化ステータス（ツールチップ表示・ステ合算・回能速度合算用）
  slot_stats: CrimebrandSlotStatsSchema.optional(),
  // 戦闘開始時の開幕エネルギー加算値（通常 EG 消費キャラ usesStandardEnergy のみ適用）
  opening_energy_gain: z.number().min(0).optional(),
  // 戦闘開始時の開幕移動回数回復加算値（move_limit 設定ステージで適用）
  opening_move_count_gain: z.number().int().min(1).optional(),
  // 開幕移動回数回復で move_limit 上限超過を許容するか（既定 false）
  allow_move_overflow: z.boolean().optional(),
  // セット成立時の常時エネルギー回復速度アップ加算値（部位 slot_stats の energy_regen とは独立に合算）
  energy_recovery_rate_bonus: z.number().optional(),
  // 限界突破値累計トリガーによるエネルギー回復（権能『限界突破』選択時・通常 EG 消費キャラのみ適用）
  overlimit_energy_trigger: CrimebrandOverlimitEnergyTriggerSchema.optional(),
  triggers: z.array(CrimebrandTriggerEntrySchema).default(['always']),
  // サポーター／デバッファー向け刻印の既定適用範囲（未指定時は 'self' 扱い）
  scope: CrimebrandScopeSchema.optional(),
  // 編成内唯一効果フラグ（複数味方が同時装着しても二重加算しない、未指定時は false）
  unique_in_team: z.boolean().optional(),
  // 編成全体で同時装着できる最大セット数（1セット限定刻印は 1、未指定時は複数セット所持可＝制限なし）
  max_copies: z.number().int().positive().optional(),
  // 任意ロールタグ（energy / damage / debuff / support / core_break / summon / crit 等）
  role_tags: z.array(z.string().min(1)).optional(),
  modifiers: z.array(ModifierSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  pending_verifications: PendingVerificationListSchema.optional(),
  notes: LocalizedTextSchema.optional(),
});

export const CrimebrandsFileSchema = z.object({
  crimebrands: z.array(CrimebrandSchema).default([]),
});

// 局長権能マスタ（data/master/chief_potestas.yaml）
export const ChiefPotestasSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  max_charges: z.number().int().min(1).default(3),
  cooldown_f: z.number().int().min(0).default(0),
  energy_cost: z.number().min(0).default(1),
  // 権能発動から着弾までの遅延フレーム（例: 能力付与 = 3F）。ステップ側 timing.offset_f が 0 の場合の汎用受け皿としても利用
  delay_f: z.number().int().min(0).optional(),
  action: ActionSpecSchema,
  pending_verifications: PendingVerificationListSchema.optional(),
  notes: LocalizedTextSchema.optional(),
});

export const ChiefPotestasFileSchema = z.object({
  potestas: z.array(ChiefPotestasSchema).default([]),
});

// モジュールマスタ（data/master/modules.yaml）
export const ModuleSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  category: z.string().default('stage_buff'),
  modifiers: z.array(ModifierSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  pending_verifications: PendingVerificationListSchema.optional(),
  notes: LocalizedTextSchema.optional(),
});

export const ModulesFileSchema = z.object({
  modules: z.array(ModuleSpecSchema).default([]),
});

// 汎用 EX（限突鋲地点）カタログマスタ（data/master/reforge_ex.yaml）
export const ReforgeExAnchorsFileSchema = z.object({
  ex_anchors: z.array(ReforgeExAnchorSpecSchema).default([]),
});

export type CrimebrandScope = z.infer<typeof CrimebrandScopeSchema>;
export type CrimebrandTrigger = z.infer<typeof CrimebrandTriggerSchema>;
export type CrimebrandTriggerEvent = z.infer<typeof CrimebrandTriggerEventSchema>;
export type CrimebrandTriggerActorFilter = z.infer<typeof CrimebrandTriggerActorFilterSchema>;
export type CrimebrandTriggerTargetScope = z.infer<typeof CrimebrandTriggerTargetScopeSchema>;
export type CrimebrandTriggerSpec = z.infer<typeof CrimebrandTriggerSpecSchema>;
export type CrimebrandTriggerEntry = z.infer<typeof CrimebrandTriggerEntrySchema>;
export type CrimebrandSlotStat = z.infer<typeof CrimebrandSlotStatSchema>;
export type CrimebrandSlotStats = z.infer<typeof CrimebrandSlotStatsSchema>;
export type CrimebrandOverlimitEnergyTrigger = z.infer<
  typeof CrimebrandOverlimitEnergyTriggerSchema
>;
export type Crimebrand = z.infer<typeof CrimebrandSchema>;
export type CrimebrandsFile = z.infer<typeof CrimebrandsFileSchema>;
export type ChiefPotestas = z.infer<typeof ChiefPotestasSchema>;
export type ChiefPotestasFile = z.infer<typeof ChiefPotestasFileSchema>;
export type ModuleSpec = z.infer<typeof ModuleSpecSchema>;
export type ModulesFile = z.infer<typeof ModulesFileSchema>;
export type ReforgeExAnchorsFile = z.infer<typeof ReforgeExAnchorsFileSchema>;

export function isStructuredCrimebrandTrigger(
  entry: CrimebrandTriggerEntry
): entry is CrimebrandTriggerSpec {
  return typeof entry === 'object' && entry !== null;
}

export function getStructuredCrimebrandTriggers(cb: Crimebrand): CrimebrandTriggerSpec[] {
  return cb.triggers.filter(isStructuredCrimebrandTrigger);
}
