// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ActionSpecSchema,
  CostResourceSchema,
  ListenerSpecSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  PendingVerificationListSchema,
  PeriodicDotSpecSchema,
  RaritySchema,
  ReconstructionPatchSchema,
  RequiresSchema,
  SkillSlotSchema,
  TendencySchema,
  type ActionSpec,
  type CostResource,
} from './common.ts';

// 図鑑プロフィール（すべて任意・未解析や不明値は null を正常値として許容）
export const ConvictProfileSchema = z
  .object({
    height_cm: z.number().nullable().optional(),
    gender: z.enum(['female', 'male', 'unknown', 'other']).nullable().optional(),
    birthplace: z.string().nullable().optional(),
    trait: z.string().nullable().optional(),
    faction: z.string().nullable().optional(),
    birthday: z.string().nullable().optional(),
  })
  .optional();

export const ConvictBaseStatsSchema = z
  .object({
    hp: z.number().optional(),
    atk: z.number().optional(),
    def: z.number().optional(),
    mdf: z.number().optional(),
    block: z.number().int().min(0).default(1),
    max_energy: z.number().min(0).default(30),
  })
  .optional();

// Lv1〜90 基礎ステータス補間・防御減算計算フェーズ向けの正規基礎ステータス器
export const ConvictStatPointSchema = z.object({
  hp: z.number().min(0),
  atk: z.number().min(0),
  def: z.number().min(0),
  mdf: z.number().min(0),
});

export const ConvictBaseStatsRangeSchema = z
  .object({
    lv1: ConvictStatPointSchema,
    lv90: ConvictStatPointSchema,
    attack_speed: z.number().positive(),
    block: z.number().int().min(0),
  })
  .optional();

// フレーム精度区分（グローバル実機 15fps 計測済み / 大陸検証ベース / 暫定フレーム値）
export const FrameAccuracySchema = z.enum(['measured_gl', 'measured_cn', 'provisional']);

// 2 軸リソース定義（主消費リソース ＋ 併用サブリソース：不朽 M 値・限界突破値・霊感値・マーク等）
export const UltResourceSchema = CostResourceSchema;

export const SecondaryResourceSchema = z.enum([
  'm_value',
  'overlimit',
  'inspiration',
  'mark',
]);

export const ConvictCodeObjectSchema = z.object({
  raw: z.string().min(1),
  prefix: z.string().min(1), // MBCC / DIM / コラボ番号体系など
  number: z.string().min(1),
});

// 従来の構造化オブジェクト形式と短縮文字列形式（例: "MBCC-S-124"）の双方を許容
export const ConvictCodeSchema = z.union([z.string().min(1), ConvictCodeObjectSchema]);

export const DEFAULT_COMPLIANCE_MAX_PCT = 100;

// コンビクト固有の服従度ステータス報酬（増分形式：各段階到達時に白値へ加算される増分）
export const ConvictComplianceBonusStepSchema = z.object({
  pct: z.number().int().positive(),
  hp: z.number().min(0).optional(),
  atk: z.number().min(0).optional(),
  def: z.number().min(0).optional(),
  mdf: z.number().min(0).optional(),
});

export const ConvictComplianceBonusesSchema = z
  .array(ConvictComplianceBonusStepSchema)
  .superRefine((steps, ctx) => {
    let prevPct = 0;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!;
      if (step.pct <= prevPct) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'pct'],
          message: `compliance_bonuses[${i}].pct (${step.pct}) must be strictly ascending without duplicates (previous: ${prevPct})`,
        });
      }
      prevPct = step.pct;
    }
  });

export const ConvictEcbSchema = z
  .object({
    name: LocalizedTextSchema,
    uses_per_battle: z.number().int().min(0).default(1),
    action_id: z.string().min(1).optional(),
    effects_by_level: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  })
  .optional();

// コンビクト固有のエネルギー回復速度アップ定義（狂瞳深化・枷・パッシブ・法陣切替等でデータ駆動合算）
export const EnergyRecoveryBonusSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  scope: z.enum(['self', 'team', 'other_allies']).default('self'),
  value: z.number(),
  skill_slot: SkillSlotSchema.optional(),
  values_by_level: z.array(z.number()).min(1).max(10).optional(),
  // 開幕展開し、他陣へ切替すると解除される法陣系バフ用の制御フィールド
  deactivated_by_actions: z.array(z.string().min(1)).optional(),
  reactivated_by_actions: z.array(z.string().min(1)).optional(),
  permanent_min_shackle: z.number().int().min(0).max(5).optional(),
  requires: RequiresSchema,
});

// 必殺エネルギー返還ギミックの活性化アクション定義
export const UltEnergyRefundTriggerActionSchema = z.object({
  action_id: z.string().min(1),
  offset_f: z.number().int().min(0).default(0),
  duration_f: z.number().int().min(1).default(150),
  requires: RequiresSchema,
});

// 活性化中の時限エネルギー回復速度アップボーナス定義
export const UltEnergyRefundActivationRegenSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  scope: z.enum(['self', 'team', 'other_allies']).default('team'),
  value: z.number(),
  skill_slot: SkillSlotSchema.optional(),
  values_by_level: z.array(z.number()).min(1).max(10).optional(),
});

// 必殺エネルギー返還ギミック定義（例: 霽川 専属【活性化-人印】の回能速度連動返還＆後出し猶予ウィンドウ）
export const UltEnergyRefundSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  requires: RequiresSchema,
  activation_actions: z.array(UltEnergyRefundTriggerActionSchema).min(1),
  activation_regen_bonus: UltEnergyRefundActivationRegenSchema.optional(),
  max_refunds_per_activation: z.number().int().min(1).default(1),
  scale_by_ecb_level: z.array(z.number().min(0)).min(1).max(3).optional(),
  target_selector: z.enum(['rear_highest_atk', 'other_allies', 'team']).default('rear_highest_atk'),
  base_target_count: z.number().int().min(1).default(1),
  bonus_target_count: z
    .object({
      min_shackle: z.number().int().min(1).max(5),
      count: z.number().int().min(1),
    })
    .optional(),
  eligible_resources: z.array(CostResourceSchema).default(['energy', 'chief_energy']),
  // 先行発動された必殺を直後の活性化で遡及返還する許容ウィンドウ（既定 6F = 0.40s、未実測仮置き）
  retroactive_window_f: z.number().int().min(0).default(6),
  // pending_verifications エントリ ID との紐付け（analyzeChartVerifications 連動用）
  retroactive_verification_id: z.string().min(1).optional(),
});

export const ConvictSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  code: ConvictCodeSchema.optional(),
  rarity: RaritySchema.default('S'),
  tendency: TendencySchema,
  combat_tags: z.array(z.string().min(1)).default([]),
  ult_resource: UltResourceSchema.optional(),
  secondary_resources: z.array(SecondaryResourceSchema).optional(),
  max_energy: z.number().min(0).optional(),
  initial_energy: z.number().min(0).optional(),
  overlimit_gain_per_sec: z.number().min(0).optional(),
  ignores_attack_speed: z.boolean().optional(),
  no_normal_attack: z.boolean().optional(),
  profile: ConvictProfileSchema,
  base_stats: ConvictBaseStatsRangeSchema,
  base_stats_lv90: ConvictBaseStatsSchema,
  compliance_max_pct: z.number().int().min(0).max(200).optional(),
  compliance_bonuses: ConvictComplianceBonusesSchema.optional(),
  frame_accuracy: FrameAccuracySchema.optional(),
  frame_notes: LocalizedTextSchema.optional(),
  description: LocalizedTextSchema.optional(),
  notes: LocalizedTextSchema.optional(),
  ecb: ConvictEcbSchema,
  energy_recovery_bonuses: z.array(EnergyRecoveryBonusSpecSchema).optional(),
  ult_energy_refund: UltEnergyRefundSpecSchema.optional(),
  passives: z.array(ModifierSpecSchema).default([]),
  actions: z.array(ActionSpecSchema).default([]),
  periodic_dots: z.array(PeriodicDotSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  reconstructions: z.array(ReconstructionPatchSchema).default([]),
  pending_verifications: PendingVerificationListSchema.optional(),
}).superRefine((convict, ctx) => {
  const seenDotIds = new Set<string>();
  convict.periodic_dots.forEach((dot, idx) => {
    if (seenDotIds.has(dot.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['periodic_dots', idx, 'id'],
        message: `Duplicate periodic_dots id '${dot.id}'`,
      });
    }
    seenDotIds.add(dot.id);
  });
  if (!convict.compliance_bonuses) return;
  const maxPct = convict.compliance_max_pct ?? DEFAULT_COMPLIANCE_MAX_PCT;
  convict.compliance_bonuses.forEach((step, idx) => {
    if (step.pct > maxPct) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['compliance_bonuses', idx, 'pct'],
        message: `compliance_bonuses[${idx}].pct (${step.pct}) exceeds compliance_max_pct (${maxPct})`,
      });
    }
  });
});

export type ConvictProfile = z.infer<typeof ConvictProfileSchema>;
export type ConvictBaseStats = z.infer<typeof ConvictBaseStatsSchema>;
export type ConvictStatPoint = z.infer<typeof ConvictStatPointSchema>;
export type ConvictBaseStatsRange = z.infer<typeof ConvictBaseStatsRangeSchema>;
export type ConvictComplianceBonusStep = z.infer<typeof ConvictComplianceBonusStepSchema>;
export type FrameAccuracy = z.infer<typeof FrameAccuracySchema>;
export type UltResource = z.infer<typeof UltResourceSchema>;
export type SecondaryResource = z.infer<typeof SecondaryResourceSchema>;
export type ConvictResource = UltResource | SecondaryResource;
export type ConvictCode = z.infer<typeof ConvictCodeSchema>;
export type ConvictEcb = z.infer<typeof ConvictEcbSchema>;
export type EnergyRecoveryBonusSpec = z.infer<typeof EnergyRecoveryBonusSpecSchema>;
export type UltEnergyRefundTriggerAction = z.infer<typeof UltEnergyRefundTriggerActionSchema>;
export type UltEnergyRefundActivationRegen = z.infer<typeof UltEnergyRefundActivationRegenSchema>;
export type UltEnergyRefundSpec = z.infer<typeof UltEnergyRefundSpecSchema>;
export type Convict = z.infer<typeof ConvictSchema>;

// 通常エネルギー回復・初期エネルギー系刻印が有効か（主消費リソースが 'energy' のみ有効）
export function usesStandardEnergy(convict: Pick<Convict, 'ult_resource'> | undefined): boolean {
  return (convict?.ult_resource ?? 'energy') === 'energy';
}

// 主消費リソースまたは併用サブリソースに指定リソースを含むかを判定する純粋ヘルパ
export function usesResource(
  convict: Pick<Convict, 'ult_resource' | 'secondary_resources'> | undefined,
  resource: ConvictResource
): boolean {
  if (!convict) return false;
  const primary: UltResource = convict.ult_resource ?? 'energy';
  if (primary === resource) return true;
  return (convict.secondary_resources ?? []).includes(resource as SecondaryResource);
}

// アクションの実効消費リソース種別を解決する純粋ヘルパ
// 未指定時は ecb なら 'none'、それ以外は convict.ult_resource ?? 'energy'
export function resolveActionCostResource(
  action: Pick<ActionSpec, 'category' | 'cost_resource'> | undefined,
  convict: Pick<Convict, 'ult_resource'> | undefined
): CostResource {
  if (!action) return 'none';
  if (action.cost_resource !== undefined) {
    return action.cost_resource;
  }
  if (action.category === 'ecb') {
    return 'none';
  }
  return convict?.ult_resource ?? 'energy';
}

// コンビクト識別コード（文字列・オブジェクト両対応）を表示用文字列へ正規化する純粋ヘルパ
export function formatConvictCode(code: ConvictCode | undefined): string {
  if (!code) return '';
  return typeof code === 'string' ? code : code.raw;
}

// コンビクトの服従度上限（%）を解決する純粋ヘルパ（既定 100、200% 対応キャラは 200）
export function getConvictComplianceMaxPct(
  convict: Pick<Convict, 'compliance_max_pct'> | undefined
): number {
  const maxPct = convict?.compliance_max_pct;
  if (typeof maxPct === 'number' && Number.isFinite(maxPct) && maxPct >= 0) {
    return Math.round(maxPct);
  }
  return DEFAULT_COMPLIANCE_MAX_PCT;
}
