// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { CombineRule, ModifierSourceType } from './common.ts';

export type BucketEntryStatus = 'active' | 'discarded_by_max' | 'inactive_condition';

export type DependencyKind =
  | 'mark'
  | 'core_break'
  | 'field'
  | 'buff'
  | 'last_ult'
  | 'passive_always';

export interface DependencyTrace {
  kind: DependencyKind;
  label: string;
  sourceUnitId: string;
  commandId?: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF?: number;
  effectSubF?: number;
  effectPriority?: number;
  seq?: number;
  stateKey?: string;
  detail?: string;
}

export interface BucketEntryTrace {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  label: string;
  rawValue: number;
  status: BucketEntryStatus;
  reason?: string;
  effectiveGainPct?: number;
  dependencies?: DependencyTrace[];
  conditionExpr?: string;
  modifierId?: string;
}

export interface BucketTrace {
  bucketId: string;
  label: string;
  combine: CombineRule;
  effectiveValue: number;
  entries: BucketEntryTrace[];
}

export interface DamageBreakdown {
  absF: number;
  subF: number;
  evalMaxPriority?: number;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  baseMultiplier: number;
  totalEffectiveMultiplier: number;
  mode: 'multiplier_only' | 'estimated_damage';
  buckets: BucketTrace[];
}
