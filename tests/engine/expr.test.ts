// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  evaluateCondition,
  evaluateExpr,
  evaluateFormula,
  extractReferencedTargetMarks,
} from '../../src/engine/expr.ts';

describe('Safe whitelist expression evaluator (expr.ts)', () => {
  const baseEnv = {
    caster: {
      id: 'requiem',
      last_ult_id: 'req_ult1',
      profile: { height_cm: null, birthplace: 'syndicate' },
    },
    action: { id: 'req_ult4' },
    target: {
      stat_grades: { hp: 'S', def: 'B' },
      marks: ['freeze_mark'],
      core_state: 'broken',
    },
    event: {
      damage_tags: ['skill', 'ult', 'burn', 'magic'],
    },
    team: [
      { id: 'u1', profile: { birthplace: 'syndicate', faction: 'legion' } },
      { id: 'u2', profile: { birthplace: 'syndicate', faction: 'garden' } },
      { id: 'u3', profile: { birthplace: 'eastside', faction: 'legion' } },
      { id: 'u4', profile: { birthplace: null, faction: null } },
    ],
  };

  it('evaluates literals, dot-chain properties, logical, comparison, and membership operators', () => {
    expect(evaluateCondition("caster.last_ult_id != null && caster.last_ult_id != action.id", baseEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evaluateCondition("target.stat_grades.hp == 'S' || target.stat_grades.hp == 'S+'", baseEnv)
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evaluateCondition("'burn' in event.damage_tags && 'freeze_mark' in target.marks", baseEnv)
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition("!('missing_mark' in target.marks)", baseEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition('!false && true', baseEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition("target.core_state == 'broken'", baseEnv)).toEqual({
      ok: true,
      value: true,
    });
    // Record マップ形式の marks に対しても in 演算子が動作すること
    expect(
      evaluateCondition("'freeze_mark' in target.marks", {
        target: { marks: { freeze_mark: { stacks: 2 } } },
      })
    ).toEqual({ ok: true, value: true });
    // 未解析プロフィール（null）に対する数値比較はクラッシュせず false にフォールバックする
    expect(evaluateCondition('caster.profile.height_cm >= 170', baseEnv)).toEqual({
      ok: true,
      value: false,
    });
    // 省略されたネストオブジェクト参照も安全に null 扱いとなり false を返す
    expect(
      evaluateCondition("target.stat_grades.hp == 'S'", { target: {} })
    ).toEqual({ ok: true, value: false });
  });

  it('evaluates arithmetic expressions and whitelisted built-in functions including arrow predicates', () => {
    expect(evaluateFormula('(10 + 5) * 2 - 4 / 2', {})).toEqual({ ok: true, value: 28 });
    expect(evaluateFormula('-3.5 + 10', {})).toEqual({ ok: true, value: 6.5 });
    expect(evaluateFormula('min(0.30, max(0.10, 0.25))', {})).toEqual({ ok: true, value: 0.25 });
    expect(evaluateFormula('count(team)', baseEnv)).toEqual({ ok: true, value: 4 });
    // crimebrands.yaml の烏合の衆と同等の数式
    expect(
      evaluateFormula("min(0.30, 0.05 * count(team, u => u.profile.birthplace == 'syndicate'))", baseEnv)
    ).toEqual({ ok: true, value: 0.1 });
    expect(
      evaluateFormula('count_unique(team, u => u.profile.faction)', baseEnv)
    ).toEqual({ ok: true, value: 2 });
    expect(evaluateFormula('count_unique(event.damage_tags)', baseEnv)).toEqual({
      ok: true,
      value: 4,
    });
    expect(evaluateFormula('clamp(1.5, 0, 1)', {})).toEqual({ ok: true, value: 1 });
  });

  it('blocks prototype pollution keys (__proto__, constructor, prototype) everywhere', () => {
    const attacks = [
      'target.__proto__',
      'target.constructor',
      'target.prototype',
      '__proto__',
      'constructor',
      'prototype',
      'caster.profile.__proto__.polluted',
      "count(team, __proto__ => true)",
    ];
    for (const expr of attacks) {
      const res = evaluateExpr(expr, baseEnv);
      expect(res.ok, `Expected attack '${expr}' to be blocked`).toBe(false);
    }
  });

  it('rejects division by zero, NaN, Infinity, unregistered functions, syntax errors, and unknown identifiers safely', () => {
    expect(evaluateFormula('10 / 0', {}).ok).toBe(false);
    expect(evaluateFormula('10 / (5 - 5)', {}).ok).toBe(false);
    expect(evaluateFormula('x + 1', { x: Number.NaN }).ok).toBe(false);
    expect(evaluateFormula('x + 1', { x: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(evaluateExpr('eval("1+1")', {}).ok).toBe(false);
    expect(evaluateExpr('unknownFn(1, 2)', {}).ok).toBe(false);
    expect(evaluateExpr('unknown_identifier == 1', baseEnv).ok).toBe(false);
    expect(evaluateExpr('1 + * 2', {}).ok).toBe(false);
    expect(evaluateExpr("'unterminated", {}).ok).toBe(false);
    expect(evaluateExpr('', {}).ok).toBe(false);
  });

  it('extracts referenced target.marks tags from AST cleanly', () => {
    expect(
      extractReferencedTargetMarks("'burn' in event.damage_tags && 'freeze_mark' in target.marks")
    ).toEqual(['freeze_mark']);
    expect(extractReferencedTargetMarks('invalid syntax (((')).toEqual([]);
  });
});
