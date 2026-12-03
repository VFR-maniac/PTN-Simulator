// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ActionSpecSchema,
  ListenerSpecSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  RaritySchema,
  ReconstructionPatchSchema,
  TendencySchema,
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

export const ConvictEcbSchema = z
  .object({
    name: LocalizedTextSchema,
    uses_per_battle: z.number().int().min(0).default(1),
    action_id: z.string().min(1).optional(),
    effects_by_level: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  })
  .optional();

export const ConvictSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  code: z.object({
    raw: z.string().min(1),
    prefix: z.string().min(1), // MBCC / DIM / コラボ番号体系など
    number: z.string().min(1),
  }),
  rarity: RaritySchema,
  tendency: TendencySchema,
  combat_tags: z.array(z.string().min(1)).default([]),
  profile: ConvictProfileSchema,
  base_stats_lv90: ConvictBaseStatsSchema,
  ecb: ConvictEcbSchema,
  passives: z.array(ModifierSpecSchema).default([]),
  actions: z.array(ActionSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  reconstructions: z.array(ReconstructionPatchSchema).default([]),
});

export type ConvictProfile = z.infer<typeof ConvictProfileSchema>;
export type ConvictBaseStats = z.infer<typeof ConvictBaseStatsSchema>;
export type ConvictEcb = z.infer<typeof ConvictEcbSchema>;
export type Convict = z.infer<typeof ConvictSchema>;
