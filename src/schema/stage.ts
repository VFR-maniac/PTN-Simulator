// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  GridPosSchema,
  GridSizeSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  StatGradeSchema,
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
  waves: z.array(StageWaveSchema).optional(),
  stage_modifiers: z.array(ModifierSpecSchema).default([]),
  enemies: z.array(EnemyInstanceSchema),
});

export type StageWave = z.infer<typeof StageWaveSchema>;
export type EnemyExposeEvent = z.infer<typeof EnemyExposeEventSchema>;
export type EnemyCoreSpec = z.infer<typeof EnemyCoreSpecSchema>;
export type EnemyInstance = z.infer<typeof EnemyInstanceSchema>;
export type StageGrid = z.infer<typeof StageGridSchema>;
export type Stage = z.infer<typeof StageSchema>;
