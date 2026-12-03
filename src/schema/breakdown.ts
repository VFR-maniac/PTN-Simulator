// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { CombineRule, ModifierSourceType } from './common.ts';

export type BucketEntryStatus = 'active' | 'discarded_by_max' | 'inactive_condition';

export interface BucketEntryTrace {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  label: string;
  rawValue: number;
  status: BucketEntryStatus;
  reason?: string;
  effectiveGainPct?: number;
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
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  baseMultiplier: number;
  totalEffectiveMultiplier: number;
  mode: 'multiplier_only' | 'estimated_damage';
  buckets: BucketTrace[];
}
