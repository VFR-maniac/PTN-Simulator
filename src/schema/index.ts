import { z } from 'zod';

// ==========================================
// 共通プリミティブ
// ==========================================
export const GridPosSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
});

export const GridSizeSchema = z.enum(['1x1', '2x2', '3x3', '1x2', '2x1']).default('1x1');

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
export const CritModeSchema = z.enum(['allowed', 'requires_enable', 'forbidden']);
export const CombineRuleSchema = z.enum(['sum', 'mul', 'max', 'replace']);
export const ConfidenceSchema = z.enum(['measured', 'cn_verified', 'assumed']).default('assumed');

// ==========================================
// 1. Rules Schema (data/rules/rules.yaml)
// ==========================================
export const BucketRuleSchema = z.object({
  id: z.string(),
  label: z.string(),
  combine: CombineRuleSchema,
  description: z.string().optional(),
});

export const TagImplicationSchema = z.object({
  tag: z.string(),
  implies: z.array(z.string()),
  default_defense_kind: DefenseKindSchema.optional(),
});

export const RulesFileSchema = z.object({
  fps: z.number().int().default(15),
  buckets: z.array(BucketRuleSchema),
  tag_implications: z.array(TagImplicationSchema),
});

// ==========================================
// 2. Modifier / Effect / Timing
// ==========================================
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
    crimebrand: z.string().optional(),
  })
  .optional();

export const ModifierSpecSchema = z.object({
  id: z.string(),
  label: z.string(),
  source_type: z
    .enum(['convict', 'ecb', 'crimebrand', 'stage', 'module', 'chief', 'field'])
    .optional(),
  scope: z.enum(['self', 'target', 'ally', 'team', 'enemy', 'all_enemies', 'tile']).default('self'),
  bucket: z.string(),
  combine_override: CombineRuleSchema.optional(),
  value: z.number().optional(),
  formula: z.string().optional(),
  condition: z.string().optional(),
  // イェレナ型ステ変換用
  stat_transfer: z
    .object({
      stat_basis: z.enum(['base_atk', 'current_atk', 'base_hp', 'current_hp']),
      eval_mode: z.enum(['snapshot_on_cast', 'dynamic']),
      ratio: z.number(),
      cap_ratio: z.number().optional(),
    })
    .optional(),
  // インイン型スキルクリティカル解放用
  enable_crit_filter: z.string().optional(),
  // MAX参照用（例: 凍結vs燃焼の比較対象グループ）
  max_group: z.string().optional(),
  duration_f: z.number().int().optional(), // null/9999は永続扱い
  stack: z
    .object({
      max: z.number().int().min(1),
      refresh_on_add: z.boolean().default(true),
      duration_bonus_per_stack_f: z.number().int().optional(),
    })
    .optional(),
  requires: RequiresSchema,
});

export const EffectAtomSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dmg'),
    pri: z.number().int().default(20),
    mult: z.number(),
    defense_kind: DefenseKindSchema.optional(),
    damage_tags: z.array(z.string()).default([]),
    crit_mode: CritModeSchema.default('requires_enable'),
    single_target_bonus: z.number().optional(), // 例: 2枷レクイエム単体+0.4
    note: z.string().optional(),
  }),
  z.object({
    type: z.literal('core'),
    pri: z.number().int().default(30),
    value: z.number().int().min(1),
    note: z.string().optional(),
  }),
  z.object({
    type: z.literal('mark'),
    pri: z.number().int().default(40),
    tag: z.string(),
    duration_f: z.number().int().default(9999),
    max_stacks: z.number().int().default(1),
    note: z.string().optional(),
  }),
  z.object({
    type: z.literal('buff'),
    pri: z.number().int().default(40),
    modifier: ModifierSpecSchema,
  }),
  z.object({
    type: z.literal('field'),
    pri: z.number().int().default(40),
    field_id: z.string(),
    label: z.string(),
    area: z.enum(['tile', 'diamond_5', 'grid_3x3', 'row_col', 'global']).default('grid_3x3'),
    duration_f: z.number().int().default(9999),
    max_instances: z.number().int().default(1),
    overflow: z.enum(['replace_oldest', 'reject']).default('replace_oldest'),
    modifiers: z.array(ModifierSpecSchema).default([]),
  }),
  z.object({
    type: z.literal('summon'),
    pri: z.number().int().default(50),
    summon_id: z.string(),
    label: z.string(),
    faction: z.enum(['ally', 'enemy_targetable']),
    duration_f: z.number().int().default(9999),
    max_instances: z.number().int().default(1),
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
    interval_f: z.number().int().optional(),
    ticks: z.number().int().optional(),
    scales_with_regen: z.boolean().default(false),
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
  area: z.enum(['self', 'target_unit', 'tile', 'diamond_5', 'grid_3x3', 'row_col', 'all_enemy_tiles', 'global']).default('tile'),
  effects: z.array(EffectAtomSchema),
  requires: RequiresSchema,
  confidence: ConfidenceSchema,
});

export const ActionSpecSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(['normal', 'ult', 'ecb', 'passive', 'opening', 'switch', 'move']),
  input_lock_f: z.number().int().min(0).default(0),
  cancel_guard_f: z.number().int().min(0).default(0),
  cancel_mode: z
    .enum(['full_offhand', 'after_lock', 'move_interrupt', 'movement_switch_cancel'])
    .default('after_lock'),
  snapshot_mode: z.enum(['on_cast_tile', 'on_cast_unit', 'on_hit']).default('on_hit'),
  speed_scaling: z.enum(['fixed', 'atk_speed']).default('fixed'),
  energy_cost: z.number().default(0),
  energy_refund_base: z.number().optional(),
  reset_on_enter: z.boolean().default(true), // 専属は false (battle_init管理)
  uses_per_battle: z.number().int().optional(),
  events: z.array(ActionEventStepSchema).default([]),
  requires: RequiresSchema,
  notes: z.string().optional(),
});

// Event Bus リスナー（v0.3本格稼働）
export const ListenerSpecSchema = z.object({
  id: z.string(),
  on: z.enum([
    'BATTLE_INIT',
    'ON_ENTER',
    'ON_DEATH',
    'ON_REVIVE',
    'SKILL_CAST',
    'DAMAGE_DEALT',
    'CORE_DAMAGE_DEALT',
    'CORE_BROKEN',
    'MARK_APPLIED',
    'FIELD_REMOVED',
    'HP_CHANGED',
    'SHIELD_CHANGED',
  ]),
  filter: z.string().optional(),
  icd_f: z.number().int().default(0),
  emit: z.object({
    delay_f: z.number().int().default(0),
    action_id: z.string().optional(),
    modifier: ModifierSpecSchema.optional(),
  }),
  requires: RequiresSchema,
});

// 再構築パッチ（v0.3本格稼働）
export const ReconstructionPatchSchema = z.object({
  node_id: z.string(),
  name: z.string(),
  slot: z.string(), // 排他グループID
  patches: z.array(
    z.object({
      target_action: z.string().optional(),
      override: z.record(z.string(), z.unknown()).optional(),
      add_modifier: ModifierSpecSchema.optional(),
      add_listener: ListenerSpecSchema.optional(),
    })
  ),
});

// ==========================================
// 3. Convict Master Schema (data/master/convicts/*.yaml)
// ==========================================
export const ConvictProfileSchema = z
  .object({
    height_cm: z.number().nullable().optional(),
    gender: z.enum(['female', 'male', 'unknown', 'other']).optional(),
    birthplace: z.string().nullable().optional(),
    trait: z.string().nullable().optional(),
    faction: z.string().nullable().optional(),
    birthday: z.string().nullable().optional(),
  })
  .optional();

export const ConvictSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.object({
    raw: z.string(),
    prefix: z.string(), // MBCC / DIM / コラボ等
    number: z.string(),
  }),
  rarity: RaritySchema,
  tendency: TendencySchema,
  combat_tags: z.array(z.string()).default([]),
  profile: ConvictProfileSchema,
  base_stats_lv90: z
    .object({
      hp: z.number().optional(),
      atk: z.number().optional(),
      def: z.number().optional(),
      mdf: z.number().optional(),
      block: z.number().int().default(1),
      max_energy: z.number().default(30),
    })
    .optional(),
  ecb: z
    .object({
      name: z.string(),
      uses_per_battle: z.number().int().default(1),
      action_id: z.string().optional(),
      effects_by_level: z.record(z.string(), z.record(z.string(), z.number())).optional(),
    })
    .optional(),
  passives: z.array(ModifierSpecSchema).default([]),
  actions: z.array(ActionSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  reconstructions: z.array(ReconstructionPatchSchema).default([]),
});

// ==========================================
// 4. Stage Schema (data/stages/*.yaml)
// ==========================================
export const EnemyExposeEventSchema = z.object({
  clock: z.enum(['stage_f', 'enemy_active_f', 'hp_pct']),
  at_f: z.number().int().optional(),
  pct: z.number().optional(),
  fallback_f: z.number().int().optional(),
  count: z.number().int().min(1),
  note: z.string().optional(),
});

export const EnemyInstanceSchema = z.object({
  instance_id: z.string(),
  name: z.string(),
  classification: z.enum(['normal', 'elite', 'boss', 'summon']),
  size: GridSizeSchema,
  stat_grades: z
    .object({
      hp: StatGradeSchema.optional(),
      atk: StatGradeSchema.optional(),
      def: StatGradeSchema.optional(),
      mdf: StatGradeSchema.optional(),
    })
    .optional(),
  stats: z
    .object({
      hp: z.number().nullable().default(null),
      def: z.number().nullable().default(null),
      mdf: z.number().nullable().default(null),
    })
    .default({ hp: null, def: null, mdf: null }),
  spawn: z.object({
    pos: GridPosSchema,
    appear_f: z.number().int().min(0),
    targetable_f: z.number().int().min(0),
  }),
  core_spec: z.object({
    has_core: z.boolean(),
    initial_state: z.enum(['none', 'hidden', 'exposed', 'broken']),
    initial_cores: z.number().int().min(0).default(0),
    break_duration_f: z.number().int().default(150),
    expose_events: z.array(EnemyExposeEventSchema).default([]),
  }),
  path: z
    .array(
      z.object({
        f: z.number().int().min(0),
        pos: GridPosSchema,
      })
    )
    .default([]),
});

export const StageSchema = z.object({
  id: z.string(),
  name: z.string(),
  grid: z.object({
    cols: z.number().int().min(1),
    rows: z.number().int().min(1),
    blocked_tiles: z.array(GridPosSchema).default([]),
    spawn_tiles: z.array(GridPosSchema).default([]),
    chief_pos: GridPosSchema.optional(),
  }),
  time_limit_f: z.number().int().default(2250), // 150s = 2250F
  chief_enabled: z.boolean().default(true),
  stage_modifiers: z.array(ModifierSpecSchema).default([]),
  enemies: z.array(EnemyInstanceSchema),
});

// ==========================================
// 5. Roster & Chart Schema
// ==========================================
export const RosterEntrySchema = z.object({
  convict_id: z.string(),
  level: z.number().int().default(90),
  shackle: z.number().int().min(0).max(5).default(0),
  compliance: z.number().int().min(0).max(100).default(100),
  ecb_level: z.number().int().min(0).max(3).default(1),
  skills: z.tuple([z.number(), z.number(), z.number(), z.number()]).default([10, 10, 10, 10]),
  reconstructions: z.array(z.string()).default([]),
  crimebrands: z.array(z.string()).default([]),
  stat_override: z
    .object({
      atk: z.number().optional(),
      hp: z.number().optional(),
    })
    .optional(),
});

export const RosterFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  entries: z.array(RosterEntrySchema),
});

export const ChartCommandSchema = z.object({
  id: z.string(),
  input_f: z.number().int().min(0),
  sub_f: z.number().int().min(0).default(0),
  actor: z.string(), // convict_id または 'chief'
  action_id: z.string(), // 'move' / 'switch' / スキルID / 権能ID
  purpose: z.enum(['action', 'reposition', 'cancel']).default('action'),
  target_pos: GridPosSchema.optional(),
  target_unit: z.string().optional(),
  max_seq: z.number().int().min(1).optional(),
  override_hit_f: z.number().int().optional(),
  // 初〜中級者向けガイド用メタデータ
  phase: z.string().optional(),
  depends_on: z.array(z.string()).default([]),
  tier: z.enum(['core', 'optimize', 'frame_perfect']).default('core'),
  memo: z.string().optional(),
});

export const ChartFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  stage_id: z.string(),
  roster_id: z.string(),
  selected_buffs: z.array(z.string()).default([]),
  selected_modules: z.array(z.string()).default([]),
  initial_positions: z.record(z.string(), GridPosSchema),
  lint_config: z
    .object({
      min_global_input_gap_f: z.number().int().default(2), // エミュ遅延マージン
    })
    .default({ min_global_input_gap_f: 2 }),
  commands: z.array(ChartCommandSchema),
});

// ==========================================
// エンジン出力型（DamageBreakdown）
// ==========================================
export interface BucketEntryTrace {
  sourceUnitId: string;
  sourceType: 'convict' | 'ecb' | 'crimebrand' | 'stage' | 'module' | 'chief' | 'field';
  label: string;
  rawValue: number;
  status: 'active' | 'discarded_by_max' | 'inactive_condition';
  reason?: string;
  effectiveGainPct?: number;
}

export interface BucketTrace {
  bucketId: string;
  label: string;
  combine: 'sum' | 'mul' | 'max' | 'replace';
  effectiveValue: number;
  entries: BucketEntryTrace[];
}

export interface DamageBreakdown {
  absF: number;
  subF: number;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  baseMultiplier: number;
  totalEffectiveMultiplier: number;
  mode: 'multiplier_only' | 'estimated_damage';
  buckets: BucketTrace[];
}