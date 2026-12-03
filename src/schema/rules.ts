// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import { CombineRuleSchema, DefenseKindSchema } from './common.ts';

export const BucketRuleSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  combine: CombineRuleSchema,
  description: z.string().optional(),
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
});

export type BucketRule = z.infer<typeof BucketRuleSchema>;
export type TagImplication = z.infer<typeof TagImplicationSchema>;
export type RulesFile = z.infer<typeof RulesFileSchema>;
