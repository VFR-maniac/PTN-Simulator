// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { ActionSpec, ChartCommand, Tendency } from '../schema/index.ts';

export type TimeDisplayMode = 'remaining' | 'elapsed' | 'frame';
export type ResolutionMode = 1 | 2 | 3;
export type InspectorTab = 'log' | 'lint' | 'formula';
export type PlaybackSpeed = 0.25 | 0.5 | 1.0;
export type EvalMomentMode = 'auto' | 'hit_pri20' | 'frame_end';

export interface ClockDisplayParts {
  primary: string;
  secondary: string;
  isTimeStop: boolean;
}

export interface LogRow {
  id: string;
  abs_f: number;
  sub_f: number;
  priority: number;
  kind: 'command' | 'hit' | 'core_expose' | 'core_break_start' | 'core_break_end';
  actorId: string;
  actorName: string;
  actionId: string;
  actionLabel: string;
  targetLabel: string;
  memo?: string;
  phase?: string;
  tier?: ChartCommand['tier'];
  purpose?: ChartCommand['purpose'];
  isMove: boolean;
  isCancel: boolean;
  actionCategory?: ActionSpec['category'] | 'move';
  commandId?: string;
  detailBadge?: string;
}

export interface PhaseFlowCard {
  order: number;
  command: ChartCommand;
  actorName: string;
  tendency?: Tendency;
  actionLabel: string;
  targetLabel: string;
  dependencyLabels: string[];
  isCancel: boolean;
}

export interface PhaseFlowGroup {
  phase: string;
  cards: PhaseFlowCard[];
}

export interface TimelineBand {
  id: string;
  kind: 'core_expose' | 'core_break' | 'input_lock' | 'cancel_guard' | 'field' | 'buff';
  startF: number;
  endF: number;
  label: string;
  tooltip: string;
  sourceUnitId?: string;
}

export interface TimelinePin {
  id: string;
  abs_f: number;
  sub_f: number;
  kind: 'command' | 'hit_dmg' | 'hit_core' | 'hit_mark' | 'hit_buff' | 'hit_field' | 'cancel' | 'move' | 'appear' | 'targetable' | 'chief';
  label: string;
  tooltip: string;
  commandId?: string;
  sourceUnitId?: string;
}

export interface TimelineLane {
  id: string;
  unitId: string;
  kind: 'enemy' | 'chief' | 'ally';
  label: string;
  sublabel?: string;
  accentColor: string;
  bands: TimelineBand[];
  pins: TimelinePin[];
}

export interface DamageActionOption {
  casterId: string;
  casterName: string;
  actionId: string;
  actionName: string;
  label: string;
}

export interface FormulaTargetSelection {
  casterId: string;
  actionId: string;
  seq?: number;
  isAutoHit: boolean;
}

export interface UploadedYamlFile {
  name: string;
  content: string;
}
