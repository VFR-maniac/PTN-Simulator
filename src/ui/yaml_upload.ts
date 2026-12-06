// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import { loadDatasetFromRawFiles } from '../data/loader.ts';
import type { Locale } from '../i18n/index.ts';
import {
  DEFAULT_MAX_YAML_BYTES,
  formatSafetyIssues,
  type SafetyResult,
  type SafetyValidationIssue,
} from '../safety/safety_guard.ts';
import type { GameDataset } from '../schema/index.ts';
import type { UploadedYamlFile } from './types.ts';

export interface YamlUploadMergeResult {
  result: SafetyResult<GameDataset>;
  mergedRawFiles: Record<string, string>;
  preferredChartId?: string;
  preferredStageId?: string;
  appliedLabels: string[];
}

const utf8Encoder = new TextEncoder();

function sanitizeFileName(rawName: string): string {
  const base = rawName.replace(/\\/g, '/').split('/').pop() ?? 'uploaded.yaml';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (cleaned.endsWith('.yaml')) {
    return cleaned;
  }
  if (cleaned.endsWith('.yml')) {
    return `${cleaned.slice(0, -4)}.yaml`;
  }
  return `${cleaned || 'uploaded'}.yaml`;
}

function normalizePathKey(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function extractTopLevelRecord(rawYaml: string): Record<string, unknown> | null {
  if (utf8Encoder.encode(rawYaml).byteLength > DEFAULT_MAX_YAML_BYTES) {
    return null;
  }
  try {
    const parsed = yaml.load(rawYaml, { schema: yaml.CORE_SCHEMA });
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function inferVirtualDataPath(
  fileName: string,
  topLevel: Record<string, unknown> | null
): { virtualPath: string; category: string; parsedId?: string } {
  const normalized = normalizePathKey(fileName);
  const parsedId =
    topLevel && typeof topLevel.id === 'string' && topLevel.id.length > 0
      ? topLevel.id
      : undefined;

  if (normalized.startsWith('data/') && normalized.endsWith('.yaml')) {
    const category = normalized.startsWith('data/charts/')
      ? 'chart'
      : normalized.startsWith('data/stages/')
        ? 'stage'
        : normalized.startsWith('data/rosters/')
          ? 'roster'
          : normalized.startsWith('data/master/convicts/')
            ? 'convict'
            : 'master';
    return { virtualPath: normalized, category, parsedId };
  }

  const safeName = sanitizeFileName(fileName);

  if (topLevel) {
    if ('buckets' in topLevel || 'fps' in topLevel) {
      return { virtualPath: 'data/rules/rules.yaml', category: 'rules' };
    }
    if ('crimebrands' in topLevel) {
      return { virtualPath: 'data/master/crimebrands.yaml', category: 'crimebrands' };
    }
    if ('potestas' in topLevel) {
      return { virtualPath: 'data/master/chief_potestas.yaml', category: 'chief_potestas' };
    }
    if ('modules' in topLevel) {
      return { virtualPath: 'data/master/modules.yaml', category: 'modules' };
    }
    if ('ex_anchors' in topLevel) {
      return { virtualPath: 'data/master/reforge_ex.yaml', category: 'reforge_ex' };
    }
    if ('commands' in topLevel || 'stage_id' in topLevel || 'roster_id' in topLevel) {
      return { virtualPath: `data/charts/${safeName}`, category: 'chart', parsedId };
    }
    if ('grid' in topLevel || 'enemies' in topLevel || 'time_limit_f' in topLevel) {
      return { virtualPath: `data/stages/${safeName}`, category: 'stage', parsedId };
    }
    if ('entries' in topLevel) {
      return { virtualPath: `data/rosters/${safeName}`, category: 'roster', parsedId };
    }
    if ('actions' in topLevel || 'tendency' in topLevel || 'passives' in topLevel) {
      return { virtualPath: `data/master/convicts/${safeName}`, category: 'convict', parsedId };
    }
  }

  // 未分類または構文エラー時はチャートスロットへ配置し、safety_guard 側で正確なファイル名・行番号付きエラーを返させる
  return { virtualPath: `data/charts/${safeName}`, category: 'chart', parsedId };
}

function getCategoryPrefix(category: string): string | null {
  switch (category) {
    case 'chart':
      return 'data/charts/';
    case 'stage':
      return 'data/stages/';
    case 'roster':
      return 'data/rosters/';
    case 'convict':
      return 'data/master/convicts/';
    default:
      return null;
  }
}

// ローカルからドロップ／選択された YAML 群を既存ベース rawFiles へ安全に統合し、safety_guard 検証を実行する
export function applyUploadedYamlFiles(
  baseRawFiles: Readonly<Record<string, string>>,
  uploadedFiles: readonly UploadedYamlFile[],
  locale?: Locale
): YamlUploadMergeResult {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseRawFiles)) {
    merged[normalizePathKey(k)] = v;
  }

  const appliedLabels: string[] = [];
  let preferredChartId: string | undefined;
  let preferredStageId: string | undefined;
  const sourceRenameMap = new Map<string, string>();

  for (const file of uploadedFiles) {
    const topLevel = extractTopLevelRecord(file.content);
    const inferred = inferVirtualDataPath(file.name, topLevel);

    // 既存ファイルと同一 id を持つ上書きアップロードの場合は旧エントリを置換し、DUPLICATE_ID 誤爆を防ぐ
    const prefix = getCategoryPrefix(inferred.category);
    if (prefix && inferred.parsedId) {
      for (const existingKey of Object.keys(merged)) {
        if (!existingKey.startsWith(prefix) || existingKey === inferred.virtualPath) {
          continue;
        }
        const existingRecord = extractTopLevelRecord(merged[existingKey] ?? '');
        if (existingRecord && existingRecord.id === inferred.parsedId) {
          delete merged[existingKey];
        }
      }
    }

    merged[inferred.virtualPath] = file.content;
    sourceRenameMap.set(inferred.virtualPath, file.name);
    appliedLabels.push(file.name);

    if (inferred.category === 'chart' && inferred.parsedId) {
      preferredChartId = inferred.parsedId;
    } else if (inferred.category === 'stage' && inferred.parsedId) {
      preferredStageId = inferred.parsedId;
    }
  }

  const rawResult = loadDatasetFromRawFiles(merged, locale ? { locale } : {});
  if (!rawResult.ok) {
    // エラー表示ではユーザーが投入した実ファイル名を優先表記する
    const mappedIssues: SafetyValidationIssue[] = rawResult.issues.map((issue) => ({
      ...issue,
      source: sourceRenameMap.get(issue.source) ?? issue.source,
    }));
    return {
      result: { ok: false, issues: mappedIssues },
      mergedRawFiles: merged,
      preferredChartId,
      preferredStageId,
      appliedLabels,
    };
  }

  return {
    result: rawResult,
    mergedRawFiles: merged,
    preferredChartId,
    preferredStageId,
    appliedLabels,
  };
}

export function formatUploadErrorReport(issues: readonly SafetyValidationIssue[]): string {
  return formatSafetyIssues(issues);
}
