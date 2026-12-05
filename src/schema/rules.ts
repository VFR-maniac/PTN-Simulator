// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  CombineRuleSchema,
  DefenseKindSchema,
  LocalizedTextSchema,
  PendingVerificationListSchema,
  PeriodicDotSpecSchema,
} from './common.ts';

export const BucketRuleSchema = z.object({
  id: z.string().min(1),
  label: LocalizedTextSchema,
  combine: CombineRuleSchema,
  // false の場合は effectiveMultiplier へ乗算せず、DamageStatContext の攻防ステータス減算項のみへ接続する（未指定時 true）
  applies_to_multiplier: z.boolean().optional(),
  // 数値表示単位（pct = %、flat = 固定値ポイント、未指定時 'pct'）
  value_unit: z.enum(['pct', 'flat']).optional(),
  description: LocalizedTextSchema.optional(),
});

export const TagImplicationSchema = z.object({
  tag: z.string().min(1),
  implies: z.array(z.string().min(1)),
  default_defense_kind: DefenseKindSchema.optional(),
});

export const RulesFileSchema = z.object({
  fps: z.number().int().min(1).default(15),
  buckets: z.array(BucketRuleSchema).min(1),
  tag_implications: z.array(TagImplicationSchema).default([]),
  // 任意マーク表示名辞書（YAML だけで新規マークの多言語表示名を追加可能にする受け皿）
  mark_labels: z.record(z.string().min(1), LocalizedTextSchema).optional(),
  // ルール共通の汎用周期 DoT 定義（特定コンビクトに紐付かない共通状態異常 DoT 用の受け皿）
  periodic_dots: z.array(PeriodicDotSpecSchema).optional(),
  pending_verifications: PendingVerificationListSchema.optional(),
});

export type BucketRule = z.infer<typeof BucketRuleSchema>;
export type TagImplication = z.infer<typeof TagImplicationSchema>;
export type RulesFile = z.infer<typeof RulesFileSchema>;
