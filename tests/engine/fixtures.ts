// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { formatSafetyIssues } from '../../src/safety/safety_guard.ts';
import type { GameDataset } from '../../src/schema/index.ts';
import { loadDatasetWithLegacyFixtures } from '../fixtures/legacy_dataset.ts';

// テスト共通フィクスチャローダ: バンドル済み5層YAML＋テスト専用2名基準フィクスチャを安全に複製して返却する
export function loadClonedSampleDataset(): GameDataset {
  const result = loadDatasetWithLegacyFixtures();
  if (!result.ok) {
    throw new Error(`Sample fixture dataset must be valid: ${formatSafetyIssues(result.issues)}`);
  }
  return structuredClone(result.data);
}
