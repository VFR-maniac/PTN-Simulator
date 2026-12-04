// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { z } from 'zod';
import {
  ActionSpecSchema,
  ListenerSpecSchema,
  LocalizedTextSchema,
  ModifierSpecSchema,
  RaritySchema,
} from './common.ts';

// 汎用刻印マスタ（data/master/crimebrands.yaml）
export const CrimebrandScopeSchema = z.enum(['self', 'team', 'other_allies']);

export const CrimebrandTriggerSchema = z.enum([
  'always',
  'battle_init',
  'on_enter',
  'on_cast',
  'on_ult',
  'on_core_break',
  'on_damage_dealt',
  'periodic',
]);

export const CrimebrandSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  rarity: RaritySchema.default('S'),
  set_size: z.number().int().min(1).max(3).default(3),
  slots: z.array(z.number().int().min(1).max(3)).default([1, 2, 3]),
  triggers: z.array(CrimebrandTriggerSchema).default(['always']),
  // サポーター／デバッファー向け刻印の既定適用範囲（未指定時は 'self' 扱い）
  scope: CrimebrandScopeSchema.optional(),
  // 編成内唯一効果フラグ（複数味方が同時装着しても二重加算しない、未指定時は false）
  unique_in_team: z.boolean().optional(),
  // 任意ロールタグ（energy / damage / debuff / support / core_break / summon / crit 等）
  role_tags: z.array(z.string().min(1)).optional(),
  modifiers: z.array(ModifierSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  notes: LocalizedTextSchema.optional(),
});

export const CrimebrandsFileSchema = z.object({
  crimebrands: z.array(CrimebrandSchema).default([]),
});

// 局長権能マスタ（data/master/chief_potestas.yaml）
export const ChiefPotestasSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  max_charges: z.number().int().min(1).default(3),
  cooldown_f: z.number().int().min(0).default(0),
  energy_cost: z.number().min(0).default(1),
  action: ActionSpecSchema,
  notes: LocalizedTextSchema.optional(),
});

export const ChiefPotestasFileSchema = z.object({
  potestas: z.array(ChiefPotestasSchema).default([]),
});

// モジュールマスタ（data/master/modules.yaml）
export const ModuleSpecSchema = z.object({
  id: z.string().min(1),
  name: LocalizedTextSchema,
  description: LocalizedTextSchema.optional(),
  category: z.string().default('stage_buff'),
  modifiers: z.array(ModifierSpecSchema).default([]),
  listeners: z.array(ListenerSpecSchema).default([]),
  notes: LocalizedTextSchema.optional(),
});

export const ModulesFileSchema = z.object({
  modules: z.array(ModuleSpecSchema).default([]),
});

export type CrimebrandScope = z.infer<typeof CrimebrandScopeSchema>;
export type CrimebrandTrigger = z.infer<typeof CrimebrandTriggerSchema>;
export type Crimebrand = z.infer<typeof CrimebrandSchema>;
export type CrimebrandsFile = z.infer<typeof CrimebrandsFileSchema>;
export type ChiefPotestas = z.infer<typeof ChiefPotestasSchema>;
export type ChiefPotestasFile = z.infer<typeof ChiefPotestasFileSchema>;
export type ModuleSpec = z.infer<typeof ModuleSpecSchema>;
export type ModulesFile = z.infer<typeof ModulesFileSchema>;
