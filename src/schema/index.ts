// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

export * from './common.ts';
export * from './rules.ts';
export * from './convict.ts';
export * from './master.ts';
export * from './stage.ts';
export * from './roster_chart.ts';
export * from './breakdown.ts';

import type { RulesFile } from './rules.ts';
import type { Convict, ReforgeExAnchorSpec } from './convict.ts';
import type { ChiefPotestas, Crimebrand, ModuleSpec } from './master.ts';
import type { Stage } from './stage.ts';
import type { ChartFile, RosterFile } from './roster_chart.ts';

export interface GameDataset {
  rules: RulesFile;
  convicts: Record<string, Convict>;
  crimebrands: Record<string, Crimebrand>;
  chiefPotestas: Record<string, ChiefPotestas>;
  modules: Record<string, ModuleSpec>;
  reforgeExAnchors?: Record<string, ReforgeExAnchorSpec>;
  stages: Record<string, Stage>;
  rosters: Record<string, RosterFile>;
  charts: Record<string, ChartFile>;
}
