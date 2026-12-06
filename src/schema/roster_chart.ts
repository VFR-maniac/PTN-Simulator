// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import { GridPosSchema, LocalizedTextSchema } from './common.ts';

export const RosterReforgeStageSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

export const RosterReforgeJumpStageSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

// 編成側・汎用再構築（Reforge）設定（stage: 0 または未指定時は再構築 OFF・既存 YAML 100% 互換）
// 到達段階までの深化・ジャンプは既定で全開放とし、未開放のノードのみ disabled_* 配列で個別除外する。
export const RosterReforgeConfigSchema = z.object({
  stage: RosterReforgeStageSchema.default(0),
  jump_unlocked: z.boolean().optional(),
  jump_stages: z.array(RosterReforgeJumpStageSchema).optional(),
  disabled_stat_node_ids: z.array(z.string().min(1)).optional(),
  disabled_jump_stages: z.array(RosterReforgeJumpStageSchema).optional(),
  selected_anchor_ids: z.array(z.string().min(1)).default([]),
  selected_ex_anchor_ids: z.array(z.string().min(1)).optional(),
});

export const RosterEntrySchema = z.object({
  convict_id: z.string().min(1),
  // 在庫プール識別子（未指定または 'self' = 自前局長、'assist:<unitId>' 等 = 他局長の助戦枠）
  owner_id: z.string().min(1).optional(),
  level: z.number().int().min(1).max(90).default(90),
  // コンビクト充溢（眼目の鍵 0..3）：Lv90 到達時のみ有効。白値ではなく緑値（ATK%/HP%/DEF%/MDF% 乗区）へ 0/+3%/+6%/+10% 加算
  overflow_level: z.number().int().min(0).max(3).optional(),
  // 服従度選択値（%）。省略時は対象コンビクトの最大値（通常 100、ヘラ 200）として解決
  compliance_pct: z.number().int().min(0).max(200).optional(),
  // 後方互換フィールド：旧形式の白値基礎 ATK 直接加算（compliance_pct 未指定時のみフォールバック適用）
  compliance_atk_bonus: z.number().min(0).max(200).optional(),
  compliance_atk: z.number().min(0).max(200).optional(),
  // 再構築深化による白値基礎 ATK 加算（既定 0、例：曜 +40 等の受け皿）
  reforge_atk_bonus: z.number().min(0).max(300).optional(),
  shackle: z.number().int().min(0).max(5).default(0),
  // 後方互換フィールド：旧服従度パーセント値（新規書き出しでは compliance_pct を出力）
  compliance: z.number().int().min(0).max(200).optional(),
  ecb_level: z.number().int().min(0).max(3).default(1),
  skills: z
    .tuple([
      z.number().int().min(1).max(10),
      z.number().int().min(1).max(10),
      z.number().int().min(1).max(10),
      z.number().int().min(1).max(10),
    ])
    .default([10, 10, 10, 10]),
  reconstructions: z.array(z.string().min(1)).default([]),
  // 汎用再構築（Reforge）編成設定（段階 0..4・ジャンプ解放・選択アンカー ID 群）
  reforge: RosterReforgeConfigSchema.optional(),
  crimebrands: z.array(z.string().min(1)).default([]),
  stat_override: z
    .object({
      atk: z.number().optional(),
      hp: z.number().optional(),
    })
    .optional(),
});

export const RosterFileSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  // 編成が装備している局長権能 ID（1 戦闘につき 1 種類・未指定時はマスタ先頭を既定選択）
  chief_potestas: z.string().min(1).optional(),
  entries: z.array(RosterEntrySchema).min(1),
});

export const ChartCommandSchema = z.object({
  id: z.string().min(1),
  input_f: z.number().int().min(0),
  sub_f: z.number().int().min(0).default(0),
  actor: z.string().min(1), // convict_id または 'chief'
  // 任意：移動可能な味方召喚物（例: ガオ【七星】）を対象とする移動コマンドの summon_id
  summon_id: z.string().min(1).optional(),
  action_id: z.string().min(1), // 'move' / コンビクトaction_id / 局長権能id
  purpose: z.enum(['action', 'reposition', 'cancel']).default('action'),
  target_pos: GridPosSchema.optional(),
  target_unit: z.string().min(1).optional(),
  max_seq: z.number().int().min(1).optional(),
  override_hit_f: z.number().int().min(0).optional(),
  // 局長権能『限界突破』発動時の任意消費局長 EG（1..10、未指定時は既定 3）
  potestas_spend_eg: z.number().int().min(1).max(10).optional(),
  // タイムライン構造化・ガイド表示用メタデータ
  phase: LocalizedTextSchema.optional(),
  depends_on: z.array(z.string().min(1)).default([]),
  tier: z.enum(['core', 'optimize', 'frame_perfect']).default('core'),
  memo: LocalizedTextSchema.optional(),
});

export const ChartLintConfigSchema = z.object({
  // 全キャラ通算での最小操作間隔（エミュレータ遅延マージン、既定 2F）
  min_global_input_gap_f: z.number().int().min(0).default(2),
});

export const AutoAttackModeSchema = z.enum(['off', 'on']);

export const ChartFileSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  stage_id: z.string().min(1),
  roster_id: z.string().min(1),
  // 任意：1 ファイル完全再現用のインライン編成スナップショット（未指定時は dataset.rosters[roster_id] を参照）
  roster: RosterFileSchema.optional(),
  // 任意：15fps 自動通常攻撃・モーションサイクル・移動キャンセル（AC）エンジンのオプトイン切替（既定 'off' で既存完全非破壊）
  auto_attack_mode: AutoAttackModeSchema.optional(),
  selected_buffs: z.array(z.string().min(1)).default([]),
  selected_modules: z.array(z.string().min(1)).default([]),
  initial_positions: z.record(z.string(), GridPosSchema),
  lint_config: ChartLintConfigSchema.default({ min_global_input_gap_f: 2 }),
  // 任意シミュレーション終端フレーム（未指定時は stage.time_limit_f）
  duration_f: z.number().int().min(1).optional(),
  // HP 未解析でも実戦の撃破退場・湧き早めを検証するための絶対フレーム宣言（任意）
  enemy_defeats: z.record(z.string().min(1), z.number().int().min(0)).optional(),
  // 任意：敵撃破時の撃破者ユニット ID 明示（未指定時は直前の最終ダメージ付与者を自動帰属）
  enemy_defeat_killers: z.record(z.string().min(1), z.string().min(1)).optional(),
  wave_clears: z.record(z.string().min(1), z.number().int().min(0)).optional(),
  commands: z.array(ChartCommandSchema),
});

export type RosterReforgeStage = z.infer<typeof RosterReforgeStageSchema>;
export type RosterReforgeConfig = z.infer<typeof RosterReforgeConfigSchema>;
export type RosterEntry = z.infer<typeof RosterEntrySchema>;
export type RosterFile = z.infer<typeof RosterFileSchema>;
export type ChartCommand = z.infer<typeof ChartCommandSchema>;
export type ChartLintConfig = z.infer<typeof ChartLintConfigSchema>;
export type AutoAttackMode = z.infer<typeof AutoAttackModeSchema>;
export type ChartFile = z.infer<typeof ChartFileSchema>;

export const SELF_ROSTER_OWNER_ID = 'self';

/**
 * 移動主体（味方コンビクト本体または味方召喚物）を一意識別するキーを返す純粋ヘルパ。
 * 本体（例: 'owo'）と召喚物（例: 'summon:owo:qixing'）を厳密分離し、
 * 本体⇔召喚物間の不可分 2 者スワップや座標追跡・1F 能動重複検知を一貫処理する。
 */
export function getCommandMoverKey(
  command: Pick<ChartCommand, 'actor' | 'summon_id'>
): string {
  return command.summon_id ? `summon:${command.actor}:${command.summon_id}` : command.actor;
}

// 編成エントリの在庫プール識別子を解決する単一純粋ヘルパ（未指定・空白・'self' は自前プール扱い）
export function resolveRosterUnitOwnerId(
  unit: { owner_id?: string } | null | undefined
): string {
  const raw = unit?.owner_id?.trim();
  return raw && raw.length > 0 ? raw : SELF_ROSTER_OWNER_ID;
}

// 編成エントリが他局長の助戦（アシスト）枠に属するかを判定する単一純粋ヘルパ
export function isAssistRosterUnit(
  unit: { owner_id?: string } | null | undefined
): boolean {
  return resolveRosterUnitOwnerId(unit) !== SELF_ROSTER_OWNER_ID;
}

// チャートがインライン roster スナップショットを同梱していればそれを優先し、
// 未同梱時は dataset.rosters[chart.roster_id] へフォールバックする単一純粋ヘルパ
export function resolveChartRoster(
  dataset: {
    charts: Readonly<Record<string, ChartFile>>;
    rosters: Readonly<Record<string, RosterFile>>;
  },
  chartOrId: ChartFile | string | undefined | null,
  fallbackRosterId?: string
): RosterFile | undefined {
  const chart =
    typeof chartOrId === 'string'
      ? dataset.charts[chartOrId]
      : chartOrId ?? undefined;
  if (chart?.roster) {
    return chart.roster;
  }
  const rosterId = chart?.roster_id ?? fallbackRosterId;
  return rosterId ? dataset.rosters[rosterId] : undefined;
}
