// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ActionCategorySchema,
  ActionEventStepSchema,
  ActionSpecSchema,
  AreaShackleOverrideSchema,
  AreaSpecSchema,
  AttackRangePatchSchema,
  ConcreteAreaSpecSchema,
  CostResourceSchema,
  DefenseKindSchema,
  EffectAreaSchema,
  ListenerSpecSchema,
  LocalizedTextSchema,
  ModifierSourceTypeSchema,
  ModifierSpecSchema,
  PendingVerificationListSchema,
  PeriodicDotSpecSchema,
  RaritySchema,
  ReconstructionPatchSchema,
  RequiresSchema,
  ShackleDeltaModifierSchema,
  SkillSlotSchema,
  TendencySchema,
  type ActionSpec,
  type CostResource,
  type LocalizedText,
  type SkillSlot,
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

// コンビクト固有のエネルギー回復速度アップ定義（狂瞳深化・枷・パッシブ・法陣切替・局長権能トリガー等でデータ駆動合算）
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
  // 常時型 ('always') または局長権能発動トリガー型 ('on_potestas') の時限回能速度バフ
  trigger_on: z.enum(['always', 'on_potestas']).default('always'),
  duration_f: z.number().int().min(1).optional(),
  max_stacks: z.number().int().min(1).optional(),
  refresh_on_add: z.boolean().default(true),
  // 指定 summon_id の召喚物が戦場に存在する間のみ有効となる条件（例: ガオ『獅魂の加護』）
  require_active_summon_id: z.string().min(1).optional(),
  verification_id: z.string().min(1).optional(),
  requires: RequiresSchema,
});

// 有効な移動コマンド（不可分 2 人スワップ含む・不発移動は除外）を契機に指定マスへ召喚物を自動配置する汎用定義
export const MoveTriggeredSummonSpecSchema = z.object({
  id: z.string().min(1),
  summon_id: z.string().min(1),
  label: LocalizedTextSchema,
  faction: z.enum(['ally', 'enemy_targetable']).default('ally'),
  mover_scope: z.enum(['self', 'any_ally']).default('self'),
  place_at: z.enum(['from_pos', 'to_pos']).default('from_pos'),
  cooldown_frames: z.number().int().min(0).default(0),
  delay_frames: z.number().int().min(0).default(0),
  duration_frames: z.number().int().min(1).optional(),
  max_active: z.number().int().min(1).default(1),
  trigger_on_skill_move: z.boolean().default(false),
  /** 盤面上でプレイヤーによる移動操作が可能な味方召喚物か（既定 false・移動回数 1 消費＆移動範囲制限連動） */
  movable: z.boolean().optional(),
  block: z.number().int().min(0).optional(),
  hit_shield_count: z.number().int().min(1).optional(),
  control_immune: z.boolean().optional(),
  cannot_normal_attack: z.boolean().optional(),
  requires: RequiresSchema,
});

// コンビクト自身の枷／特性による開幕リソース獲得（自身通常 EG または局長 EG）
export const OpeningResourceBonusSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema.optional(),
  resource: z.enum(['energy', 'chief_energy']).default('energy'),
  amount: z.number(),
  requires: RequiresSchema,
});

// 溢れエネルギー収集・貯蔵プール仕様（例: L.L. 専属『交響曲第14番』）
export const OverflowEnergyCollectorSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  requires: RequiresSchema,
  source_scope: z.enum(['team', 'other_allies', 'self']).default('team'),
  max_collect_per_sec: z.number().positive(),
  convert_ratio_by_ecb_level: z.array(z.number().min(0)).min(1).max(3),
  max_storage_by_ecb_level: z.array(z.number().min(0)).min(1).max(3),
  verification_id: z.string().min(1).optional(),
});

// 単一移動トークン型バフの各モディファイア定義（離脱後残余持続 linger_on_leave_f を個別制御可能）
export const MobileTokenModifierEntrySchema = z.object({
  modifier: ModifierSpecSchema,
  // 移動元からトークンが離脱した際の残余持続フレーム（0 = 離脱と同時に即終了）
  linger_on_leave_f: z.number().int().min(0).default(0),
});

export const MobileTokenTransferActionSchema = z.object({
  action_id: z.string().min(1),
  offset_f: z.number().int().min(0).default(0),
  exclude_self: z.boolean().default(true),
  requires: RequiresSchema,
});

export const MobileTokenSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  // 開幕召喚キャンセル連動用の召喚 ID
  opening_summon_id: z.string().min(1).optional(),
  initial_bearer: z.enum(['self', 'none']).default('self'),
  transfer_actions: z.array(MobileTokenTransferActionSchema).default([]),
  modifiers: z.array(MobileTokenModifierEntrySchema).min(1),
  requires: RequiresSchema,
});

// 複数所持上限付き永続状態マーカー仕様（最古置換／後方移動消去／再付与昇格／開幕隣接自動付与／専属一括昇格＆終了時一括消去／自傷HP閾値トリガー）
export const StateMarkerOffsetSchema = z.object({
  dx: z.number().int(),
  dy: z.number().int(),
});

export const StateMarkerOpeningAutoGrantSchema = z.object({
  requires: RequiresSchema,
  relative_offsets: z.array(StateMarkerOffsetSchema).min(1),
  selector: z.enum(['highest_atk']).default('highest_atk'),
  exclude_self: z.boolean().default(true),
  // 対象相対マスに味方が不在のとき術者自身へ付与するフォールバック（例: マルガリータ特性【護衛者】）
  fallback_to_self: z.boolean().default(false),
});

export const StateMarkerGrantActionSchema = z.object({
  action_id: z.string().min(1),
  offset_f: z.number().int().min(0).default(0),
  exclude_self: z.boolean().default(false),
  requires: RequiresSchema,
});

export const StateMarkerPromoteSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  duration_f: z.number().int().min(1),
  refresh_on_reapply: z.boolean().default(true),
  modifiers: z.array(ModifierSpecSchema).min(1),
});

export const StateMarkerMoveRemovalSchema = z.object({
  condition: z.enum(['behind_caster']),
});

export const StateMarkerMassPromoteActionSchema = z.object({
  action_id: z.string().min(1),
  offset_f: z.number().int().min(0).default(0),
  duration_f: z.number().int().min(1),
  duration_by_ecb_level: z.array(z.number().int().min(1)).min(1).max(3).optional(),
  state_buff: ModifierSpecSchema.optional(),
  auto_promote_new_grants: z.boolean().default(true),
  clear_all_bearers_on_end: z.boolean().default(true),
  requires: RequiresSchema,
});

export const StateMarkerHpDrainTriggerSchema = z.object({
  threshold_hp: z.number().positive(),
  caster_energy_gain: z.number().min(0).default(0),
  bearer_stack_modifier: ModifierSpecSchema.optional(),
  requires: RequiresSchema,
});

export const StateMarkerSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  max_bearers: z.number().int().min(1).default(1),
  max_bearers_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  overflow: z.enum(['replace_oldest', 'reject']).default('replace_oldest'),
  opening_auto_grant: StateMarkerOpeningAutoGrantSchema.optional(),
  grant_actions: z.array(StateMarkerGrantActionSchema).default([]),
  modifiers: z.array(ModifierSpecSchema).min(1),
  promote: StateMarkerPromoteSpecSchema.optional(),
  remove_on_bearer_move: StateMarkerMoveRemovalSchema.optional(),
  mass_promote_actions: z.array(StateMarkerMassPromoteActionSchema).default([]),
  hp_drain_trigger: StateMarkerHpDrainTriggerSchema.optional(),
  requires: RequiresSchema,
});

// マーク消去／付与リアクション時の追撃攻撃・マーク再付与・一時デバフ定義（例: 【護衛行動】、ビアンカ専属『裁決の眼』特殊【フォーカス】）
export const MarkConsumeFollowUpAttackSpecSchema = z.object({
  action_id: z.string().min(1),
  origin: z.enum(['summon', 'consumed_enemy', 'caster']).default('summon'),
  origin_summon_id: z.string().min(1).optional(),
  area: EffectAreaSchema.default('grid_3x3'),
  area_shackle_overrides: z.array(AreaShackleOverrideSchema).optional(),
  // 元アクションのダメージ倍率をスキル Lv 連動で継承し、専属 Lv 等で係数掛けする汎用指定
  scale_of_action_id: z.string().min(1).optional(),
  scale_ratio: z.number().min(0).optional(),
  scale_ratio_by_ecb_level: z.array(z.number().min(0)).min(1).max(3).optional(),
  damage: z.object({
    mult: z.number().default(0),
    skill_slot: SkillSlotSchema.optional(),
    level_multipliers: z.array(z.number()).min(1).max(10).optional(),
    defense_kind: DefenseKindSchema.default('physical'),
    damage_tags: z.array(z.string()).default(['normal', 'physical']),
    action_category: ActionCategorySchema.default('normal'),
    can_crit: z.boolean().default(true),
    guaranteed_crit: z.boolean().optional(),
  }),
  reapply_mark: z
    .object({
      tag: z.string().min(1),
      duration_f: z.number().int().default(9999),
      max_stacks: z.number().int().min(1).default(1),
    })
    .optional(),
  post_debuffs: z
    .array(
      z.object({
        modifier: ModifierSpecSchema,
        value_shackle_multipliers: z
          .array(
            z.object({
              min_shackle: z.number().int().min(1).max(5),
              multiplier: z.number().positive(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});

// 周期的マーク自動消去定義（例: 【護衛】保持中 2.5秒=38F 整数固定周期、または必殺継続中 初回+1F・以後1.5秒=23F 整数固定周期の自動消去）
export const PeriodicMarkConsumerSpecSchema = z.object({
  id: z.string().min(1),
  // 任意：由来パッシブ／バフの多言語表示名（未指定時は関連バフ・状態マーカー・起動アクション名へ自動フォールバック）
  label: LocalizedTextSchema.optional(),
  mark_tag: z.string().min(1),
  interval_frames: z.number().positive(),
  // 任意：開始基準フレーム（originF）から初回発火までの遅延フレーム（>= 0 の整数。省略時は 1 周期後 = Math.max(1, Math.ceil(interval_frames))）
  initial_delay_f: z.number().int().min(0).optional(),
  consumer_state_marker_id: z.string().min(1).optional(),
  required_stack_buff_id: z.string().min(1).optional(),
  // 術者自身の特定バフ継続中のみ稼働させる条件（例: 必殺継続中の自動消去）
  required_self_buff_id: z.string().min(1).optional(),
  // 召喚ではなく特定アクション発動時にタイマーを起動する指定
  trigger_action_ids: z.array(z.string().min(1)).optional(),
  // 消去対象の探索範囲（指定時は術者座標基準のこの範囲内のマーク敵のみ対象）
  area: EffectAreaSchema.optional(),
  // 再構築 action_patches.area_override を参照するアクション ID（例: 世論の場・選択で global 化）
  area_patch_action_id: z.string().min(1).optional(),
  target_summon_id: z.string().min(1).optional(),
  fallback_any_marked_enemy: z.boolean().default(false),
  // 消去成功時に直接発火する追撃攻撃（例: ビアンカ P1 追加【フォーカス】）
  on_consume_follow_up: MarkConsumeFollowUpAttackSpecSchema.optional(),
  requires: RequiresSchema,
});

// 任意のマーク消去／付与イベントに連動して発火する汎用リアクション定義
export const MarkConsumeReactionSpecSchema = z.object({
  id: z.string().min(1),
  mark_tag: z.string().min(1),
  // 発火契機（既定 'consume' = 消去時のみ、'apply' = 付与時のみ、'apply_or_consume' = 付与・消去双方）
  trigger_on: z.enum(['consume', 'apply', 'apply_or_consume']).default('consume'),
  consumer_filter: z.enum(['any', 'caster', 'state_marker_bearer']).default('any'),
  consumer_state_marker_id: z.string().min(1).optional(),
  // 任意：特定の起動元アクション／周期コンシューマ ID からのみ発火するフィルタ
  trigger_action_ids: z.array(z.string().min(1)).optional(),
  consume_stack_buff_id: z.string().min(1).optional(),
  consume_stack_amount: z.number().int().min(1).default(1),
  despawn_summon_id_on_zero: z.string().min(1).optional(),
  require_active_summon_id: z.string().min(1).optional(),
  on_consume_buffs: z
    .array(
      z.object({
        target: z.enum(['caster', 'state_marker_bearer', 'team']).default('state_marker_bearer'),
        target_state_marker_id: z.string().min(1).optional(),
        modifier: ModifierSpecSchema,
      })
    )
    .optional(),
  every_n_consumes_energy: z
    .array(
      z.object({
        every_n: z.number().int().min(1),
        amount: z.number().positive(),
        targets: z.array(z.enum(['caster', 'state_marker_bearer'])).min(1),
        target_state_marker_id: z.string().min(1).optional(),
        label: LocalizedTextSchema.optional(),
        requires: RequiresSchema,
      })
    )
    .optional(),
  follow_up: MarkConsumeFollowUpAttackSpecSchema.optional(),
  initial_trigger_action_ids: z.array(z.string().min(1)).optional(),
  initial_trigger_consumes_stack: z.boolean().default(false),
  max_triggers_per_frame: z.number().int().min(1).default(12),
  // 1 秒（15F）あたりの最大発火回数制限（決定論的スライディング窓：直近 15F 未満の発火回数 < 上限）
  max_triggers_per_sec: z.number().int().min(1).optional(),
  requires: RequiresSchema,
});

// 汎用再構築（Reforge）マスタ定義スキーマ（段階 Ⅰ〜Ⅳ・コスト上限・白値加算・排他アンカー・宣言的アクションパッチ・EX 限突鋲地点）
export const ReforgeStageNumberSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

// 実機標準の深化 1〜4 解放条件（到達段階＋累計鋲地点解放数）
export const DEFAULT_REFORGE_STAT_REQUIRED_NODES: Readonly<
  Record<1 | 2 | 3 | 4, number>
> = {
  1: 4,
  2: 6,
  3: 10,
  4: 14,
};

// 実機標準のジャンプ 1〜2 解放条件（到達段階＋累計鋲地点解放数）
export const DEFAULT_REFORGE_JUMP_REQUIRED_NODES: Readonly<
  Partial<Record<1 | 2 | 3 | 4, number>>
> = {
  3: 8,
  4: 12,
};

export function getDefaultReforgeStatNodeId(stage: 1 | 2 | 3 | 4): string {
  return `stage_${stage}_stat`;
}

export const ReforgeStatBonusesSchema = z.object({
  hp: z.number().min(0).optional(),
  atk: z.number().min(0).optional(),
  def: z.number().min(0).optional(),
  mdf: z.number().min(0).optional(),
});

export const ReforgeStatNodeSpecSchema = z.object({
  id: z.string().min(1),
  stage: ReforgeStageNumberSchema,
  stat_bonuses: ReforgeStatBonusesSchema,
  required_unlocked_nodes: z.number().int().min(0).optional(),
});

export const ReforgeJumpNodeSpecSchema = z.object({
  stage: ReforgeStageNumberSchema,
  cost_bonus: z.number().int().min(1),
  required_unlocked_nodes: z.number().int().min(0).optional(),
});

export const ReforgeStageSpecSchema = z.object({
  stage: ReforgeStageNumberSchema,
  base_cost_cap: z.number().int().min(0),
  jump_cost_bonus: z.number().int().min(0).optional(),
  jump_required_unlocked_nodes: z.number().int().min(0).optional(),
  stat_node_id: z.string().min(1).optional(),
  stat_required_unlocked_nodes: z.number().int().min(0).optional(),
  stat_bonuses: ReforgeStatBonusesSchema.default({}),
  stat_node: ReforgeStatNodeSpecSchema.optional(),
  jump_node: ReforgeJumpNodeSpecSchema.optional(),
});

export const ReforgeActionPatchSchema = z.object({
  target_action_id: z.string().min(1),
  area_override: EffectAreaSchema.optional(),
  allow_passive_energy_regen_during_buff: z.boolean().optional(),
  dmg_bonus: z.number().optional(),
  enable_target_mark_filter: z.string().min(1).optional(),
  // 対象アクションが生成するバフ（任意で target_modifier_ids 限定）の持続時間増減フレーム
  buff_duration_delta_f: z.number().int().optional(),
  target_modifier_ids: z.array(z.string().min(1)).optional(),
});

// 再構築によるパッシブ／常駐オーラ書き換えパッチ（無効化・範囲拡大・重複スタック上限変更・対象フィルタ変更）
export const ReforgePassivePatchSchema = z.object({
  target_modifier_id: z.string().min(1),
  aura_area_override: AreaSpecSchema.optional(),
  aura_max_stacks_override: z.number().int().min(1).optional(),
  aura_target_filter_override: z.enum(['all_allies', 'ally_convicts']).optional(),
  disable: z.boolean().optional(),
});

// 再構築による特定ユニット付与バフ／マーク由来バフの乗算スケール定義（対象 ID 群限定または特定マーク所持者限定）
export const ReforgeBuffMultiplierSpecSchema = z.object({
  id: z.string().min(1),
  multiplier: z.number().min(0),
  target_action_ids: z.array(z.string().min(1)).optional(),
  target_modifier_ids: z.array(z.string().min(1)).optional(),
  source_types: z.array(ModifierSourceTypeSchema).optional(),
  require_target_has_buff_or_tag: z.string().min(1).optional(),
  ally_buffs_only: z.boolean().default(true),
  exclude_modifier_ids: z.array(z.string().min(1)).optional(),
});

export const ReforgeAnchorSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  summary: LocalizedTextSchema.optional(),
  min_stage: ReforgeStageNumberSchema,
  cost: z.number().int().min(0),
  exclusive_group: z.string().min(1).optional(),
  modifiers: z.array(ModifierSpecSchema).default([]),
  action_patches: z.array(ReforgeActionPatchSchema).default([]),
  passive_patches: z.array(ReforgePassivePatchSchema).optional(),
  buff_multipliers: z.array(ReforgeBuffMultiplierSpecSchema).optional(),
  energy_recovery_bonuses: z.array(EnergyRecoveryBonusSpecSchema).optional(),
  attack_range_patches: z.array(AttackRangePatchSchema).optional(),
  unlock_action_ids: z.array(z.string().min(1)).default([]),
  on_mark_reactions: z.array(MarkConsumeReactionSpecSchema).optional(),
});

// 汎用 EX（限突鋲地点）定義スキーマ（通常アンカーと効果構造を共通化し、特化制限 allowed_tendencies を保持）
export const ReforgeExAnchorSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  summary: LocalizedTextSchema.optional(),
  source_convict_id: z.string().min(1).optional(),
  cost: z.number().int().min(0),
  min_stage: ReforgeStageNumberSchema.default(1),
  allowed_tendencies: z.array(TendencySchema).optional(),
  modifiers: z.array(ModifierSpecSchema).default([]),
  action_patches: z.array(ReforgeActionPatchSchema).default([]),
  passive_patches: z.array(ReforgePassivePatchSchema).optional(),
  buff_multipliers: z.array(ReforgeBuffMultiplierSpecSchema).optional(),
  energy_recovery_bonuses: z.array(EnergyRecoveryBonusSpecSchema).optional(),
  attack_range_patches: z.array(AttackRangePatchSchema).optional(),
  unlock_action_ids: z.array(z.string().min(1)).default([]),
  on_mark_reactions: z.array(MarkConsumeReactionSpecSchema).optional(),
  pending_verifications: PendingVerificationListSchema.optional(),
});

export const ReforgeSpecSchema = z
  .object({
    stages: z.array(ReforgeStageSpecSchema).min(1).max(4),
    // ジャンプ解放時のコスト加算方式（実機確定の既定 cumulative: 到達段階まで累計加算 / stage_only: 到達段階単体加算）
    jump_bonus_mode: z.enum(['stage_only', 'cumulative']).default('cumulative'),
    anchors: z.array(ReforgeAnchorSpecSchema).default([]),
  })
  .superRefine((reforge, ctx) => {
    const seenStages = new Set<number>();
    reforge.stages.forEach((st, idx) => {
      if (seenStages.has(st.stage)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['stages', idx, 'stage'],
          message: `Duplicate reforge stage '${st.stage}'`,
        });
      }
      seenStages.add(st.stage);
    });
    const seenAnchors = new Set<string>();
    reforge.anchors.forEach((an, idx) => {
      if (seenAnchors.has(an.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['anchors', idx, 'id'],
          message: `Duplicate reforge anchor id '${an.id}'`,
        });
      }
      seenAnchors.add(an.id);
    });
  });

// 開幕召喚ロック窓仕様（cancel_until_f 以前の移動コマンドで開幕召喚が消滅する実機仕様の汎用表現）
export const OpeningSummonGuardSpecSchema = z.object({
  summon_id: z.string().min(1),
  summon_name: LocalizedTextSchema,
  cancel_until_f: z.number().int().min(0),
  suppressed_token_ids: z.array(z.string().min(1)).optional(),
  suppressed_modifier_ids: z.array(z.string().min(1)).optional(),
  disables_overflow_collector: z.boolean().default(true),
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

// コア破壊時エネルギーリチャージ仕様（例: ラビリンス狂瞳深化『契約終了』の1体ブレイクごと必殺1回分リチャージ）
export const CoreBreakEnergyRefundSpecSchema = z.object({
  id: z.string().min(1).optional(),
  label: LocalizedTextSchema.optional(),
  mode: z.enum(['full_charge', 'fixed']).default('full_charge'),
  amount: z.number().min(0).optional(),
  min_shackle: z.number().int().min(0).max(5).optional(),
  trigger_scope: z.enum(['self_break', 'any_break']).default('self_break'),
  requires: RequiresSchema,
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

// 15fps 自動通常攻撃（AA）モーションサイクル・待機索敵遅延・移動ロック・変身差し替え定義スキーマ
export const AutoAttackMotionSchema = z
  .object({
    id: z.string().min(1),
    // 攻速バフ 0% 時の総フレーム長（例: ビアンカ通常 16F / 強化通常 23F）
    duration_f: z.number().int().min(1),
    // ダメージ発生保証＝移動キャンセル（AC）可能境界フレーム（着弾 offset_f と独立定義可能）
    guarantee_f: z.number().int().min(1),
    // 当該モーションが保証通過した際に発火するアクションステップ群（ダメージ・マーク・バフ等）
    steps: z.array(ActionEventStepSchema).default([]),
    // モーション単位の通常攻撃 EG 回復量上書き（省略時は convict.energy_gain_on_normal_attack を継承）
    energy_gain: z.number().min(0).optional(),
  })
  .superRefine((motion, ctx) => {
    if (motion.guarantee_f > motion.duration_f) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['guarantee_f'],
        message: `guarantee_f (${motion.guarantee_f}) cannot exceed duration_f (${motion.duration_f})`,
      });
    }
  });

export const AutoAttackOverrideSpecSchema = z
  .object({
    id: z.string().min(1),
    // この自己バフが対象ユニット上で有効な間、通常攻撃サイクルを差し替える
    required_self_buff_id: z.string().min(1),
    // ログ・ダメージ内訳・バフ条件照合で用いるアクション ID（省略時はベース通常攻撃 ID）
    action_id: z.string().min(1).optional(),
    motions: z.array(AutoAttackMotionSchema).min(1),
    // 変身開始／終了時に motionIndex を 0 へリセットするか（既定 true）
    reset_cycle_on_enter: z.boolean().default(true),
    reset_cycle_on_exit: z.boolean().default(true),
    // auto_attack_mode: 'on' 時に旧来の手動・仮周期通常攻撃との二重発火を抑止するアクション ID 群
    suppress_legacy_action_ids: z.array(z.string().min(1)).optional(),
  })
  .superRefine((override, ctx) => {
    const seenMotionIds = new Set<string>();
    override.motions.forEach((m, idx) => {
      if (seenMotionIds.has(m.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['motions', idx, 'id'],
          message: `Duplicate auto_attack override motion id '${m.id}'`,
        });
      }
      seenMotionIds.add(m.id);
    });
  });

export const AutoAttackSpecSchema = z
  .object({
    // 待機（Idle）状態から射程内の敵を検知して AA を開始するまでの遅延フレーム（開幕 0F・戦闘途中侵入の双方に適用、既定 1）
    acquire_delay_f: z.number().int().min(0).default(1),
    // 有効な移動完了後に次の AA を開始するまでの固定ロックフレーム（既定 0、攻速バフ非対象）
    move_lock_f: z.number().int().min(0).default(0),
    // ベース通常攻撃のアクション ID（省略時は actions 内の先頭 category === 'normal' を採用）
    action_id: z.string().min(1).optional(),
    // 通常攻撃の多段モーションサイクル配列（1 段以上）
    motions: z.array(AutoAttackMotionSchema).min(1),
    // 特定自己バフ有効中の強化通常攻撃差し替え定義
    overrides: z.array(AutoAttackOverrideSpecSchema).optional(),
  })
  .superRefine((aa, ctx) => {
    const seenMotionIds = new Set<string>();
    aa.motions.forEach((m, idx) => {
      if (seenMotionIds.has(m.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['motions', idx, 'id'],
          message: `Duplicate auto_attack motion id '${m.id}'`,
        });
      }
      seenMotionIds.add(m.id);
    });
    const seenOverrideIds = new Set<string>();
    (aa.overrides ?? []).forEach((ov, idx) => {
      if (seenOverrideIds.has(ov.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['overrides', idx, 'id'],
          message: `Duplicate auto_attack override id '${ov.id}'`,
        });
      }
      seenOverrideIds.add(ov.id);
    });
  });

export const ConvictSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  code: ConvictCodeSchema.optional(),
  rarity: RaritySchema.default('S'),
  tendency: TendencySchema,
  damage_type: DefenseKindSchema.optional(),
  combat_tags: z.array(z.string().min(1)).default([]),
  ult_resource: UltResourceSchema.optional(),
  secondary_resources: z.array(SecondaryResourceSchema).optional(),
  max_energy: z.number().min(0).optional(),
  max_charges: z.number().int().min(1).optional(),
  // 枷連動の必殺消費エネルギー増減（例: 4 枷 -3）および最大チャージ数増減（例: ファルル 3 枷 +1）
  cost_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  max_charges_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  // 毎秒の自然エネルギー回復量（既定 1、攻撃回復型は 0 を指定すると回能速度バフ下でも自然回復 0 を維持）
  passive_energy_regen_per_sec: z.number().min(0).optional(),
  // 通常攻撃（category === 'normal' かつ非 DoT）のダメージ命中 1 回ごとに獲得する通常 EG（既定 0、攻撃回復型は 1 等）
  energy_gain_on_normal_attack: z.number().min(0).optional(),
  initial_energy: z.number().min(0).optional(),
  overlimit_gain_per_sec: z.number().min(0).optional(),
  ignores_attack_speed: z.boolean().optional(),
  no_normal_attack: z.boolean().optional(),
  // コンビクト基本攻撃範囲（汎用 AreaSpec。未指定時は後方互換を維持）
  attack_range: ConcreteAreaSpecSchema.optional(),
  // コンビクト基礎クリティカル率（0..1、未指定時は 0）
  base_crit_rate: z.number().min(0).optional(),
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
  opening_resource_bonuses: z.array(OpeningResourceBonusSpecSchema).optional(),
  energy_recovery_bonuses: z.array(EnergyRecoveryBonusSpecSchema).optional(),
  core_break_energy_refund: CoreBreakEnergyRefundSpecSchema.optional(),
  ult_energy_refund: UltEnergyRefundSpecSchema.optional(),
  overflow_energy_collector: OverflowEnergyCollectorSpecSchema.optional(),
  mobile_tokens: z.array(MobileTokenSpecSchema).default([]),
  state_markers: z.array(StateMarkerSpecSchema).optional(),
  periodic_mark_consumers: z.array(PeriodicMarkConsumerSpecSchema).optional(),
  on_mark_consumed: z.array(MarkConsumeReactionSpecSchema).optional(),
  move_triggered_summons: z.array(MoveTriggeredSummonSpecSchema).optional(),
  opening_summon_guard: OpeningSummonGuardSpecSchema.optional(),
  passives: z.array(ModifierSpecSchema).default([]),
  actions: z.array(ActionSpecSchema).default([]),
  // 15fps 自動通常攻撃モーションサイクル・待機索敵遅延・移動ロック・変身差し替え定義（任意）
  auto_attack: AutoAttackSpecSchema.optional(),
  periodic_dots: z.array(PeriodicDotSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  reconstructions: z.array(ReconstructionPatchSchema).default([]),
  reforge: ReforgeSpecSchema.optional(),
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
  const seenTokenIds = new Set<string>();
  convict.mobile_tokens.forEach((tok, idx) => {
    if (seenTokenIds.has(tok.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mobile_tokens', idx, 'id'],
        message: `Duplicate mobile_tokens id '${tok.id}'`,
      });
    }
    seenTokenIds.add(tok.id);
  });
  const seenMarkerIds = new Set<string>();
  (convict.state_markers ?? []).forEach((mk, idx) => {
    if (seenMarkerIds.has(mk.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['state_markers', idx, 'id'],
        message: `Duplicate state_markers id '${mk.id}'`,
      });
    }
    seenMarkerIds.add(mk.id);
  });
  const seenConsumerIds = new Set<string>();
  (convict.periodic_mark_consumers ?? []).forEach((pc, idx) => {
    if (seenConsumerIds.has(pc.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['periodic_mark_consumers', idx, 'id'],
        message: `Duplicate periodic_mark_consumers id '${pc.id}'`,
      });
    }
    seenConsumerIds.add(pc.id);
  });
  const seenReactionIds = new Set<string>();
  (convict.on_mark_consumed ?? []).forEach((rx, idx) => {
    if (seenReactionIds.has(rx.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['on_mark_consumed', idx, 'id'],
        message: `Duplicate on_mark_consumed id '${rx.id}'`,
      });
    }
    seenReactionIds.add(rx.id);
  });
  const seenMoveSummonIds = new Set<string>();
  (convict.move_triggered_summons ?? []).forEach((ms, idx) => {
    if (seenMoveSummonIds.has(ms.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['move_triggered_summons', idx, 'id'],
        message: `Duplicate move_triggered_summons id '${ms.id}'`,
      });
    }
    seenMoveSummonIds.add(ms.id);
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
export type MoveTriggeredSummonSpec = z.infer<typeof MoveTriggeredSummonSpecSchema>;

export interface ResolvedConvictSummonSpec {
  summonId: string;
  label: LocalizedText;
  faction: 'ally' | 'enemy_targetable';
  movable: boolean;
}

/**
 * コンビクト定義から指定 summon_id の召喚物メタ（move_triggered_summons または actions 内の summon 効果）を解決する純粋ヘルパ。
 * enemy_targetable 召喚物は movable 指定の有無に関わらず常に movable: false として扱う。
 */
export function resolveConvictSummonSpec(
  convict: Convict | undefined,
  summonId: string
): ResolvedConvictSummonSpec | null {
  if (!convict || !summonId) return null;
  for (const ms of convict.move_triggered_summons ?? []) {
    if (ms.summon_id === summonId) {
      return {
        summonId: ms.summon_id,
        label: ms.label,
        faction: ms.faction,
        movable: ms.faction === 'ally' && Boolean(ms.movable),
      };
    }
  }
  for (const action of convict.actions) {
    for (const step of action.events) {
      for (const eff of step.effects) {
        if (eff.type === 'summon' && eff.summon_id === summonId) {
          return {
            summonId: eff.summon_id,
            label: eff.label,
            faction: eff.faction,
            movable: eff.faction === 'ally' && Boolean(eff.movable),
          };
        }
      }
    }
  }
  return null;
}

/** コンビクトが持つ移動可能な味方召喚物（faction === 'ally' && movable === true）の一覧を重複排除して返す */
export function listConvictMovableAllySummons(
  convict: Convict | undefined
): ResolvedConvictSummonSpec[] {
  if (!convict) return [];
  const seen = new Set<string>();
  const list: ResolvedConvictSummonSpec[] = [];
  for (const ms of convict.move_triggered_summons ?? []) {
    if (ms.faction === 'ally' && ms.movable && !seen.has(ms.summon_id)) {
      seen.add(ms.summon_id);
      list.push({
        summonId: ms.summon_id,
        label: ms.label,
        faction: 'ally',
        movable: true,
      });
    }
  }
  for (const action of convict.actions) {
    for (const step of action.events) {
      for (const eff of step.effects) {
        if (
          eff.type === 'summon' &&
          eff.faction === 'ally' &&
          eff.movable &&
          !seen.has(eff.summon_id)
        ) {
          seen.add(eff.summon_id);
          list.push({
            summonId: eff.summon_id,
            label: eff.label,
            faction: 'ally',
            movable: true,
          });
        }
      }
    }
  }
  return list;
}
export type OpeningResourceBonusSpec = z.infer<typeof OpeningResourceBonusSpecSchema>;
export type OverflowEnergyCollectorSpec = z.infer<typeof OverflowEnergyCollectorSpecSchema>;
export type MobileTokenModifierEntry = z.infer<typeof MobileTokenModifierEntrySchema>;
export type MobileTokenTransferAction = z.infer<typeof MobileTokenTransferActionSchema>;
export type MobileTokenSpec = z.infer<typeof MobileTokenSpecSchema>;
export type StateMarkerOffset = z.infer<typeof StateMarkerOffsetSchema>;
export type StateMarkerOpeningAutoGrant = z.infer<typeof StateMarkerOpeningAutoGrantSchema>;
export type StateMarkerGrantAction = z.infer<typeof StateMarkerGrantActionSchema>;
export type StateMarkerPromoteSpec = z.infer<typeof StateMarkerPromoteSpecSchema>;
export type StateMarkerMoveRemoval = z.infer<typeof StateMarkerMoveRemovalSchema>;
export type StateMarkerMassPromoteAction = z.infer<typeof StateMarkerMassPromoteActionSchema>;
export type StateMarkerHpDrainTrigger = z.infer<typeof StateMarkerHpDrainTriggerSchema>;
export type StateMarkerSpec = z.infer<typeof StateMarkerSpecSchema>;
export type PeriodicMarkConsumerSpec = z.infer<typeof PeriodicMarkConsumerSpecSchema>;
export type MarkConsumeFollowUpAttackSpec = z.infer<typeof MarkConsumeFollowUpAttackSpecSchema>;
export type MarkConsumeReactionSpec = z.infer<typeof MarkConsumeReactionSpecSchema>;
export type ReforgeStageNumber = z.infer<typeof ReforgeStageNumberSchema>;
export type ReforgeStatBonuses = z.infer<typeof ReforgeStatBonusesSchema>;
export type ReforgeStatNodeSpec = z.infer<typeof ReforgeStatNodeSpecSchema>;
export type ReforgeJumpNodeSpec = z.infer<typeof ReforgeJumpNodeSpecSchema>;
export type ReforgeStageSpec = z.infer<typeof ReforgeStageSpecSchema>;
export type ReforgeActionPatch = z.infer<typeof ReforgeActionPatchSchema>;
export type ReforgePassivePatch = z.infer<typeof ReforgePassivePatchSchema>;
export type ReforgeBuffMultiplierSpec = z.infer<typeof ReforgeBuffMultiplierSpecSchema>;
export type ReforgeAnchorSpec = z.infer<typeof ReforgeAnchorSpecSchema>;
export type ReforgeExAnchorSpec = z.infer<typeof ReforgeExAnchorSpecSchema>;
export type ReforgeSpec = z.infer<typeof ReforgeSpecSchema>;
export type OpeningSummonGuardSpec = z.infer<typeof OpeningSummonGuardSpecSchema>;
export type UltEnergyRefundTriggerAction = z.infer<typeof UltEnergyRefundTriggerActionSchema>;
export type UltEnergyRefundActivationRegen = z.infer<typeof UltEnergyRefundActivationRegenSchema>;
export type UltEnergyRefundSpec = z.infer<typeof UltEnergyRefundSpecSchema>;
export type CoreBreakEnergyRefundSpec = z.infer<typeof CoreBreakEnergyRefundSpecSchema>;
export type AutoAttackMotion = z.infer<typeof AutoAttackMotionSchema>;
export type AutoAttackOverrideSpec = z.infer<typeof AutoAttackOverrideSpecSchema>;
export type AutoAttackSpec = z.infer<typeof AutoAttackSpecSchema>;
export type Convict = z.infer<typeof ConvictSchema>;

export interface ConvictResourceShackleContext {
  shackle?: number;
  skills?: readonly number[];
}

// 通常 EG の毎秒自然回復レートを解決する純粋ヘルパ（未指定時は 1、攻撃回復型は 0）
export function resolvePassiveEnergyRegenPerSec(
  convict: Pick<Convict, 'passive_energy_regen_per_sec'> | undefined
): number {
  const rate = convict?.passive_energy_regen_per_sec;
  if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0) {
    return rate;
  }
  return 1;
}

// 編成の枷段階に応じたバフ／デバフのスタック上限を単一ソース解決する純粋ヘルパ
export function resolveEffectiveStackMax(
  stack: { max: number; max_shackle_modifiers?: readonly { min_shackle: number; delta: number }[] } | undefined,
  shackle = 0
): number {
  if (!stack) return 1;
  let delta = 0;
  for (const mod of stack.max_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  return Math.max(1, Math.round(stack.max + delta));
}

// 編成の枷段階に応じた状態マーカーの同時保持上限を解決する純粋ヘルパ
export function resolveEffectiveStateMarkerMaxBearers(
  marker: Pick<StateMarkerSpec, 'max_bearers' | 'max_bearers_shackle_modifiers'>,
  shackle = 0
): number {
  let delta = 0;
  for (const mod of marker.max_bearers_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  return Math.max(1, Math.round(marker.max_bearers + delta));
}

// 編成の枷段階に応じた実効最大チャージ数を単一ソース解決する純粋ヘルパ
export function resolveEffectiveMaxCharges(
  convict: Pick<Convict, 'max_charges' | 'max_charges_shackle_modifiers' | 'actions'> | undefined,
  shackle = 0,
  action?: Pick<ActionSpec, 'max_charges' | 'max_charges_shackle_modifiers'>
): number {
  const primaryUlt = action ?? convict?.actions.find((a) => a.category === 'ult');
  const base = action?.max_charges ?? convict?.max_charges ?? primaryUlt?.max_charges ?? 1;
  let delta = 0;
  for (const mod of convict?.max_charges_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  for (const mod of primaryUlt?.max_charges_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  return Math.max(1, Math.round(base + delta));
}

function resolveSkillLevelForCost(
  skills: readonly number[] | undefined,
  slot: SkillSlot | undefined
): number {
  const arr = skills ?? [10, 10, 10, 10];
  switch (slot) {
    case 'normal':
      return arr[0] ?? 10;
    case 'ult':
      return arr[1] ?? 10;
    case 'passive1':
      return arr[2] ?? 10;
    case 'passive2':
      return arr[3] ?? 10;
    default:
      return 10;
  }
}

// 編成のスキル Lv・枷段階に応じた実効必殺コスト（1チャージ分）を単一ソース解決する純粋ヘルパ
export function resolveEffectiveUltCost(
  convict:
    | Pick<
        Convict,
        'ult_resource' | 'max_energy' | 'base_stats_lv90' | 'cost_shackle_modifiers' | 'actions'
      >
    | undefined,
  entry?: ConvictResourceShackleContext,
  action?: Pick<
    ActionSpec,
    | 'category'
    | 'energy_cost'
    | 'cost_by_level'
    | 'cost_skill_slot'
    | 'cost_resource'
    | 'cost_shackle_modifiers'
  >
): number {
  const shackle = entry?.shackle ?? 0;
  if (action) {
    let base = action.energy_cost ?? 0;
    if (action.cost_by_level && action.cost_by_level.length > 0) {
      const slot: SkillSlot =
        action.cost_skill_slot ?? (action.category === 'ult' ? 'ult' : 'normal');
      const lv = resolveSkillLevelForCost(entry?.skills, slot);
      const idx = Math.max(0, Math.min(action.cost_by_level.length - 1, Math.round(lv) - 1));
      base = action.cost_by_level[idx] ?? base;
    }
    let delta = 0;
    for (const mod of action.cost_shackle_modifiers ?? []) {
      if (shackle >= mod.min_shackle) {
        delta += mod.delta;
      }
    }
    if (
      action.category === 'ult' &&
      base > 0 &&
      resolveActionCostResource(action, convict) === 'energy'
    ) {
      for (const mod of convict?.cost_shackle_modifiers ?? []) {
        if (shackle >= mod.min_shackle) {
          delta += mod.delta;
        }
      }
    }
    return Math.max(0, base + delta);
  }

  const primaryUlt = convict?.actions.find((a) => a.category === 'ult');
  let base: number;
  if (primaryUlt?.cost_by_level && primaryUlt.cost_by_level.length > 0) {
    const slot: SkillSlot = primaryUlt.cost_skill_slot ?? 'ult';
    const lv = resolveSkillLevelForCost(entry?.skills, slot);
    const idx = Math.max(0, Math.min(primaryUlt.cost_by_level.length - 1, Math.round(lv) - 1));
    base = primaryUlt.cost_by_level[idx] ?? primaryUlt.energy_cost ?? 0;
  } else {
    base =
      convict?.max_energy ??
      convict?.base_stats_lv90?.max_energy ??
      primaryUlt?.energy_cost ??
      30;
  }

  let delta = 0;
  for (const mod of convict?.cost_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  for (const mod of primaryUlt?.cost_shackle_modifiers ?? []) {
    if (shackle >= mod.min_shackle) {
      delta += mod.delta;
    }
  }
  return Math.max(0, base + delta);
}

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
