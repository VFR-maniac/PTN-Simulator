// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { buildDamageLedger, buildTimeline, getStateAt } from '../../src/engine/index.ts';
import {
  buildCommandCausalIndex,
  buildLogRows,
  buildTimelineLanes,
  formatCompactCausalTime,
  getBoardActorActivitiesAt,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Causal link index and board cast/hit separation (src/ui/view_helpers.ts)', () => {
  it('indexes repeated skills (#1/#2) and multi-hit branching accurately on yakuzo_sample', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // レクイエム req_ult4 の 2 発を時系列順で #1 (72F -> 96F, +24F) / #2 (77F -> 101F, +24F) に採番・紐付け
    const req1 = index.byCommandId.get('cmd_3');
    const req2 = index.byCommandId.get('cmd_5');
    expect(req1).toBeDefined();
    expect(req2).toBeDefined();

    expect(req1?.actorId).toBe('requiem');
    expect(req1?.actionId).toBe('req_ult4');
    expect(req1?.castAbsF).toBe(72);
    expect(req1?.occurrenceIndex).toBe(1);
    expect(req1?.totalOccurrences).toBe(2);
    expect(req1?.instanceLabel).toBe('#1');
    expect(req1?.hasDelayedHit).toBe(true);
    expect(req1?.hits).toHaveLength(1);
    expect(req1?.hits[0]?.hitAbsF).toBe(96);
    expect(req1?.hits[0]?.delayF).toBe(24);
    expect(req1?.hits[0]?.seq).toBe(1);
    expect(req1?.hits[0]?.hasDamage).toBe(true);
    expect(req1?.hits[0]?.representativeMultiplier).toBeCloseTo(29.36, 2);

    expect(req2?.actorId).toBe('requiem');
    expect(req2?.actionId).toBe('req_ult4');
    expect(req2?.castAbsF).toBe(77);
    expect(req2?.occurrenceIndex).toBe(2);
    expect(req2?.totalOccurrences).toBe(2);
    expect(req2?.instanceLabel).toBe('#2');
    expect(req2?.hasDelayedHit).toBe(true);
    expect(req2?.hits).toHaveLength(1);
    expect(req2?.hits[0]?.hitAbsF).toBe(101);
    expect(req2?.hits[0]?.delayF).toBe(24);
    expect(req2?.hits[0]?.seq).toBe(1);
    expect(req2?.hits[0]?.hasDamage).toBe(true);
    expect(req2?.hits[0]?.representativeMultiplier).toBeCloseTo(29.36, 2);

    // ファルル fal_ecb（単発コマンド）は instanceLabel を省略し、87F -> [92F (+5F, seq1), 94F (+7F, seq2)] へ分岐
    const falEcb = index.byCommandId.get('cmd_2');
    expect(falEcb).toBeDefined();
    expect(falEcb?.actorId).toBe('falulu');
    expect(falEcb?.actionId).toBe('fal_ecb');
    expect(falEcb?.castAbsF).toBe(87);
    expect(falEcb?.occurrenceIndex).toBe(1);
    expect(falEcb?.totalOccurrences).toBe(1);
    expect(falEcb?.instanceLabel).toBe('');
    expect(falEcb?.hits).toHaveLength(2);
    expect(falEcb?.hits[0]?.hitAbsF).toBe(92);
    expect(falEcb?.hits[0]?.delayF).toBe(5);
    expect(falEcb?.hits[0]?.seq).toBe(1);
    expect(falEcb?.hits[0]?.representativeMultiplier).toBeCloseTo(31.25, 2);
    expect(falEcb?.hits[1]?.hitAbsF).toBe(94);
    expect(falEcb?.hits[1]?.delayF).toBe(7);
    expect(falEcb?.hits[1]?.seq).toBe(2);
    expect(falEcb?.hits[1]?.representativeMultiplier).toBeCloseTo(47.01, 2);

    // 空切替 (cmd_4) は着弾なし・単発
    const reqSwitch = index.byCommandId.get('cmd_4');
    expect(reqSwitch?.instanceLabel).toBe('');
    expect(reqSwitch?.hits).toHaveLength(0);
    expect(reqSwitch?.hasDelayedHit).toBe(false);
  });

  it('separates board actor casting vs delayed hit states cleanly across frames and edge cases', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // 77F: レクイエム 2 発目発動フレーム -> casting のみ（遅延着弾ではない）
    const snap77 = getStateAt(sim, 77, 0);
    const act77 = getBoardActorActivitiesAt(snap77, index);
    expect(act77.requiem?.mode).toBe('casting');
    expect(act77.requiem?.casts).toHaveLength(1);
    expect(act77.requiem?.casts[0]?.commandId).toBe('cmd_5');
    expect(act77.requiem?.casts[0]?.instanceLabel).toBe('#2');
    expect(act77.requiem?.delayedHits).toHaveLength(0);
    expect(act77.falulu?.mode).toBe('idle');

    // 101F: レクイエム 2 発目の遅延着弾フレーム -> resolving_hit (delayF=24)、新規発動扱いしないこと
    const snap101 = getStateAt(sim, 101, 0);
    const act101 = getBoardActorActivitiesAt(snap101, index);
    expect(act101.requiem?.mode).toBe('resolving_hit');
    expect(act101.requiem?.casts).toHaveLength(0);
    expect(act101.requiem?.delayedHits).toHaveLength(1);
    expect(act101.requiem?.delayedHits[0]?.commandId).toBe('cmd_5');
    expect(act101.requiem?.delayedHits[0]?.castAbsF).toBe(77);
    expect(act101.requiem?.delayedHits[0]?.delayF).toBe(24);
    expect(act101.requiem?.delayedHits[0]?.instanceLabel).toBe('#2');

    // 92F: ファルル専属 1 爆目着弾フレーム -> resolving_hit (delayF=5)
    const snap92 = getStateAt(sim, 92, 0);
    const act92 = getBoardActorActivitiesAt(snap92, index);
    expect(act92.falulu?.mode).toBe('resolving_hit');
    expect(act92.falulu?.casts).toHaveLength(0);
    expect(act92.falulu?.delayedHits[0]?.castAbsF).toBe(87);
    expect(act92.falulu?.delayedHits[0]?.delayF).toBe(5);
    expect(act92.falulu?.delayedHits[0]?.seq).toBe(1);

    // 重複エッジケース: 101F（cmd_5 の +24F 遅延着弾 F）に別コマンドを同時入力した場合 -> mode='both'
    const overlapDataset = loadClonedSampleDataset();
    overlapDataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_overlap_switch',
      input_f: 101,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'req_switch',
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    });
    const overlapSim = buildTimeline(overlapDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const overlapIndex = buildCommandCausalIndex(overlapSim);
    const overlapAct101 = getBoardActorActivitiesAt(getStateAt(overlapSim, 101, 0), overlapIndex);
    expect(overlapAct101.requiem?.mode).toBe('both');
    expect(overlapAct101.requiem?.casts[0]?.commandId).toBe('cmd_overlap_switch');
    expect(overlapAct101.requiem?.delayedHits[0]?.commandId).toBe('cmd_5');
    expect(overlapAct101.requiem?.delayedHits[0]?.delayF).toBe(24);

    // 即時着弾エッジケース (delayF === 0): resolving_hit にせず casting + hasInstantHit=true 扱い
    const instantDataset = loadClonedSampleDataset();
    const reqUlt1 = instantDataset.convicts.requiem?.actions.find((a) => a.id === 'req_ult1');
    if (reqUlt1 && reqUlt1.events[0]) {
      reqUlt1.events[0].timing = { mode: 'fixed', offset_f: 0 };
    }
    instantDataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_instant_ult1',
      input_f: 45,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'req_ult1',
      purpose: 'action',
      target_pos: { x: 6, y: 1 },
      depends_on: [],
      tier: 'core',
    });
    const instantSim = buildTimeline(instantDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const instantIndex = buildCommandCausalIndex(instantSim);
    const instantAct45 = getBoardActorActivitiesAt(getStateAt(instantSim, 45, 0), instantIndex);
    expect(instantAct45.requiem?.mode).toBe('casting');
    expect(instantAct45.requiem?.casts[0]?.hasInstantHit).toBe(true);
    expect(instantAct45.requiem?.delayedHits).toHaveLength(0);
  });

  it('enriches timeline pins, log rows, and compact causal time formatting consistently', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // 77F = 残 02:24.87, 101F = 残 02:23.27
    expect(formatCompactCausalTime(77, 0, sim.timeLimitF, sim.fps, 'remaining')).toBe('02:24.87');
    expect(formatCompactCausalTime(101, 0, sim.timeLimitF, sim.fps, 'remaining')).toBe('02:23.27');
    expect(formatCompactCausalTime(77, 0, sim.timeLimitF, sim.fps, 'frame')).toBe('77F');

    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger, index);
    const reqLane = lanes.find((l) => l.unitId === 'requiem');
    expect(reqLane).toBeDefined();

    const cast1Pin = reqLane?.pins.find((p) => p.kind === 'command' && p.commandId === 'cmd_3');
    const cast2Pin = reqLane?.pins.find((p) => p.kind === 'command' && p.commandId === 'cmd_5');
    const hit1Pin = reqLane?.pins.find((p) => p.kind === 'hit_dmg' && p.commandId === 'cmd_3');
    const hit2Pin = reqLane?.pins.find((p) => p.kind === 'hit_dmg' && p.commandId === 'cmd_5');

    expect(cast1Pin?.shortLabel).toBe('必殺4 #1');
    expect(cast2Pin?.shortLabel).toBe('必殺4 #2');
    expect(hit1Pin?.shortLabel).toBe('×29.4 #1');
    expect(hit2Pin?.shortLabel).toBe('×29.4 #2');
    expect(hit2Pin?.delayF).toBe(24);
    expect(hit2Pin?.castAbsF).toBe(77);

    // DMGサマリレーンにも commandId / commandIds が紐付いていること
    const summaryLane = lanes[0];
    const sum101 = summaryLane?.pins.find((p) => p.abs_f === 101);
    expect(sum101?.commandId).toBe('cmd_5');
    expect(sum101?.commandIds).toContain('cmd_5');

    // ログ行にも発動元時刻・遅延・通し番号が付与されていること
    const rows = buildLogRows(sim, ledger, index);
    const dmg101 = rows.find((r) => r.isDamageHit && r.commandId === 'cmd_5');
    expect(dmg101?.instanceLabel).toBe('#2');
    expect(dmg101?.castAbsF).toBe(77);
    expect(dmg101?.delayF).toBe(24);
  });
});
