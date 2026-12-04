// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  getBundledRawFiles,
  loadDatasetFromRawFiles,
  type LoadDatasetOptions,
} from '../../src/data/loader.ts';
import type { SafetyResult } from '../../src/safety/safety_guard.ts';
import type { GameDataset } from '../../src/schema/index.ts';
import legacySampleRosterYaml from './sample_roster.yaml?raw';
import legacyYakuzoSampleYaml from './yakuzo_sample.yaml?raw';

// テスト専用の旧2名検証フィクスチャ（sample_roster / yakuzo_sample）を本番バンドルへ混入させずに統合する。
// Vite の import.meta.glob('/data/**/*.yaml') 対象外に配置することで公開プリセットを汚染せず既存数値基準を保全する。
export function getRawFilesWithLegacyFixtures(): Record<string, string> {
  return {
    ...getBundledRawFiles(),
    '/data/rosters/sample_roster.yaml': legacySampleRosterYaml,
    '/data/charts/yakuzo_sample.yaml': legacyYakuzoSampleYaml,
  };
}

export function loadDatasetWithLegacyFixtures(
  options: LoadDatasetOptions = {}
): SafetyResult<GameDataset> {
  return loadDatasetFromRawFiles(getRawFilesWithLegacyFixtures(), options);
}
