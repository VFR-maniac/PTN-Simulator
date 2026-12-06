// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ConcreteAreaSpecSchema,
  FootprintDimsSchema,
  GridPosSchema,
  GridSizeSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  PendingVerificationListSchema,
  StatGradeSchema,
  type ConcreteAreaSpec,
  type FootprintDims,
  type GridPos,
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
  // エリート敵判定の明示オーバーライド（未指定時は classification === 'elite' を使用）
  is_elite: z.boolean().optional(),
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

// 盤面タイルの通行属性（未指定マスは既定 'normal'）
// - 'normal': 敵味方ともに配置・侵入可
// - 'blocked': 完全侵入不可（岩・柱・壁など。敵味方ともに配置・侵入不可）
// - 'ally_blocked': 味方侵入不可（敵湧き口・穴・敵専用レーンなど。味方は配置・移動不可、敵は配置・通過可）
export const BoardTileTypeSchema = z.enum(['normal', 'blocked', 'ally_blocked']);
export type BoardTileType = z.infer<typeof BoardTileTypeSchema>;

export const StageGridSchema = z
  .object({
    cols: z.number().int().min(1),
    rows: z.number().int().min(1),
    blocked_tiles: z.array(GridPosSchema).default([]),
    ally_blocked_tiles: z.array(GridPosSchema).default([]),
    spawn_tiles: z.array(GridPosSchema).default([]),
    chief_pos: GridPosSchema.optional(),
  })
  .superRefine((grid, ctx) => {
    const { cols, rows } = grid;
    const isInBounds = (pos: GridPos): boolean =>
      pos.x >= 0 && pos.x < cols && pos.y >= 0 && pos.y < rows;

    const seenBlocked = new Set<string>();
    grid.blocked_tiles.forEach((pos, idx) => {
      if (!isInBounds(pos)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocked_tiles', idx],
          message: `Tile (${pos.x}, ${pos.y}) is outside ${cols}x${rows} grid`,
        });
      }
      const key = `${pos.x},${pos.y}`;
      if (seenBlocked.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocked_tiles', idx],
          message: `Duplicate tile (${pos.x}, ${pos.y}) in blocked_tiles`,
        });
      } else {
        seenBlocked.add(key);
      }
    });

    const seenAllyBlocked = new Set<string>();
    grid.ally_blocked_tiles.forEach((pos, idx) => {
      if (!isInBounds(pos)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ally_blocked_tiles', idx],
          message: `Tile (${pos.x}, ${pos.y}) is outside ${cols}x${rows} grid`,
        });
      }
      const key = `${pos.x},${pos.y}`;
      if (seenBlocked.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ally_blocked_tiles', idx],
          message: `Conflicting tile (${pos.x}, ${pos.y}): listed in both blocked_tiles and ally_blocked_tiles`,
        });
      } else if (seenAllyBlocked.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ally_blocked_tiles', idx],
          message: `Duplicate tile (${pos.x}, ${pos.y}) in ally_blocked_tiles`,
        });
      } else {
        seenAllyBlocked.add(key);
      }
    });

    grid.spawn_tiles.forEach((pos, idx) => {
      if (!isInBounds(pos)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['spawn_tiles', idx],
          message: `Spawn tile (${pos.x}, ${pos.y}) is outside ${cols}x${rows} grid`,
        });
      }
    });

    if (grid.chief_pos && !isInBounds(grid.chief_pos)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['chief_pos'],
        message: `Chief position (${grid.chief_pos.x}, ${grid.chief_pos.y}) is outside ${cols}x${rows} grid`,
      });
    }
  });

// 移動範囲制限の基準点（既定 'unit': 移動元ユニットの現在マスを (0,0) とする相対範囲 / 'board': 盤面絶対座標範囲）
export const MoveRestrictionAnchorSchema = z.enum(['unit', 'board']);
export type MoveRestrictionAnchor = z.infer<typeof MoveRestrictionAnchorSchema>;

// ステージ効果による移動回数回復イベントトリガー種別
export const StageMoveRecoveryTriggerSchema = z.enum([
  'at_frame',
  'periodic',
  'on_wave_start',
  'on_core_break',
  'on_enemy_defeat',
]);
export type StageMoveRecoveryTrigger = z.infer<typeof StageMoveRecoveryTriggerSchema>;

// ステージ効果による移動回数回復定義（固定フレーム・周期・Wave 開始・破核・撃破連動）
export const StageMoveRecoveryEventSchema = z
  .object({
    id: z.string().min(1),
    label: LocalizedTextSchema.optional(),
    trigger: StageMoveRecoveryTriggerSchema,
    amount: z.number().int().min(1),
    allow_move_overflow: z.boolean().default(false),
    at_f: z.number().int().min(0).optional(),
    interval_f: z.number().int().min(1).optional(),
    start_f: z.number().int().min(0).optional(),
    wave_id: z.string().min(1).optional(),
    delay_f: z.number().int().min(0).default(0),
    cooldown_f: z.number().int().min(0).default(0),
    max_triggers: z.number().int().min(1).optional(),
    requires_stage_buff_id: z.string().min(1).optional(),
  })
  .superRefine((ev, ctx) => {
    if (ev.trigger === 'at_frame' && ev.at_f === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['at_f'],
        message: "Stage move recovery trigger 'at_frame' requires 'at_f'.",
      });
    }
    if (ev.trigger === 'periodic' && ev.interval_f === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['interval_f'],
        message: "Stage move recovery trigger 'periodic' requires 'interval_f'.",
      });
    }
  });
export type StageMoveRecoveryEvent = z.infer<typeof StageMoveRecoveryEventSchema>;

export const StageSchema = z
  .object({
    id: z.string().min(1),
    name: LocalizedTextSchema,
    description: LocalizedTextSchema.optional(),
    grid: StageGridSchema,
    time_limit_f: z.number().int().min(1).default(2250), // 既定 150s = 2250F
    chief_enabled: z.boolean().default(true),
    initial_chief_energy: z.number().min(0).optional(),
    // 移動回数上限（未指定時は無制限。暗域: 35 / 暗影: 50 等）
    move_limit: z.number().int().min(0).optional(),
    // 開幕初期移動回数（未指定時は move_limit と同値。move_limit 指定時は move_limit 以下を強制）
    initial_moves: z.number().int().min(0).optional(),
    // 汎用レンジ（ConcreteAreaSpec）による移動範囲制限（未指定時は制限なし）
    move_restriction: ConcreteAreaSpecSchema.optional(),
    // 移動範囲制限の基準点（既定 'unit': 移動元キャラ現在マス起点 / 'board': 盤面固定）
    move_restriction_anchor: MoveRestrictionAnchorSchema.optional(),
    // ステージ効果による移動回数回復イベント（任意）
    move_recovery_events: z.array(StageMoveRecoveryEventSchema).optional(),
    waves: z.array(StageWaveSchema).optional(),
    stage_modifiers: z.array(ModifierSpecSchema).default([]),
    enemies: z.array(EnemyInstanceSchema),
    pending_verifications: PendingVerificationListSchema.optional(),
  })
  .superRefine((stage, ctx) => {
    if (
      stage.move_limit !== undefined &&
      stage.initial_moves !== undefined &&
      stage.initial_moves > stage.move_limit
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['initial_moves'],
        message: `initial_moves (${stage.initial_moves}) cannot exceed move_limit (${stage.move_limit})`,
      });
    }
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

// 単一ソース: 座標 (x, y) がステージ盤面内の有効整数マスかを判定する
export function isStageTileInBounds(
  stage: Pick<Stage, 'grid'>,
  x: number,
  y: number
): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < stage.grid.cols &&
    y >= 0 &&
    y < stage.grid.rows
  );
}

// 単一ソース: ステージ盤面上の座標 (x, y) のタイル属性（'normal' | 'blocked' | 'ally_blocked'）を返す
// 既存ステージやテスト用の部分オブジェクトで ally_blocked_tiles が省略された場合も安全に 'normal' 扱いとする
export function getBoardTileType(
  stage: Pick<Stage, 'grid'>,
  x: number,
  y: number
): BoardTileType {
  const blocked = stage.grid.blocked_tiles ?? [];
  if (blocked.some((t) => t.x === x && t.y === y)) {
    return 'blocked';
  }
  const allyBlocked = stage.grid.ally_blocked_tiles ?? [];
  if (allyBlocked.some((t) => t.x === x && t.y === y)) {
    return 'ally_blocked';
  }
  return 'normal';
}

// 単一ソース: 味方ユニットが座標 (x, y) に配置・侵入可能か判定する（'normal' のみ可）
export function canAllyOccupyTile(
  stage: Pick<Stage, 'grid'>,
  x: number,
  y: number
): boolean {
  if (!isStageTileInBounds(stage, x, y)) {
    return false;
  }
  return getBoardTileType(stage, x, y) === 'normal';
}

// 単一ソース: ステージの初期移動回数を安全に解決する（move_limit 未指定時は null＝無制限、上限超過時はクランプ）
export function resolveStageInitialMoves(
  stage: Pick<Stage, 'move_limit' | 'initial_moves'>
): number | null {
  if (stage.move_limit === undefined) {
    return null;
  }
  const maxMoves = Math.max(0, Math.floor(stage.move_limit));
  if (stage.initial_moves === undefined) {
    return maxMoves;
  }
  return Math.max(0, Math.min(maxMoves, Math.floor(stage.initial_moves)));
}

// 単一ソース: ステージの移動範囲制限基準点を解決する（未指定時は 'unit'）
export function resolveStageMoveRestrictionAnchor(
  stage: Pick<Stage, 'move_restriction_anchor'>
): MoveRestrictionAnchor {
  return stage.move_restriction_anchor ?? 'unit';
}

export type StageMoveRestrictionSpec = {
  area: ConcreteAreaSpec;
  anchor: MoveRestrictionAnchor;
};

// 単一ソース: ステージの移動範囲制限設定を解決する（未設定時は null）
export function resolveStageMoveRestriction(
  stage: Pick<Stage, 'move_restriction' | 'move_restriction_anchor'>
): StageMoveRestrictionSpec | null {
  if (!stage.move_restriction) {
    return null;
  }
  return {
    area: stage.move_restriction,
    anchor: resolveStageMoveRestrictionAnchor(stage),
  };
}

// 単一ソース: 敵ユニットが座標 (x, y) に出現・占有・通過可能か判定する
// 'ally_blocked'（敵湧き口・穴・敵専用レーン）は敵にとって侵入可能、'blocked'（岩・壁）のみ不可
export function canEnemyOccupyTile(
  stage: Pick<Stage, 'grid'>,
  x: number,
  y: number
): boolean {
  if (!isStageTileInBounds(stage, x, y)) {
    return false;
  }
  return getBoardTileType(stage, x, y) !== 'blocked';
}
