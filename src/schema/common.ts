// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';

// 方式A 多言語テキストスキーマ:
// 1. 単一非空文字列（既存YAMLとの100%後方互換）
// 2. BCP 47 簡易言語コード（ja / en / zh / ko / zh-CN 等）をキーに持つ1件以上の非空文字列マップ
const LOCALE_KEY_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export const LocalizedTextMapSchema = z
  .record(z.string(), z.string())
  .superRefine((obj, ctx) => {
    const entries = Object.entries(obj);
    if (entries.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LocalizedText map must contain at least one non-empty language entry.',
      });
      return;
    }
    let hasNonEmpty = false;
    for (const [langKey, text] of entries) {
      if (!LOCALE_KEY_PATTERN.test(langKey)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [langKey],
          message: `Invalid locale key '${langKey}' in LocalizedText map.`,
        });
      }
      if (text.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [langKey],
          message: `LocalizedText value for '${langKey}' must not be empty.`,
        });
      } else {
        hasNonEmpty = true;
      }
    }
    if (!hasNonEmpty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LocalizedText map must contain at least one non-empty string.',
      });
    }
  });

export const LocalizedTextSchema = z.union([
  z.string().refine((s) => s.trim().length > 0, {
    message: 'Text must not be empty.',
  }),
  LocalizedTextMapSchema,
]);

// 盤面座標とサイズ（整数グリッド座標、左上原点 0 始まり）
export const GridPosSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
});

export const GridSizeSchema = z
  .string()
  .regex(/^[1-9]\d*x[1-9]\d*$/, "Grid size must match '<w>x<h>' with positive integers (e.g. '1x1', '4x5')")
  .default('1x1');

export const FootprintDimsSchema = z.object({
  w: z.number().int().min(1),
  h: z.number().int().min(1),
});

export const TendencySchema = z.enum([
  'endura',
  'fury',
  'umbra',
  'reticle',
  'arcane',
  'catalyst',
]);

export const RaritySchema = z.enum(['S', 'A', 'B']);
export const StatGradeSchema = z.enum(['S+', 'S', 'A', 'B', 'C', 'D', 'E']);
export const DefenseKindSchema = z.enum(['physical', 'magic', 'true']);
export const DamageRoutingSchema = z.enum([
  'normal_enemy',
  'ignore_in_score',
  'transfer_to_linked_enemy',
]);
export const CritModeSchema = z.enum(['allowed', 'requires_enable', 'forbidden']);
export const CritEvalModeSchema = z.enum(['expected', 'guaranteed', 'all_crit']);
export const ActionCategorySchema = z.enum([
  'normal',
  'ult',
  'ecb',
  'passive',
  'opening',
  'switch',
  'move',
]);
export const CombineRuleSchema = z.enum(['sum', 'mul', 'max', 'replace']);
export const SkillSlotSchema = z.enum(['normal', 'ult', 'passive1', 'passive2']);
export const ConfidenceSchema = z.enum(['measured', 'cn_verified', 'assumed']).default('assumed');

// 統一信頼度レベル（verified: 実機15fps録画実測済み・公式確定値 / estimated: 合理的推定値 / assumed: 未実測の仮置き・情報募集中）
export const VerificationStatusSchema = z.enum(['verified', 'estimated', 'assumed']);
export const PendingVerificationStatusSchema = z.enum(['estimated', 'assumed']);

export const VerificationCategorySchema = z.enum([
  'frame_timing',
  'multiplier_or_formula',
  'base_stat_curve',
  'enemy_spec',
  'resource_or_trigger',
  'other',
]);

export const PendingVerificationScopeSchema = z
  .object({
    skill_ids: z.array(z.string().min(1)).optional(),
    modifier_ids: z.array(z.string().min(1)).optional(),
    periodic_dot_ids: z.array(z.string().min(1)).optional(),
    enemy_ids: z.array(z.string().min(1)).optional(),
    affects_damage: z.boolean().optional(),
    affects_timing: z.boolean().optional(),
    affects_resource: z.boolean().optional(),
  })
  .optional();

// 未検証・仮置き・情報募集中エントリ（既存 confidence / frame_accuracy と共存・自動統合）
export const PendingVerificationSchema = z.object({
  id: z.string().min(1),
  field_path: z.string().min(1),
  status: PendingVerificationStatusSchema,
  category: VerificationCategorySchema,
  current_value: z.string().min(1),
  summary: LocalizedTextSchema,
  how_to_verify: LocalizedTextSchema,
  scope: PendingVerificationScopeSchema,
});

export const PendingVerificationListSchema = z
  .array(PendingVerificationSchema)
  .superRefine((entries, ctx) => {
    const seenIds = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (seenIds.has(entry.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'id'],
          message: `Duplicate pending_verifications id '${entry.id}'`,
        });
      }
      seenIds.add(entry.id);
    }
  });
export const CostResourceSchema = z.enum([
  'energy',
  'm_value',
  'inspiration',
  'chief_energy',
  'mark',
  'none',
]);

export const ModifierSourceTypeSchema = z.enum([
  'convict',
  'ecb',
  'crimebrand',
  'stage',
  'module',
  'chief',
  'field',
]);

export const ModifierScopeSchema = z.enum([
  'self',
  'target',
  'ally',
  'team',
  'other_allies',
  'enemy',
  'all_enemies',
  'tile',
]);

// 汎用盤面エリア（レンジ）表現スキーマ（100% 後方互換プリセット ＋ self_attack_range ＋ 相対 offsets ＋ 盤面絶対 rect / cells）
export const GridOffsetTupleSchema = z.tuple([z.number().int(), z.number().int()]);

export const AreaFacingSchema = z.enum(['right', 'left']);

export const AreaPresetSchema = z.enum([
  'self',
  'target_unit',
  'single',
  'tile',
  'cross',
  'diamond_5',
  'diamond',
  'grid_3x3',
  'front_3x4',
  'row_col',
  'all_enemy_tiles',
  'global',
  'all_board',
]);

export const AreaAliasSchema = z.literal('self_attack_range');

export const AreaOffsetsSpecSchema = z
  .object({
    offsets: z.array(GridOffsetTupleSchema),
  })
  .strict();

export const AreaRectBoundsSchema = z
  .object({
    x_min: z.number().int(),
    x_max: z.number().int(),
    y_min: z.number().int(),
    y_max: z.number().int(),
  })
  .superRefine((rect, ctx) => {
    if (rect.x_min > rect.x_max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['x_max'],
        message: `rect.x_min (${rect.x_min}) must be <= rect.x_max (${rect.x_max})`,
      });
    }
    if (rect.y_min > rect.y_max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['y_max'],
        message: `rect.y_min (${rect.y_min}) must be <= rect.y_max (${rect.y_max})`,
      });
    }
  });

export const AreaRectSpecSchema = z
  .object({
    rect: AreaRectBoundsSchema,
  })
  .strict();

export const AreaCellsSpecSchema = z
  .object({
    cells: z.array(GridOffsetTupleSchema),
  })
  .strict();

// 'self_attack_range' を含まない具象エリア型（コンビクト基本 attack_range 等の自己参照防止用）
export const ConcreteAreaSpecSchema = z.union([
  AreaPresetSchema,
  AreaOffsetsSpecSchema,
  AreaRectSpecSchema,
  AreaCellsSpecSchema,
]);

export const AreaSpecSchema = z.union([
  AreaPresetSchema,
  AreaAliasSchema,
  AreaOffsetsSpecSchema,
  AreaRectSpecSchema,
  AreaCellsSpecSchema,
]);

// 既存コードとの 100% 後方互換エイリアス（全アクション・フィールド・召喚オーラで汎用 AreaSpec を受理）
export const EffectAreaSchema = AreaSpecSchema;
export const FieldAreaSchema = AreaSpecSchema;

// 再構築・バフによる動的攻撃範囲変更パッチ（replace / add_offsets / remove_offsets）
export const AttackRangePatchSchema = z
  .object({
    replace: AreaSpecSchema.optional(),
    add_offsets: z.array(GridOffsetTupleSchema).optional(),
    remove_offsets: z.array(GridOffsetTupleSchema).optional(),
  })
  .superRefine((patch, ctx) => {
    if (
      patch.replace === undefined &&
      patch.add_offsets === undefined &&
      patch.remove_offsets === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message:
          'attack_range_patch must specify at least one of replace, add_offsets, or remove_offsets',
      });
    }
    if (patch.replace === 'self_attack_range') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['replace'],
        message: "attack_range_patch.replace cannot reference 'self_attack_range'",
      });
    }
  });

export const AreaShackleOverrideSchema = z.object({
  min_shackle: z.number().int().min(1).max(5),
  area: AreaSpecSchema,
});

export const FieldAreaShackleOverrideSchema = z.object({
  min_shackle: z.number().int().min(1).max(5),
  area: AreaSpecSchema,
});

// 着弾タイミング 3 方式（固定F / X軸マス進行 / 距離依存飛翔体）
export const TimingSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('fixed'),
    offset_f: z.number().int().min(0),
  }),
  z.object({
    mode: z.literal('axis_scan'),
    start_x: z.number().int(),
    base_f: z.number().int().min(0),
    f_per_col: z.number(),
  }),
  z.object({
    mode: z.literal('distance'),
    base_f: z.number().int().min(0),
    metric: z.enum(['euclidean', 'manhattan']).default('euclidean'),
    f_per_tile: z.number(),
    rounding: z.enum(['round', 'ceil', 'floor']).default('round'),
  }),
]);

export const RequiresSchema = z
  .object({
    min_shackle: z.number().int().min(0).max(5).optional(),
    max_shackle: z.number().int().min(0).max(5).optional(),
    min_ecb_level: z.number().int().min(0).max(3).optional(),
    reconstruction_node: z.string().optional(),
    reforge_anchor_id: z.string().min(1).optional(),
    min_reforge_stage: z.number().int().min(1).max(4).optional(),
    crimebrand: z.string().optional(),
  })
  .optional();

// 枷段階に応じた数値増減（例: 4 枷必殺消費 -3、3 枷最大チャージ +1）
export const ShackleDeltaModifierSchema = z.object({
  min_shackle: z.number().int().min(1).max(5),
  delta: z.number(),
});

export const StatTransferSchema = z.object({
  stat_basis: z.enum(['base_atk', 'current_atk', 'base_hp', 'current_hp', 'crit_dmg_total']),
  eval_mode: z.enum(['snapshot_on_cast', 'dynamic']),
  ratio: z.number(),
  // スキル Lv 1..10 連動の転送係数（未指定時は modifier の values_by_level / ratio を参照）
  ratio_by_level: z.array(z.number()).min(1).max(10).optional(),
  // 転送値と合算してから増幅・上限キャップを適用する固定加算（例: イェレナ【活性化】固定クリダメ+20%..+40%）
  flat_bonus: z.number().optional(),
  flat_bonus_by_level: z.array(z.number()).min(1).max(10).optional(),
  cap_ratio: z.number().optional(),
  // ステータス参照元（既定 'target_unit': 曜『災祭』の飲み込み対象味方 / 'caster': 術者自身の ATK やクリダメ等を付与先へ転送）
  source: z.enum(['target_unit', 'caster']).default('target_unit'),
});

// 特定状態タグ／バフ有効時にモディファイア値を乗算増幅する汎用定義（例: イェレナ専属【解放】1.2x〜1.6x）
export const ModifierAmplifierSpecSchema = z.object({
  when_source_has_buff_id: z.string().min(1).optional(),
  when_target_has_buff_id: z.string().min(1).optional(),
  when_source_has_state_tag: z.string().min(1).optional(),
  when_target_has_state_tag: z.string().min(1).optional(),
  multiplier: z.number().min(0).optional(),
  multipliers_by_ecb_level: z.array(z.number().min(0)).min(1).max(3).optional(),
  multipliers_by_level: z.array(z.number().min(0)).min(1).max(10).optional(),
  skill_slot: SkillSlotSchema.optional(),
  requires: RequiresSchema,
});

export const SpatialAuraSummonEmitterSchema = z.object({
  summon_id: z.string().min(1),
  area: AreaSpecSchema.optional(),
  requires: RequiresSchema,
});

export const SpatialAuraSpecSchema = z.object({
  area: AreaSpecSchema.default('grid_3x3'),
  emit_from_self: z.boolean().default(true),
  emit_from_summons: z.array(SpatialAuraSummonEmitterSchema).optional(),
  max_stacks: z.number().int().min(1).default(1),
  target_filter: z.enum(['all_allies', 'ally_convicts']).default('all_allies'),
});

export const StackSpecSchema = z.object({
  max: z.number().int().min(1),
  // 枷段階に応じたスタック上限の増減（例: ビアンカ 1 枷で【ズーム】上限 +5 → 計 15 層）
  max_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  refresh_on_add: z.boolean().default(true),
  duration_bonus_per_stack_f: z.number().int().optional(),
  // 1回の付与で加算するスタック数（未指定時は 1。例: 局長権能『限界突破』の既定消費3点＝3層）
  add_stacks: z.number().int().min(1).optional(),
  // true の場合、再付与時に既存スタックを加算せず add_stacks（未指定時は max）へリセット上書きする
  reset_stacks_on_apply: z.boolean().optional(),
});

export const ModifierSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema.optional(),
  label: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  source_type: ModifierSourceTypeSchema.optional(),
  scope: ModifierScopeSchema.default('self'),
  bucket: z.string().min(1),
  combine_override: CombineRuleSchema.optional(),
  value: z.number().optional(),
  // 将来の実キャラ向け Lv 別スケール受け皿（未指定時は既存 value / formula を 100% 維持）
  skill_slot: SkillSlotSchema.optional(),
  values_by_level: z.array(z.number()).min(1).max(10).optional(),
  values_by_ecb_level: z.array(z.number()).min(1).max(3).optional(),
  ecb_effect_key: z.string().min(1).optional(),
  formula: z.string().optional(),
  condition: z.string().optional(),
  // 攻撃対象が指定マーク（例: 'weakspot'）を保持しているときのみ有効となる宣言的条件
  target_has_mark: z.string().min(1).optional(),
  // 攻撃対象が保持者基準の指定エリア（'self_attack_range' 含む）内に存在するときのみ有効となる宣言的空間条件
  target_in_area: AreaSpecSchema.optional(),
  // 発生源ユニットの指定 summon_id 召喚物が戦場に存在するときのみ有効となる宣言的条件
  require_active_summon_id: z.string().min(1).optional(),
  // 常駐空間オーラ仕様（本体・召喚物の範囲解決および重複スタック上限をデータ駆動で制御）
  spatial_aura: SpatialAuraSpecSchema.optional(),
  // 特定アクション ID 群のダメージ計算時のみ有効となる宣言的フィルタ
  action_ids: z.array(z.string().min(1)).optional(),
  // 攻撃対象が指定デバフ ID を保持しているときのみ有効となる宣言的条件
  target_has_debuff: z.string().min(1).optional(),
  // 攻撃対象の指定デバフ／マーク層数が min_stacks 以上の場合のみ有効となる宣言的条件
  target_debuff_min_stacks: z
    .object({
      id: z.string().min(1),
      min_stacks: z.number().int().min(1),
    })
    .optional(),
  target_mark_min_stacks: z
    .object({
      tag: z.string().min(1),
      min_stacks: z.number().int().min(1),
    })
    .optional(),
  // 攻撃対象の指定デバフ／マーク現在層数を係数へ乗算スケーリング（0 層時は未発動）
  scale_by_target_debuff_stacks: z.string().min(1).optional(),
  scale_by_target_mark_stacks: z.string().min(1).optional(),
  // 盤面上の生存敵のうち指定マーク／デバフ所持敵の体数を係数へ乗算（任意上限付き）
  scale_by_marked_enemy_count: z
    .object({
      kind: z.enum(['mark', 'debuff']),
      id: z.string().min(1),
      max_count: z.number().int().min(1).optional(),
    })
    .optional(),
  // 対象敵の属性条件（コアなし敵限定 / エリート敵限定 / 種別リスト）
  target_require_no_core: z.boolean().optional(),
  target_require_elite: z.boolean().optional(),
  target_classifications: z.array(z.enum(['normal', 'elite', 'boss', 'summon'])).optional(),
  // ユニット自身（またはチーム）の累計敵撃破数 1 体ごとに加算値を減衰（下限 min_value、既定 0）
  decay_per_unit_kill: z
    .object({
      step: z.number().min(0),
      min_value: z.number().default(0),
      scope: z.enum(['caster_kills', 'team_kills']).default('caster_kills'),
    })
    .optional(),
  // このバフ継続中、対象ユニットの自然 EG 回復のみ停止する（外部供給は通常通り受取、再構築パッチで解除可）
  pause_passive_energy_regen: z.boolean().optional(),
  // このバフ継続中、対象ユニットの通常攻撃コマンドを指定アクション ID へ自動変身置換する
  replace_normal_attack_action_id: z.string().min(1).optional(),
  // このバフ／パッシブ有効中、対象ユニットの現在有効な攻撃範囲を動的に変更するパッチ
  attack_range_patch: AttackRangePatchSchema.optional(),
  // 指定枷以上で持続時間を戦闘終了まで永続化する
  permanent_min_shackle: z.number().int().min(1).max(5).optional(),
  // ステータス変換型バフ用（例: 発動時スナップショットまたは動的ATK変換）
  stat_transfer: StatTransferSchema.optional(),
  // 白値入替バフ用（例: 離塵【破禁】の基礎ATK⇔基礎MDF白値入替）
  swap_white_stats: z.enum(['atk_mdf', 'atk_def']).optional(),
  // スキルクリティカル解放条件フィルタ用
  enable_crit_filter: z.string().optional(),
  // 特定カテゴリのスキルクリティカル解放・確定クリティカル・超過クリ率→クリダメ変換フック
  enable_skill_crit: z.boolean().optional(),
  crit_enabled_categories: z.array(ActionCategorySchema).optional(),
  guaranteed_crit: z.boolean().optional(),
  // 100% 超過クリティカル率（rawCritRate - 1.0）1% あたりのクリダメ変換係数（例: 1.0 = +1%、cap は変換加算の上限）
  overflow_crit_rate_to_crit_dmg_ratio: z.number().min(0).optional(),
  overflow_crit_rate_to_crit_dmg_cap: z.number().min(0).optional(),
  // 状態連動の乗算増幅・上限キャップ・状態タグ（例: 専属【解放】中のクリダメ増幅＆+200%上限）
  state_tags: z.array(z.string().min(1)).optional(),
  amplifiers: z.array(ModifierAmplifierSpecSchema).optional(),
  value_cap: z.number().optional(),
  // 味方 HP・自傷消費・吸血・溢れ回復変換パラメータ（完全データ駆動）
  lifesteal_rate: z.number().min(0).optional(),
  hp_drain_pct_per_sec: z.number().min(0).optional(),
  overflow_heal_to_atk_ratio: z.number().min(0).optional(),
  overflow_heal_to_atk_ratios_by_level: z.array(z.number().min(0)).min(1).max(10).optional(),
  cap_caster_atk_ratio: z.number().min(0).optional(),
  cap_caster_atk_ratios_by_level: z.array(z.number().min(0)).min(1).max(10).optional(),
  cap_caster_atk_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  overflow_heal_skill_slot: SkillSlotSchema.optional(),
  // 指定枷以上で親昇格バフ終了後もマーカー消去まで溢れ回復変換ATKを永続維持する（例: イェレナ3枷）
  overflow_heal_persist_min_shackle: z.number().int().min(0).max(5).optional(),
  // 移動回数回復フック（バフ適用時／ステージ選択バフ発動時の移動回数回復・周期回復・上限超過許可）
  move_count_gain: z.number().int().min(1).optional(),
  move_count_gain_interval_f: z.number().int().min(1).optional(),
  allow_move_overflow: z.boolean().optional(),
  // 状態フラグ専用バフ（ダメージ乗区ブレイクダウンへ+0%ノイズとして計上しない）
  is_state_flag_only: z.boolean().optional(),
  // MAX 参照比較グループ（同一グループ内で最大値のみ採用し他を破棄記録）
  max_group: z.string().optional(),
  duration_f: z.number().int().optional(), // 未指定または 9999 は永続扱い
  stack: StackSpecSchema.optional(),
  requires: RequiresSchema,
});

// 召喚物消滅時等に盤面タイルへ生成される地面ドロップオブジェクト回収トリガー定義
export const GroundDropSpawnSpecSchema = z.object({
  drop_id: z.string().min(1),
  label: LocalizedTextSchema,
  max_active: z.number().int().min(1).default(1),
  max_active_by_ecb_level: z.array(z.number().int().min(1)).min(1).max(3).optional(),
  overflow: z.enum(['replace_oldest', 'reject']).default('replace_oldest'),
  collector: z.enum(['caster', 'any_ally']).default('caster'),
  on_collect_core_damage: z
    .object({
      value: z.number().int().min(1).default(1),
      target_selector: z.enum(['most_exposed_cores']).default('most_exposed_cores'),
    })
    .optional(),
  requires: RequiresSchema,
});

// 同一フレーム内の処理優先度既定値: 10=座標/時停, 20=ダメージ, 30=コアダメ, 40=マーク/バフ/場, 50=召喚/エネルギー
export const EffectAtomSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dmg'),
    pri: z.number().int().default(20),
    mult: z.number(),
    // 将来の実キャラ向け スキル Lv 1..10 / 専属 Lv 1..3 倍率配列受け皿（未指定時は mult を 100% 維持）
    skill_slot: SkillSlotSchema.optional(),
    level_multipliers: z.array(z.number()).min(1).max(10).optional(),
    ecb_multipliers: z.array(z.number()).min(1).max(3).optional(),
    defense_kind: DefenseKindSchema.optional(),
    damage_tags: z.array(z.string()).default([]),
    crit_mode: CritModeSchema.default('requires_enable'),
    can_crit: z.boolean().optional(),
    guaranteed_crit: z.boolean().optional(),
    single_target_bonus: z.number().optional(),
    note: LocalizedTextSchema.optional(),
  }),
  z.object({
    type: z.literal('core'),
    pri: z.number().int().default(30),
    value: z.number().int().min(1),
    note: LocalizedTextSchema.optional(),
  }),
  z.object({
    type: z.literal('mark'),
    pri: z.number().int().default(40),
    tag: z.string().min(1),
    duration_f: z.number().int().default(9999),
    max_stacks: z.number().int().min(1).default(1),
    note: LocalizedTextSchema.optional(),
  }),
  z.object({
    type: z.literal('mark_consume'),
    pri: z.number().int().default(35),
    tag: z.string().min(1),
    stacks: z.number().int().min(1).default(1),
    note: LocalizedTextSchema.optional(),
  }),
  z.object({
    type: z.literal('buff'),
    pri: z.number().int().default(40),
    modifier: ModifierSpecSchema,
    // 指定時は scope: 'ally' の付与先を術者の該当 state_marker 現在保持者（例: 'protector'）へ自動解決
    target_state_marker_id: z.string().min(1).optional(),
    // true の場合、scope: 'team' / 'other_allies' の付与先を affectedTiles 内に存在する味方のみへ限定する
    area_filter_allies: z.boolean().optional(),
    // true の場合、scope: 'ally' で術者自身への付与を除外する
    exclude_self: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('field'),
    pri: z.number().int().default(40),
    field_id: z.string().min(1),
    label: LocalizedTextSchema,
    area: FieldAreaSchema.default('grid_3x3'),
    duration_f: z.number().int().default(9999),
    max_instances: z.number().int().min(1).default(1),
    overflow: z.enum(['replace_oldest', 'reject']).default('replace_oldest'),
    modifiers: z.array(ModifierSpecSchema).default([]),
  }),
  z.object({
    type: z.literal('summon'),
    pri: z.number().int().default(50),
    summon_id: z.string().min(1),
    label: LocalizedTextSchema,
    faction: z.enum(['ally', 'enemy_targetable']),
    /** 盤面上でプレイヤーによる移動操作が可能な味方召喚物か（既定 false・enemy_targetable は常に移動不可） */
    movable: z.boolean().optional(),
    damage_routing: DamageRoutingSchema.default('normal_enemy'),
    duration_f: z.number().int().default(9999),
    duration_frames: z.number().int().min(1).optional(),
    max_instances: z.number().int().min(1).default(1),
    max_active: z.number().int().min(1).optional(),
    despawn_on_stack_zero: z
      .object({
        buff_id: z.string().min(1),
        unit_scope: z.enum(['caster', 'designated_ally', 'any']).default('any'),
      })
      .optional(),
    untargetable_by_normal_attack: z.boolean().default(false),
    cannot_summon_on_ally_tile: z.boolean().default(false),
    linked_enemy_mode: z
      .enum(['none', 'target_unit', 'nearest_enemy', 'highest_hp_boss'])
      .default('none'),
    initial_marks: z
      .array(
        z.object({
          tag: z.string().min(1),
          duration_f: z.number().int().default(9999),
          max_stacks: z.number().int().min(1).default(1),
        })
      )
      .optional(),
    aura_area: FieldAreaSchema.optional(),
    aura_area_shackle_overrides: z.array(FieldAreaShackleOverrideSchema).optional(),
    aura_modifiers: z.array(ModifierSpecSchema).optional(),
    on_despawn_drop: GroundDropSpawnSpecSchema.optional(),
    inherit: z
      .object({
        stats: z.enum(['snapshot', 'dynamic']).default('snapshot'),
        modifiers: z.enum(['snapshot', 'dynamic']).default('snapshot'),
        exclude_tags: z.array(z.string()).default([]),
      })
      .optional(),
  }),
  z.object({
    type: z.literal('energy'),
    pri: z.number().int().default(50),
    kind: z.enum(['instant_gain', 'periodic_gain']),
    target: z.enum(['self', 'target_ally', 'team']).default('self'),
    amount: z.number(),
    // スキル Lv 連動供給量・枷ボーナス（例: L.L.『データ転送』Lv1..10 9..12 + 1枷 +4）
    skill_slot: SkillSlotSchema.optional(),
    amounts_by_level: z.array(z.number()).min(1).max(10).optional(),
    shackle_bonuses: z
      .array(
        z.object({
          min_shackle: z.number().int().min(1).max(5),
          bonus: z.number(),
        })
      )
      .optional(),
    // target_ally 指定時に術者自身への誤供給を除外するフラグ
    exclude_self: z.boolean().optional(),
    // 術者が保有する溢れ EG 貯蔵プール全量を追加放出するフラグ（例: L.L. 専属『交響曲第14番』）
    release_overflow_pool: z.boolean().optional(),
    // true の場合は対象味方の上限超過を許容（既定 false: 対象味方のエネルギー上限でクランプ）
    allow_target_overflow: z.boolean().optional(),
    interval_f: z.number().int().min(1).optional(),
    ticks: z.number().int().min(1).optional(),
    scales_with_regen: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('move_count'),
    pri: z.number().int().default(50),
    amount: z.number().int().min(1),
    skill_slot: SkillSlotSchema.optional(),
    amounts_by_level: z.array(z.number().int().min(0)).min(1).max(10).optional(),
    shackle_bonuses: z
      .array(
        z.object({
          min_shackle: z.number().int().min(1).max(5),
          bonus: z.number().int(),
        })
      )
      .optional(),
    // true の場合のみステージの move_limit 上限超過を許容（既定 false: move_limit でクランプ）
    allow_move_overflow: z.boolean().default(false),
    note: LocalizedTextSchema.optional(),
  }),
  z.object({
    type: z.literal('time_stop'),
    pri: z.number().int().default(10),
    auto_sequence: z.array(z.string()).default([]),
    scale: z.number().default(1.0),
  }),
]);

export const ActionEventStepSchema = z.object({
  seq: z.number().int().min(1).default(1),
  timing: TimingSchema,
  area: EffectAreaSchema.default('tile'),
  // 'caster' 指定時は常に術者（連動発火時は召喚物）の現在座標を範囲基準点とする
  area_anchor: z.enum(['default', 'caster', 'target']).optional(),
  area_shackle_overrides: z.array(AreaShackleOverrideSchema).optional(),
  // 範囲内対象敵の選択方式（既定: 範囲内全敵 / highest_max_hp_in_area: 最大 HP 最高の敵 1 体）
  target_selector: z.enum(['all_in_area', 'highest_max_hp_in_area']).optional(),
  effects: z.array(EffectAtomSchema),
  requires: RequiresSchema,
  confidence: ConfidenceSchema,
});

// 本体アクション発動時に生存中の指定味方召喚物から同一／連動アクションを同時発火させる汎用定義
export const SummonCoCastSpecSchema = z.object({
  summon_id: z.string().min(1),
  // 本体発動から召喚物連動発動までのフレームズレ受け皿（既定 0）
  summon_delay_frames: z.number().int().min(0).default(0),
  // 連動発火させる別アクション ID（未指定時は同一アクションのイベント列を連動発火）
  co_cast_action_id: z.string().min(1).optional(),
  // 範囲基準点の扱い（'summon_pos': 召喚物座標基準 / 'inherit_target': 元コマンドの対象味方・座標を継承）
  anchor_mode: z.enum(['summon_pos', 'inherit_target']).default('summon_pos'),
  // 連動発火させる最大召喚物数（未指定時は該当 summon_id の生存召喚物すべて）
  max_summons: z.number().int().min(1).optional(),
  requires: RequiresSchema,
});

export const ActionSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  category: ActionCategorySchema,
  // アクション単位のクリティカル可否・確定クリティカル指定（未指定時は category === 'normal' のみ既定で可）
  can_crit: z.boolean().optional(),
  guaranteed_crit: z.boolean().optional(),
  // 入力から実効果発火までの詠唱遅延フレームおよび詠唱中の同一ユニット移動によるキャンセル
  cast_delay_frames: z.number().int().min(0).optional(),
  cancel_on_move_during_cast: z.boolean().optional(),
  // 自動通常攻撃（auto_attack_mode: 'on'）向け：スキル発動後の通常攻撃ロック総硬直フレームおよび移動キャンセル解禁境界フレーム
  cast_lock_f: z.number().int().min(0).optional(),
  cancelable_from_f: z.number().int().min(0).optional(),
  input_lock_f: z.number().int().min(0).default(0),
  cancel_guard_f: z.number().int().min(0).default(0),
  cancel_mode: z
    .enum(['full_offhand', 'after_lock', 'move_interrupt', 'movement_switch_cancel'])
    .default('after_lock'),
  snapshot_mode: z.enum(['on_cast_tile', 'on_cast_unit', 'on_hit']).default('on_hit'),
  speed_scaling: z.enum(['fixed', 'atk_speed']).default('fixed'),
  energy_cost: z.number().min(0).default(0),
  // スキル Lv 1..10 ごとの消費エネルギー（未指定時は energy_cost 固定値）
  cost_by_level: z.array(z.number().min(0)).min(1).max(10).optional(),
  cost_skill_slot: SkillSlotSchema.optional(),
  // 枷連動の消費エネルギー増減（アクション個別上書き用）
  cost_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  // 複数チャージ型必殺の最大チャージ数（未指定時は convict.max_charges または 1）
  max_charges: z.number().int().min(1).optional(),
  // 枷連動の最大チャージ数増減（アクション個別上書き用）
  max_charges_shackle_modifiers: z.array(ShackleDeltaModifierSchema).optional(),
  // true の場合、target_pos 指定発動時に発動者自身を指定マスへ移動させる（例: ラビリンス必殺『粛清指令』）
  moves_to_target: z.boolean().optional(),
  cost_resource: CostResourceSchema.optional(),
  energy_refund_base: z.number().optional(),
  // 専属など戦闘通し回数管理のアクションは false として蘇生時リセット対象から除外する
  reset_on_enter: z.boolean().default(true),
  uses_per_battle: z.number().int().min(1).optional(),
  // アクションの使用回数上限・クールタイム（15fps 整数フレーム）
  max_uses: z.number().int().min(1).optional(),
  cooldown_f: z.number().int().min(0).optional(),
  // このアクション由来バフ継続中に自然 EG 回復を停止する（再構築 action_patches で解除可能）
  pause_passive_energy_regen: z.boolean().optional(),
  // 本体アクション実行時に指定召喚物が戦場に存在すれば連動同時発動する汎用定義
  summon_co_cast: SummonCoCastSpecSchema.optional(),
  events: z.array(ActionEventStepSchema).default([]),
  requires: RequiresSchema,
  notes: LocalizedTextSchema.optional(),
});

// 汎用データ駆動・周期 DoT（Periodic DoT）定義スキーマ
// 特定キャラ ID やマーク名をハードコードせず、燃焼・流血・感電等の継続ダメージを宣言的に展開する
export const PeriodicDotTimerRefreshModeSchema = z.enum(['keep_phase', 'reset']);
export const PeriodicDotEvaluationModeSchema = z.enum(['dynamic', 'snapshot_on_apply']);
export const PeriodicDotApplierScopeSchema = z.enum(['self', 'any']);

export const PeriodicDotSpecSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema.optional(),
  // どのマークが敵へ付与されている間ティックを自動生成するか
  mark_tag: z.string().min(1),
  // 紐付けるアクション ID（未指定時はマーク付与元コマンドの action_id を継承）
  source_action_id: z.string().min(1).optional(),
  // ティック周期（既定 15F = 1.0 秒）
  tick_interval_f: z.number().int().min(1).default(15),
  // 初回付与から 1 回目ティック発生までの遅延フレーム（既定 15F = 1.0 秒）
  first_tick_delay_f: z.number().int().min(0).default(15),
  // 再付与／スタック追加時のタイマー挙動（keep_phase: 既存周期位相を維持 / reset: 再付与から遅延リセット）
  timer_refresh_mode: PeriodicDotTimerRefreshModeSchema.default('keep_phase'),
  // 倍率定義（固定 mult / スキル Lv 連動 / 専属 Lv 連動 / スタック数連動式 mult_formula）
  mult: z.number().min(0).default(1.0),
  mult_formula: z.string().min(1).optional(),
  skill_slot: SkillSlotSchema.optional(),
  level_multipliers: z.array(z.number().min(0)).min(1).max(10).optional(),
  ecb_multipliers: z.array(z.number().min(0)).min(1).max(3).optional(),
  // true の場合（mult_formula 未指定時）にベース倍率 × 付与中スタック数でスケール
  scale_by_stacks: z.boolean().default(false),
  defense_kind: DefenseKindSchema.optional(),
  damage_tags: z.array(z.string().min(1)).default(['dot']),
  crit_mode: CritModeSchema.default('forbidden'),
  can_crit: z.boolean().optional(),
  guaranteed_crit: z.boolean().optional(),
  // 同一 (abs_f, sub_f) 内の優先度（既存ダメージ優先度 20 と整合）
  priority: z.number().int().default(20),
  // ステータス評価方式（dynamic: 各ティック時点の動的評価 / snapshot_on_apply: 付与時点スナップショット）
  evaluation_mode: PeriodicDotEvaluationModeSchema.default('dynamic'),
  // self: 当該コンビクト自身が mark_tag を付与した敵のみティック / any: 誰の付与でもティック
  applier_scope: PeriodicDotApplierScopeSchema.default('self'),
  // 永続マーク等での暴走を防ぐ 1 付与セッションあたり最大ティック数上限
  max_ticks_per_application: z.number().int().min(1).max(500).default(200),
  requires: RequiresSchema,
  // 実際にティックが発生した時のみ verification へ紐付ける pending_verifications ID 一覧
  verification_ids: z.array(z.string().min(1)).optional(),
  notes: LocalizedTextSchema.optional(),
});

// Event Bus 派生発火リスナー
export const EventBusTopicSchema = z.enum([
  'BATTLE_INIT',
  'ON_ENTER',
  'ON_DEATH',
  'ON_REVIVE',
  'SKILL_CAST',
  'POTESTAS_CAST',
  'DAMAGE_DEALT',
  'CRIT_HIT',
  'CORE_DAMAGE_DEALT',
  'CORE_BROKEN',
  'MARK_APPLIED',
  'MARK_CONSUMED',
  'FIELD_REMOVED',
  'HP_CHANGED',
  'SHIELD_CHANGED',
]);

export const ListenerSpecSchema = z.object({
  id: z.string().min(1),
  on: EventBusTopicSchema,
  filter: z.string().optional(),
  icd_f: z.number().int().min(0).default(0),
  emit: z.object({
    delay_f: z.number().int().min(0).default(0),
    action_id: z.string().min(1).optional(),
    modifier: ModifierSpecSchema.optional(),
  }),
  requires: RequiresSchema,
});

// 再構築差分パッチ（同一 slot 内で排他選択）
export const ReconstructionPatchSchema = z.object({
  node_id: z.string().min(1),
  name: LocalizedTextSchema,
  slot: z.string().min(1),
  patches: z.array(
    z.object({
      target_action: z.string().min(1).optional(),
      override: z.record(z.string(), z.unknown()).optional(),
      add_modifier: ModifierSpecSchema.optional(),
      add_listener: ListenerSpecSchema.optional(),
    })
  ),
});

export type LocalizedText = z.infer<typeof LocalizedTextSchema>;
export type GridPos = z.infer<typeof GridPosSchema>;
export type GridSize = z.infer<typeof GridSizeSchema>;
export type FootprintDims = z.infer<typeof FootprintDimsSchema>;
export type Tendency = z.infer<typeof TendencySchema>;
export type Rarity = z.infer<typeof RaritySchema>;
export type StatGrade = z.infer<typeof StatGradeSchema>;
export type DefenseKind = z.infer<typeof DefenseKindSchema>;
export type DamageRouting = z.infer<typeof DamageRoutingSchema>;
export type CritMode = z.infer<typeof CritModeSchema>;
export type CritEvalMode = z.infer<typeof CritEvalModeSchema>;
export type ActionCategory = z.infer<typeof ActionCategorySchema>;
export type CombineRule = z.infer<typeof CombineRuleSchema>;
export type SkillSlot = z.infer<typeof SkillSlotSchema>;
export type Confidence = z.infer<typeof ConfidenceSchema>;
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;
export type PendingVerificationStatus = z.infer<typeof PendingVerificationStatusSchema>;
export type VerificationCategory = z.infer<typeof VerificationCategorySchema>;
export type PendingVerificationScope = z.infer<typeof PendingVerificationScopeSchema>;
export type PendingVerification = z.infer<typeof PendingVerificationSchema>;
export type CostResource = z.infer<typeof CostResourceSchema>;
export type ModifierSourceType = z.infer<typeof ModifierSourceTypeSchema>;
export type GridOffsetTuple = z.infer<typeof GridOffsetTupleSchema>;
export type AreaFacing = z.infer<typeof AreaFacingSchema>;
export type AreaPreset = z.infer<typeof AreaPresetSchema>;
export type AreaAlias = z.infer<typeof AreaAliasSchema>;
export type AreaOffsetsSpec = z.infer<typeof AreaOffsetsSpecSchema>;
export type AreaRectBounds = z.infer<typeof AreaRectBoundsSchema>;
export type AreaRectSpec = z.infer<typeof AreaRectSpecSchema>;
export type AreaCellsSpec = z.infer<typeof AreaCellsSpecSchema>;
export type ConcreteAreaSpec = z.infer<typeof ConcreteAreaSpecSchema>;
export type AreaSpec = z.infer<typeof AreaSpecSchema>;
export type EffectArea = AreaSpec;
export type FieldArea = AreaSpec;
export type AttackRangePatch = z.infer<typeof AttackRangePatchSchema>;
export type Timing = z.infer<typeof TimingSchema>;
export type Requires = z.infer<typeof RequiresSchema>;
export type ShackleDeltaModifier = z.infer<typeof ShackleDeltaModifierSchema>;
export type StatTransfer = z.infer<typeof StatTransferSchema>;
export type ModifierAmplifierSpec = z.infer<typeof ModifierAmplifierSpecSchema>;
export type SpatialAuraSummonEmitter = z.infer<typeof SpatialAuraSummonEmitterSchema>;
export type SpatialAuraSpec = z.infer<typeof SpatialAuraSpecSchema>;
export type ModifierSpec = z.infer<typeof ModifierSpecSchema>;
export type AreaShackleOverride = z.infer<typeof AreaShackleOverrideSchema>;
export type FieldAreaShackleOverride = z.infer<typeof FieldAreaShackleOverrideSchema>;
export type GroundDropSpawnSpec = z.infer<typeof GroundDropSpawnSpecSchema>;
export type EffectAtom = z.infer<typeof EffectAtomSchema>;
export type ActionEventStep = z.infer<typeof ActionEventStepSchema>;
export type SummonCoCastSpec = z.infer<typeof SummonCoCastSpecSchema>;
export type ActionSpec = z.infer<typeof ActionSpecSchema>;
export type PeriodicDotTimerRefreshMode = z.infer<typeof PeriodicDotTimerRefreshModeSchema>;
export type PeriodicDotEvaluationMode = z.infer<typeof PeriodicDotEvaluationModeSchema>;
export type PeriodicDotApplierScope = z.infer<typeof PeriodicDotApplierScopeSchema>;
export type PeriodicDotSpec = z.infer<typeof PeriodicDotSpecSchema>;
export type EventBusTopic = z.infer<typeof EventBusTopicSchema>;
export type ListenerSpec = z.infer<typeof ListenerSpecSchema>;
export type ReconstructionPatch = z.infer<typeof ReconstructionPatchSchema>;
