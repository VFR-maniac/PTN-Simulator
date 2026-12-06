// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { Locale } from '../i18n/index.ts';
import {
  ChartFileSchema,
  ChiefPotestasFileSchema,
  ConvictSchema,
  CrimebrandsFileSchema,
  ModulesFileSchema,
  ReforgeExAnchorsFileSchema,
  RosterFileSchema,
  RulesFileSchema,
  StageSchema,
  type ChartFile,
  type ChiefPotestas,
  type Convict,
  type Crimebrand,
  type GameDataset,
  type ModuleSpec,
  type ReforgeExAnchorSpec,
  type RosterFile,
  type RulesFile,
  type Stage,
} from '../schema/index.ts';
import {
  parseAndValidateYaml,
  validateDatasetIntegrity,
  type DatasetSourceMap,
  type SafetyResult,
  type SafetyValidationIssue,
} from '../safety/safety_guard.ts';

export interface LoadDatasetOptions {
  maxBytes?: number;
  locale?: Locale;
}

function normalizeDataPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function loadDatasetFromRawFiles(
  rawFiles: Readonly<Record<string, string>>,
  options: LoadDatasetOptions = {}
): SafetyResult<GameDataset> {
  const issues: SafetyValidationIssue[] = [];

  let rules: RulesFile | undefined;
  const convicts: Record<string, Convict> = {};
  const crimebrands: Record<string, Crimebrand> = {};
  const chiefPotestas: Record<string, ChiefPotestas> = {};
  const modules: Record<string, ModuleSpec> = {};
  const reforgeExAnchors: Record<string, ReforgeExAnchorSpec> = {};
  const stages: Record<string, Stage> = {};
  const rosters: Record<string, RosterFile> = {};
  const charts: Record<string, ChartFile> = {};

  const sources: DatasetSourceMap = {
    convicts: {},
    stages: {},
    rosters: {},
    charts: {},
  };

  const sortedEntries = Object.entries(rawFiles)
    .map(([key, content]) => [normalizeDataPath(key), content] as const)
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [path, rawYaml] of sortedEntries) {
    if (path === 'data/rules/rules.yaml') {
      sources.rules = path;
      const res = parseAndValidateYaml(rawYaml, RulesFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else {
        rules = res.data;
      }
      continue;
    }

    if (path.startsWith('data/master/convicts/') && path.endsWith('.yaml')) {
      const res = parseAndValidateYaml(rawYaml, ConvictSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else if (convicts[res.data.id]) {
        issues.push({
          code: 'DUPLICATE_ID',
          source: path,
          path: 'id',
          message: `Duplicate convict id '${res.data.id}'.`,
        });
      } else {
        convicts[res.data.id] = res.data;
        if (sources.convicts) {
          sources.convicts[res.data.id] = path;
        }
      }
      continue;
    }

    if (path === 'data/master/crimebrands.yaml') {
      sources.crimebrands = path;
      const res = parseAndValidateYaml(rawYaml, CrimebrandsFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else {
        for (const cb of res.data.crimebrands) {
          if (crimebrands[cb.id]) {
            issues.push({
              code: 'DUPLICATE_ID',
              source: path,
              path: `crimebrands[${cb.id}].id`,
              message: `Duplicate crimebrand id '${cb.id}'.`,
            });
          } else {
            crimebrands[cb.id] = cb;
          }
        }
      }
      continue;
    }

    if (path === 'data/master/chief_potestas.yaml') {
      sources.chiefPotestas = path;
      const res = parseAndValidateYaml(rawYaml, ChiefPotestasFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else {
        for (const pot of res.data.potestas) {
          if (chiefPotestas[pot.id]) {
            issues.push({
              code: 'DUPLICATE_ID',
              source: path,
              path: `potestas[${pot.id}].id`,
              message: `Duplicate chief potestas id '${pot.id}'.`,
            });
          } else {
            chiefPotestas[pot.id] = pot;
          }
        }
      }
      continue;
    }

    if (path === 'data/master/modules.yaml') {
      sources.modules = path;
      const res = parseAndValidateYaml(rawYaml, ModulesFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else {
        for (const mod of res.data.modules) {
          if (modules[mod.id]) {
            issues.push({
              code: 'DUPLICATE_ID',
              source: path,
              path: `modules[${mod.id}].id`,
              message: `Duplicate module id '${mod.id}'.`,
            });
          } else {
            modules[mod.id] = mod;
          }
        }
      }
      continue;
    }

    if (path === 'data/master/reforge_ex.yaml') {
      sources.reforgeExAnchors = path;
      const res = parseAndValidateYaml(rawYaml, ReforgeExAnchorsFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else {
        for (const ex of res.data.ex_anchors) {
          if (reforgeExAnchors[ex.id]) {
            issues.push({
              code: 'DUPLICATE_ID',
              source: path,
              path: `ex_anchors[${ex.id}].id`,
              message: `Duplicate reforge EX anchor id '${ex.id}'.`,
            });
          } else {
            reforgeExAnchors[ex.id] = ex;
          }
        }
      }
      continue;
    }

    if (path.startsWith('data/stages/') && path.endsWith('.yaml')) {
      const res = parseAndValidateYaml(rawYaml, StageSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else if (stages[res.data.id]) {
        issues.push({
          code: 'DUPLICATE_ID',
          source: path,
          path: 'id',
          message: `Duplicate stage id '${res.data.id}'.`,
        });
      } else {
        stages[res.data.id] = res.data;
        if (sources.stages) {
          sources.stages[res.data.id] = path;
        }
      }
      continue;
    }

    if (path.startsWith('data/rosters/') && path.endsWith('.yaml')) {
      const res = parseAndValidateYaml(rawYaml, RosterFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else if (rosters[res.data.id]) {
        issues.push({
          code: 'DUPLICATE_ID',
          source: path,
          path: 'id',
          message: `Duplicate roster id '${res.data.id}'.`,
        });
      } else {
        rosters[res.data.id] = res.data;
        if (sources.rosters) {
          sources.rosters[res.data.id] = path;
        }
      }
      continue;
    }

    if (path.startsWith('data/charts/') && path.endsWith('.yaml')) {
      const res = parseAndValidateYaml(rawYaml, ChartFileSchema, {
        source: path,
        maxBytes: options.maxBytes,
        locale: options.locale,
      });
      if (!res.ok) {
        issues.push(...res.issues);
      } else if (charts[res.data.id]) {
        issues.push({
          code: 'DUPLICATE_ID',
          source: path,
          path: 'id',
          message: `Duplicate chart id '${res.data.id}'.`,
        });
      } else {
        charts[res.data.id] = res.data;
        if (sources.charts) {
          sources.charts[res.data.id] = path;
        }
      }
    }
  }

  if (!rules) {
    issues.push({
      code: 'MISSING_REFERENCE',
      source: 'data/rules/rules.yaml',
      path: '(file)',
      message: 'Required rules file data/rules/rules.yaml is missing or invalid.',
    });
    return { ok: false, issues };
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const dataset: GameDataset = {
    rules,
    convicts,
    crimebrands,
    chiefPotestas,
    modules,
    reforgeExAnchors,
    stages,
    rosters,
    charts,
  };

  const integrityIssues = validateDatasetIntegrity(dataset, sources, options.locale);
  if (integrityIssues.length > 0) {
    return { ok: false, issues: integrityIssues };
  }

  // 検証通過後、インライン roster 同梱チャートで参照先 roster_id が独立ファイルに存在しない場合のみ
  // rosters マップへ自動登録する（他チャートと roster_id を共有する既存バンドル編成は破壊しない）
  for (const chart of Object.values(charts)) {
    if (chart.roster && !rosters[chart.roster_id]) {
      rosters[chart.roster_id] = chart.roster;
    }
  }

  return { ok: true, data: dataset };
}

// Vite の静的 glob 展開を用いて data/ 配下の YAML 原文マップを取得する（ローカル YAML 差分マージ用）
export function getBundledRawFiles(): Record<string, string> {
  const rawModules = import.meta.glob<string>('/data/**/*.yaml', {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  return { ...rawModules };
}

// Vite の静的 glob 展開を用いて data/ 配下の YAML 資産を安全に一括読込する（eval / new Function 不使用）
export function loadBundledDataset(options: LoadDatasetOptions = {}): SafetyResult<GameDataset> {
  return loadDatasetFromRawFiles(getBundledRawFiles(), options);
}
