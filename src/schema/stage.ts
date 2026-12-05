// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  FootprintDimsSchema,
  GridPosSchema,
  GridSizeSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  PendingVerificationListSchema,
  StatGradeSchema,
  type FootprintDims,
  type GridSize,
} from './common.ts';

export const EnemyExposeEventSchema = z.object({
  clock: z.enum(['stage_f', 'enemy_active_f', 'hp_pct']),
  at_f: z.number().int().min(0).optional(),
  pct: z.number().min(0).max(100).optional(),
  fallback_f: z.number().int().min(0).optional(),
  count: z.number().int().min(1),
  note: LocalizedTextSchema.optional(),
});

// コア所持属性 (has_core) と動的初期状態 (initial_state) の整合性をスキーマ段階でも保証する
export const EnemyCoreSpecSchema = z
  .object({
    has_core: z.boolean(),
    initial_state: z.enum(['none', 'hidden', 'exposed', 'broken']),
    initial_cores: z.number().int().min(0).default(0),
    break_duration_f: z.number().int().min(0).default(150),
    expose_events: z.array(EnemyExposeEventSchema).default([]),
  })
  .superRefine((spec, ctx) => {
    if (!spec.has_core) {
      if (spec.initial_state !== 'none') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['initial_state'],
          message: `has_core is false, so initial_state must be 'none' (received '${spec.initial_state}')`,
        });
      }
      if (spec.initial_cores > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['initial_cores'],
          message: `has_core is false, so initial_cores must be 0 (received ${spec.initial_cores})`,
        });
      }
      if (spec.expose_events.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['expose_events'],
          message: 'has_core is false, so expose_events must be empty',
        });
      }
    } else if (spec.initial_state === 'none') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['initial_state'],
        message: "has_core is true, so initial_state cannot be 'none'",
      });
    }
  });

export const StageWaveSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema.optional(),
  order: z.number().int().min(1),
  initial_delay_f: z.number().int().min(0).optional(),
  timeout_f: z.number().int().min(0).nullable().optional(),
  next_wave_delay_f: z.number().int().min(0).optional(),
});

export const EnemyInstanceSchema = z.object({
  instance_id: z.string().min(1),
  name: LocalizedTextSchema,
  classification: z.enum(['normal', 'elite', 'boss', 'summon']),
  size: GridSizeSchema,
  // 任意フットプリント寸法（指定時は size より優先して占有マス WxH を決定）
  footprint: FootprintDimsSchema.optional(),
  // 巨大ボス等のダメージ判定マス上へ味方の初期配置・移動・スワップを許可するか（既定 false）
  allow_ally_overlap: z.boolean().default(false),
  // 所属 Wave ID（指定時、appear_f / targetable_f / path[*].f / expose_events[*] は所属 Wave 実開始フレームからの相対Fとして解釈）
  wave_id: z.string().min(1).optional(),
  stat_grades: z
    .object({
      hp: StatGradeSchema.optional(),
      atk: StatGradeSchema.optional(),
      def: StatGradeSchema.optional(),
      mdf: StatGradeSchema.optional(),
    })
    .optional(),
  // 未解析の防御値・HP は null を正常値として許容（倍率モードへフォールバック）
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
    despawn_f: z.number().int().min(0).optional(),
  }),
  core_spec: EnemyCoreSpecSchema,
  path: z
    .array(
      z.object({
        f: z.number().int().min(0),
        pos: GridPosSchema,
      })
    )
    .default([]),
  notes: LocalizedTextSchema.optional(),
});

export const StageGridSchema = z.object({
  cols: z.number().int().min(1),
  rows: z.number().int().min(1),
  blocked_tiles: z.array(GridPosSchema).default([]),
  spawn_tiles: z.array(GridPosSchema).default([]),
  chief_pos: GridPosSchema.optional(),
});

export const StageSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  grid: StageGridSchema,
  time_limit_f: z.number().int().min(1).default(2250), // 既定 150s = 2250F
  chief_enabled: z.boolean().default(true),
  initial_chief_energy: z.number().min(0).optional(),
  waves: z.array(StageWaveSchema).optional(),
  stage_modifiers: z.array(ModifierSpecSchema).default([]),
  enemies: z.array(EnemyInstanceSchema),
  pending_verifications: PendingVerificationListSchema.optional(),
});

export type StageWave = z.infer<typeof StageWaveSchema>;
export type EnemyExposeEvent = z.infer<typeof EnemyExposeEventSchema>;
export type EnemyCoreSpec = z.infer<typeof EnemyCoreSpecSchema>;
export type EnemyInstance = z.infer<typeof EnemyInstanceSchema>;
export type StageGrid = z.infer<typeof StageGridSchema>;
export type Stage = z.infer<typeof StageSchema>;

// 敵の占有フットプリント寸法 (w, h) を決定論的に解決する純粋ヘルパ（footprint 明示時は優先）
export function resolveEnemyFootprintDims(enemy: {
  size?: GridSize;
  footprint?: FootprintDims;
}): FootprintDims {
  if (enemy.footprint) {
    return {
      w: Math.max(1, Math.floor(enemy.footprint.w)),
      h: Math.max(1, Math.floor(enemy.footprint.h)),
    };
  }
  const [wStr, hStr] = (enemy.size ?? '1x1').split('x');
  return {
    w: Math.max(1, Number(wStr) || 1),
    h: Math.max(1, Number(hStr) || 1),
  };
}
