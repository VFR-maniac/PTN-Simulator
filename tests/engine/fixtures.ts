// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { loadBundledDataset } from '../../src/data/loader.ts';
import { formatSafetyIssues } from '../../src/safety/safety_guard.ts';
import type { GameDataset } from '../../src/schema/index.ts';

// テスト共通フィクスチャローダ: バンドル済み5層サンプルYAMLを安全に複製して返却する
export function loadClonedSampleDataset(): GameDataset {
  const result = loadBundledDataset();
  if (!result.ok) {
    throw new Error(`Bundled sample dataset must be valid: ${formatSafetyIssues(result.issues)}`);
  }
  return structuredClone(result.data);
}
