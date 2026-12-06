// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import type { z } from 'zod';
import { getTendencyLabel, translate, type Locale } from '../i18n/index.ts';
import {
  isActionLockedByReforge,
  validateUnitReforge,
} from '../engine/reforge.ts';
import {
  getStructuredCrimebrandTriggers,
  resolveChartRoster,
  resolveConvictSummonSpec,
  type ChartCommand,
  type Convict,
  type EnemyCoreSpec,
  type FootprintDims,
  type GameDataset,
  type GridPos,
  type GridSize,
  type ModifierSpec,
  type RosterFile,
  type Stage,
} from '../schema/index.ts';

// 外部YAML入力の既定サイズ上限（512 KiB）: 異常巨大ペイロードによるフリーズを防止する
export const DEFAULT_MAX_YAML_BYTES = 512 * 1024;

export type SafetyIssueCode =
  | 'YAML_SIZE_EXCEEDED'
  | 'YAML_SYNTAX_ERROR'
  | 'SCHEMA_VALIDATION_ERROR'
  | 'INVALID_CORE_SPEC'
  | 'DUPLICATE_ID'
  | 'MISSING_REFERENCE'
  | 'OUT_OF_BOUNDS'
  | 'CIRCULAR_DEPENDENCY'
  | 'CHIEF_DISABLED'
  | 'CRIMEBRAND_SLOT_CONFLICT'
  | 'TILE_CONFLICT'
  | 'REFORGE_UNSUPPORTED'
  | 'REFORGE_UNKNOWN_ANCHOR'
  | 'REFORGE_ANCHOR_STAGE_LOCKED'
  | 'REFORGE_EXCLUSIVE_GROUP_CONFLICT'
  | 'REFORGE_UNKNOWN_EX_ANCHOR'
  | 'REFORGE_EX_STAGE_LOCKED'
  | 'REFORGE_EX_TENDENCY_MISMATCH'
  | 'REFORGE_EX_LIMIT_EXCEEDED'
  | 'REFORGE_COST_EXCEEDED'
  | 'REFORGE_ACTION_LOCKED'
  | 'INVALID_SUMMON_COMMAND';

export interface SafetyValidationIssue {
  code: SafetyIssueCode;
  source: string;
  path: string;
  message: string;
}

export type SafetyResult<T> =
  | { ok: true; data: T }
  | { ok: false; issues: SafetyValidationIssue[] };

export interface ParseYamlOptions {
  source: string;
  maxBytes?: number;
  locale?: Locale;
}

export interface DatasetSourceMap {
  rules?: string;
  convicts?: Record<string, string>;
  crimebrands?: string;
  chiefPotestas?: string;
  modules?: string;
  reforgeExAnchors?: string;
  stages?: Record<string, string>;
  rosters?: Record<string, string>;
  charts?: Record<string, string>;
}

const utf8Encoder = new TextEncoder();

export function formatZodPath(path: readonly (string | number)[]): string {
  if (path.length === 0) {
    return '(root)';
  }
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${segment}]`;
    } else if (out.length === 0) {
      out = segment;
    } else {
      out += `.${segment}`;
    }
  }
  return out;
}

export function formatSafetyIssues(issues: readonly SafetyValidationIssue[]): string {
  return issues
    .map(
      (issue, idx) =>
        `${idx + 1}. [${issue.code}] ${issue.source} :: ${issue.path} — ${issue.message}`
    )
    .join('\n');
}

export function parseAndValidateYaml<T extends z.ZodTypeAny>(
  rawYaml: string,
  schema: T,
  options: ParseYamlOptions
): SafetyResult<z.infer<T>> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_YAML_BYTES;
  // 既存安全弁テストの後方互換（英語既定）を維持しつつ、明示 locale 指定で日本語／英語を切替可能にする
  const locale: Locale = options.locale ?? 'en';
  const byteLength = utf8Encoder.encode(rawYaml).byteLength;

  if (byteLength > maxBytes) {
    return {
      ok: false,
      issues: [
        {
          code: 'YAML_SIZE_EXCEEDED',
          source: options.source,
          path: '(file)',
          message: translate(locale, 'safety.sizeExceeded', { bytes: byteLength, maxBytes }),
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    // CORE_SCHEMA を明示し、意図しない Date 変換や任意オブジェクト生成を遮断する
    parsed = yaml.load(rawYaml, { schema: yaml.CORE_SCHEMA });
  } catch (err: unknown) {
    const detail = formatYamlError(err);
    return {
      ok: false,
      issues: [
        {
          code: 'YAML_SYNTAX_ERROR',
          source: options.source,
          path: detail.path,
          message: detail.message,
        },
      ],
    };
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues: SafetyValidationIssue[] = result.error.issues.map((zodIssue) => {
      const formattedPath = formatZodPath(zodIssue.path);
      const isCoreSpecLogicError =
        zodIssue.code === 'custom' && formattedPath.includes('core_spec');
      return {
        code: isCoreSpecLogicError ? 'INVALID_CORE_SPEC' : 'SCHEMA_VALIDATION_ERROR',
        source: options.source,
        path: formattedPath,
        message: zodIssue.message,
      };
    });
    return { ok: false, issues };
  }

  return { ok: true, data: result.data };
}

function formatYamlError(err: unknown): { path: string; message: string } {
  if (err instanceof yaml.YAMLException) {
    const line = err.mark ? err.mark.line + 1 : undefined;
    const col = err.mark ? err.mark.column + 1 : undefined;
    const loc = line !== undefined && col !== undefined ? `line ${line}, col ${col}` : '(syntax)';
    return {
      path: loc,
      message: err.reason || err.message,
    };
  }
  if (err instanceof Error) {
    return { path: '(syntax)', message: err.message };
  }
  return { path: '(syntax)', message: String(err) };
}

export function getFootprintTiles(
  pos: GridPos,
  size: GridSize,
  footprint?: FootprintDims
): GridPos[] {
  let width: number;
  let height: number;
  if (footprint) {
    width = footprint.w;
    height = footprint.h;
  } else {
    const [wStr, hStr] = size.split('x');
    width = Number(wStr);
    height = Number(hStr);
  }
  const tiles: GridPos[] = [];
  for (let dx = 0; dx < width; dx += 1) {
    for (let dy = 0; dy < height; dy += 1) {
      tiles.push({ x: pos.x + dx, y: pos.y + dy });
    }
  }
  return tiles;
}

function isTileInBounds(pos: GridPos, cols: number, rows: number): boolean {
  return pos.x >= 0 && pos.x < cols && pos.y >= 0 && pos.y < rows;
}

function checkFootprintInBounds(
  pos: GridPos,
  size: GridSize,
  footprint: FootprintDims | undefined,
  stage: Stage,
  source: string,
  path: string,
  issues: SafetyValidationIssue[],
  locale: Locale = 'en'
): void {
  const { cols, rows } = stage.grid;
  const tiles = getFootprintTiles(pos, size, footprint);
  const sizeLabel = footprint ? `${footprint.w}x${footprint.h}` : size;
  for (const tile of tiles) {
    if (!isTileInBounds(tile, cols, rows)) {
      issues.push({
        code: 'OUT_OF_BOUNDS',
        source,
        path,
        message: translate(locale, 'safety.outOfBoundsFootprint', {
          x: pos.x,
          y: pos.y,
          size: sizeLabel,
          tx: tile.x,
          ty: tile.y,
          cols,
          rows,
        }),
      });
      return;
    }
  }
}

export function validateCoreSpecConsistency(
  coreSpec: EnemyCoreSpec,
  source: string,
  basePath: string,
  locale: Locale = 'en'
): SafetyValidationIssue[] {
  const issues: SafetyValidationIssue[] = [];
  if (!coreSpec.has_core) {
    if (coreSpec.initial_state !== 'none') {
      issues.push({
        code: 'INVALID_CORE_SPEC',
        source,
        path: `${basePath}.initial_state`,
        message: translate(locale, 'safety.coreFalseState', { state: coreSpec.initial_state }),
      });
    }
    if (coreSpec.initial_cores > 0) {
      issues.push({
        code: 'INVALID_CORE_SPEC',
        source,
        path: `${basePath}.initial_cores`,
        message: translate(locale, 'safety.coreFalseCount', { cores: coreSpec.initial_cores }),
      });
    }
    if (coreSpec.expose_events.length > 0) {
      issues.push({
        code: 'INVALID_CORE_SPEC',
        source,
        path: `${basePath}.expose_events`,
        message: translate(locale, 'safety.coreFalseExpose'),
      });
    }
  } else if (coreSpec.initial_state === 'none') {
    issues.push({
      code: 'INVALID_CORE_SPEC',
      source,
      path: `${basePath}.initial_state`,
      message: translate(locale, 'safety.coreTrueNone'),
    });
  }
  return issues;
}

function collectConvictModifiers(convict: Convict): Array<{ path: string; mod: ModifierSpec }> {
  const collected: Array<{ path: string; mod: ModifierSpec }> = [];
  convict.passives.forEach((mod, idx) => {
    collected.push({ path: `passives[${idx}]`, mod });
  });
  convict.actions.forEach((action, aIdx) => {
    action.events.forEach((step, sIdx) => {
      step.effects.forEach((eff, eIdx) => {
        if (eff.type === 'buff') {
          collected.push({
            path: `actions[${aIdx}].events[${sIdx}].effects[${eIdx}].modifier`,
            mod: eff.modifier,
          });
        } else if (eff.type === 'field') {
          eff.modifiers.forEach((mod, mIdx) => {
            collected.push({
              path: `actions[${aIdx}].events[${sIdx}].effects[${eIdx}].modifiers[${mIdx}]`,
              mod,
            });
          });
        } else if (eff.type === 'summon' && eff.aura_modifiers) {
          eff.aura_modifiers.forEach((mod, mIdx) => {
            collected.push({
              path: `actions[${aIdx}].events[${sIdx}].effects[${eIdx}].aura_modifiers[${mIdx}]`,
              mod,
            });
          });
        }
      });
    });
  });
  if (convict.auto_attack) {
    const collectMotionSteps = (
      basePath: string,
      motions: NonNullable<Convict['auto_attack']>['motions']
    ) => {
      motions.forEach((motion, mIdx) => {
        motion.steps.forEach((step, sIdx) => {
          step.effects.forEach((eff, eIdx) => {
            if (eff.type === 'buff') {
              collected.push({
                path: `${basePath}[${mIdx}].steps[${sIdx}].effects[${eIdx}].modifier`,
                mod: eff.modifier,
              });
            } else if (eff.type === 'field') {
              eff.modifiers.forEach((mod, fIdx) => {
                collected.push({
                  path: `${basePath}[${mIdx}].steps[${sIdx}].effects[${eIdx}].modifiers[${fIdx}]`,
                  mod,
                });
              });
            } else if (eff.type === 'summon' && eff.aura_modifiers) {
              eff.aura_modifiers.forEach((mod, aIdx) => {
                collected.push({
                  path: `${basePath}[${mIdx}].steps[${sIdx}].effects[${eIdx}].aura_modifiers[${aIdx}]`,
                  mod,
                });
              });
            }
          });
        });
      });
    };
    collectMotionSteps('auto_attack.motions', convict.auto_attack.motions);
    (convict.auto_attack.overrides ?? []).forEach((ov, oIdx) => {
      collectMotionSteps(`auto_attack.overrides[${oIdx}].motions`, ov.motions);
    });
  }
  convict.listeners.forEach((listener, lIdx) => {
    if (listener.emit.modifier) {
      collected.push({ path: `listeners[${lIdx}].emit.modifier`, mod: listener.emit.modifier });
    }
  });
  convict.mobile_tokens.forEach((tok, tIdx) => {
    tok.modifiers.forEach((entry, mIdx) => {
      collected.push({
        path: `mobile_tokens[${tIdx}].modifiers[${mIdx}].modifier`,
        mod: entry.modifier,
      });
    });
  });
  (convict.state_markers ?? []).forEach((mk, mkIdx) => {
    mk.modifiers.forEach((mod, mIdx) => {
      collected.push({
        path: `state_markers[${mkIdx}].modifiers[${mIdx}]`,
        mod,
      });
    });
    if (mk.promote) {
      mk.promote.modifiers.forEach((mod, mIdx) => {
        collected.push({
          path: `state_markers[${mkIdx}].promote.modifiers[${mIdx}]`,
          mod,
        });
      });
    }
    mk.mass_promote_actions.forEach((mp, mpIdx) => {
      if (mp.state_buff) {
        collected.push({
          path: `state_markers[${mkIdx}].mass_promote_actions[${mpIdx}].state_buff`,
          mod: mp.state_buff,
        });
      }
    });
    if (mk.hp_drain_trigger?.bearer_stack_modifier) {
      collected.push({
        path: `state_markers[${mkIdx}].hp_drain_trigger.bearer_stack_modifier`,
        mod: mk.hp_drain_trigger.bearer_stack_modifier,
      });
    }
  });
  (convict.periodic_mark_consumers ?? []).forEach((pc, pcIdx) => {
    (pc.on_consume_follow_up?.post_debuffs ?? []).forEach((pd, pdIdx) => {
      collected.push({
        path: `periodic_mark_consumers[${pcIdx}].on_consume_follow_up.post_debuffs[${pdIdx}].modifier`,
        mod: pd.modifier,
      });
    });
  });
  (convict.on_mark_consumed ?? []).forEach((rx, rxIdx) => {
    (rx.on_consume_buffs ?? []).forEach((entry, bIdx) => {
      collected.push({
        path: `on_mark_consumed[${rxIdx}].on_consume_buffs[${bIdx}].modifier`,
        mod: entry.modifier,
      });
    });
    (rx.follow_up?.post_debuffs ?? []).forEach((pd, pdIdx) => {
      collected.push({
        path: `on_mark_consumed[${rxIdx}].follow_up.post_debuffs[${pdIdx}].modifier`,
        mod: pd.modifier,
      });
    });
  });
  (convict.reforge?.anchors ?? []).forEach((anchor, aIdx) => {
    anchor.modifiers.forEach((mod, mIdx) => {
      collected.push({
        path: `reforge.anchors[${aIdx}].modifiers[${mIdx}]`,
        mod,
      });
    });
    (anchor.on_mark_reactions ?? []).forEach((rx, rxIdx) => {
      (rx.on_consume_buffs ?? []).forEach((entry, bIdx) => {
        collected.push({
          path: `reforge.anchors[${aIdx}].on_mark_reactions[${rxIdx}].on_consume_buffs[${bIdx}].modifier`,
          mod: entry.modifier,
        });
      });
      (rx.follow_up?.post_debuffs ?? []).forEach((pd, pdIdx) => {
        collected.push({
          path: `reforge.anchors[${aIdx}].on_mark_reactions[${rxIdx}].follow_up.post_debuffs[${pdIdx}].modifier`,
          mod: pd.modifier,
        });
      });
    });
  });
  convict.reconstructions.forEach((rec, rIdx) => {
    rec.patches.forEach((patch, pIdx) => {
      if (patch.add_modifier) {
        collected.push({
          path: `reconstructions[${rIdx}].patches[${pIdx}].add_modifier`,
          mod: patch.add_modifier,
        });
      }
      if (patch.add_listener?.emit.modifier) {
        collected.push({
          path: `reconstructions[${rIdx}].patches[${pIdx}].add_listener.emit.modifier`,
          mod: patch.add_listener.emit.modifier,
        });
      }
    });
  });
  return collected;
}

// 3色 DFS で depends_on グラフの循環参照を検出する（自己参照・多段ループの両方に対応）
export function detectDependencyCycles(
  commands: readonly ChartCommand[],
  source: string,
  locale: Locale = 'en'
): SafetyValidationIssue[] {
  const issues: SafetyValidationIssue[] = [];
  const cmdMap = new Map<string, ChartCommand>();
  for (const cmd of commands) {
    cmdMap.set(cmd.id, cmd);
  }

  // 0 = 未訪問, 1 = 探索中（現在スタック上）, 2 = 完了
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();

  const visit = (cmdId: string): void => {
    state.set(cmdId, 1);
    stack.push(cmdId);

    const cmd = cmdMap.get(cmdId);
    if (cmd) {
      for (const depId of cmd.depends_on) {
        if (!cmdMap.has(depId)) {
          continue;
        }
        const depState = state.get(depId) ?? 0;
        if (depState === 1) {
          const cycleStart = stack.indexOf(depId);
          const cyclePath = [...stack.slice(cycleStart), depId].join(' -> ');
          if (!reportedCycles.has(cyclePath)) {
            reportedCycles.add(cyclePath);
            issues.push({
              code: 'CIRCULAR_DEPENDENCY',
              source,
              path: `commands[${cmdId}].depends_on`,
              message: translate(locale, 'safety.circularDependency', { cycle: cyclePath }),
            });
          }
        } else if (depState === 0) {
          visit(depId);
        }
      }
    }

    stack.pop();
    state.set(cmdId, 2);
  };

  for (const cmd of commands) {
    if ((state.get(cmd.id) ?? 0) === 0) {
      visit(cmd.id);
    }
  }

  return issues;
}

export function validateDatasetIntegrity(
  dataset: GameDataset,
  sources: DatasetSourceMap = {},
  locale: Locale = 'en'
): SafetyValidationIssue[] {
  const issues: SafetyValidationIssue[] = [];
  const bucketIds = new Set<string>();

  // 1. Rules バケットID重複チェック
  const rulesSource = sources.rules ?? 'data/rules/rules.yaml';
  dataset.rules.buckets.forEach((bucket, idx) => {
    if (bucketIds.has(bucket.id)) {
      issues.push({
        code: 'DUPLICATE_ID',
        source: rulesSource,
        path: `buckets[${idx}].id`,
        message: translate(locale, 'safety.duplicateBucket', { id: bucket.id }),
      });
    } else {
      bucketIds.add(bucket.id);
    }
  });

  const validateModifierBucket = (mod: ModifierSpec, source: string, path: string): void => {
    if (!bucketIds.has(mod.bucket)) {
      issues.push({
        code: 'MISSING_REFERENCE',
        source,
        path: `${path}.bucket`,
        message: translate(locale, 'safety.undefinedBucket', {
          bucket: mod.bucket,
          modId: mod.id,
        }),
      });
    }
  };

  // 2. Convicts 整合性チェック
  for (const [convictId, convict] of Object.entries(dataset.convicts)) {
    const source = sources.convicts?.[convictId] ?? `convict:${convictId}`;
    const actionIds = new Set<string>();

    convict.actions.forEach((action, idx) => {
      if (actionIds.has(action.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `actions[${idx}].id`,
          message: translate(locale, 'safety.duplicateAction', {
            actionId: action.id,
            convictId: convict.id,
          }),
        });
      } else {
        actionIds.add(action.id);
      }
    });

    if (convict.ecb?.action_id && !actionIds.has(convict.ecb.action_id)) {
      issues.push({
        code: 'MISSING_REFERENCE',
        source,
        path: 'ecb.action_id',
        message: translate(locale, 'safety.missingEcbAction', {
          actionId: convict.ecb.action_id,
          convictId: convict.id,
        }),
      });
    }

    convict.listeners.forEach((listener, idx) => {
      if (listener.emit.action_id && !actionIds.has(listener.emit.action_id)) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `listeners[${idx}].emit.action_id`,
          message: translate(locale, 'safety.missingListenerAction', {
            listenerId: listener.id,
            actionId: listener.emit.action_id,
          }),
        });
      }
    });

    convict.mobile_tokens.forEach((tok, tIdx) => {
      tok.transfer_actions.forEach((ta, aIdx) => {
        if (!actionIds.has(ta.action_id)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `mobile_tokens[${tIdx}].transfer_actions[${aIdx}].action_id`,
            message: translate(locale, 'safety.missingListenerAction', {
              listenerId: tok.id,
              actionId: ta.action_id,
            }),
          });
        }
      });
    });

    (convict.state_markers ?? []).forEach((mk, mkIdx) => {
      mk.grant_actions.forEach((ga, aIdx) => {
        if (!actionIds.has(ga.action_id)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `state_markers[${mkIdx}].grant_actions[${aIdx}].action_id`,
            message: translate(locale, 'safety.missingListenerAction', {
              listenerId: mk.id,
              actionId: ga.action_id,
            }),
          });
        }
      });
      mk.mass_promote_actions.forEach((mp, aIdx) => {
        if (!actionIds.has(mp.action_id)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `state_markers[${mkIdx}].mass_promote_actions[${aIdx}].action_id`,
            message: translate(locale, 'safety.missingListenerAction', {
              listenerId: mk.id,
              actionId: mp.action_id,
            }),
          });
        }
      });
    });

    for (const item of collectConvictModifiers(convict)) {
      validateModifierBucket(item.mod, source, item.path);
    }

    convict.periodic_dots.forEach((dot, idx) => {
      if (dot.source_action_id && !actionIds.has(dot.source_action_id)) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `periodic_dots[${idx}].source_action_id`,
          message: translate(locale, 'safety.missingEcbAction', {
            actionId: dot.source_action_id,
            convictId: convict.id,
          }),
        });
      }
    });
  }

  // 3. Crimebrands / Chief Potestas / Modules のバケット参照チェック
  const crimebrandsSource = sources.crimebrands ?? 'data/master/crimebrands.yaml';
  for (const cb of Object.values(dataset.crimebrands)) {
    cb.modifiers.forEach((mod, idx) => {
      validateModifierBucket(mod, crimebrandsSource, `crimebrands[${cb.id}].modifiers[${idx}]`);
    });
    getStructuredCrimebrandTriggers(cb).forEach((trig, tIdx) => {
      trig.modifiers.forEach((mod, mIdx) => {
        validateModifierBucket(
          mod,
          crimebrandsSource,
          `crimebrands[${cb.id}].triggers[${tIdx}].modifiers[${mIdx}]`
        );
      });
    });
    cb.listeners.forEach((listener, idx) => {
      if (listener.emit.modifier) {
        validateModifierBucket(
          listener.emit.modifier,
          crimebrandsSource,
          `crimebrands[${cb.id}].listeners[${idx}].emit.modifier`
        );
      }
    });
  }

  const potestasSource = sources.chiefPotestas ?? 'data/master/chief_potestas.yaml';
  for (const pot of Object.values(dataset.chiefPotestas)) {
    pot.action.events.forEach((step, sIdx) => {
      step.effects.forEach((eff, eIdx) => {
        if (eff.type === 'buff') {
          validateModifierBucket(
            eff.modifier,
            potestasSource,
            `potestas[${pot.id}].action.events[${sIdx}].effects[${eIdx}].modifier`
          );
        } else if (eff.type === 'field') {
          eff.modifiers.forEach((mod, mIdx) => {
            validateModifierBucket(
              mod,
              potestasSource,
              `potestas[${pot.id}].action.events[${sIdx}].effects[${eIdx}].modifiers[${mIdx}]`
            );
          });
        }
      });
    });
  }

  const modulesSource = sources.modules ?? 'data/master/modules.yaml';
  for (const modSpec of Object.values(dataset.modules)) {
    modSpec.modifiers.forEach((mod, idx) => {
      validateModifierBucket(mod, modulesSource, `modules[${modSpec.id}].modifiers[${idx}]`);
    });
  }

  const reforgeExSource = sources.reforgeExAnchors ?? 'data/master/reforge_ex.yaml';
  for (const exAnchor of Object.values(dataset.reforgeExAnchors ?? {})) {
    exAnchor.modifiers.forEach((mod, mIdx) => {
      validateModifierBucket(mod, reforgeExSource, `ex_anchors[${exAnchor.id}].modifiers[${mIdx}]`);
    });
    (exAnchor.on_mark_reactions ?? []).forEach((rx, rxIdx) => {
      (rx.on_consume_buffs ?? []).forEach((entry, bIdx) => {
        validateModifierBucket(
          entry.modifier,
          reforgeExSource,
          `ex_anchors[${exAnchor.id}].on_mark_reactions[${rxIdx}].on_consume_buffs[${bIdx}].modifier`
        );
      });
      (rx.follow_up?.post_debuffs ?? []).forEach((pd, pdIdx) => {
        validateModifierBucket(
          pd.modifier,
          reforgeExSource,
          `ex_anchors[${exAnchor.id}].on_mark_reactions[${rxIdx}].follow_up.post_debuffs[${pdIdx}].modifier`
        );
      });
    });
  }

  // 4. Stages 盤面範囲・コア仕様・重複IDチェック
  for (const [stageId, stage] of Object.entries(dataset.stages)) {
    const source = sources.stages?.[stageId] ?? `stage:${stageId}`;
    const { cols, rows } = stage.grid;

    const seenBlocked = new Set<string>();
    stage.grid.blocked_tiles.forEach((pos, idx) => {
      if (!isTileInBounds(pos, cols, rows)) {
        issues.push({
          code: 'OUT_OF_BOUNDS',
          source,
          path: `grid.blocked_tiles[${idx}]`,
          message: translate(locale, 'safety.outOfBoundsTile', { x: pos.x, y: pos.y, cols, rows }),
        });
      }
      const key = `${pos.x},${pos.y}`;
      if (seenBlocked.has(key)) {
        issues.push({
          code: 'TILE_CONFLICT',
          source,
          path: `grid.blocked_tiles[${idx}]`,
          message: translate(locale, 'safety.duplicateBlockedTile', {
            stageId: stage.id,
            x: pos.x,
            y: pos.y,
          }),
        });
      } else {
        seenBlocked.add(key);
      }
    });

    const seenAllyBlocked = new Set<string>();
    (stage.grid.ally_blocked_tiles ?? []).forEach((pos, idx) => {
      if (!isTileInBounds(pos, cols, rows)) {
        issues.push({
          code: 'OUT_OF_BOUNDS',
          source,
          path: `grid.ally_blocked_tiles[${idx}]`,
          message: translate(locale, 'safety.outOfBoundsTile', { x: pos.x, y: pos.y, cols, rows }),
        });
      }
      const key = `${pos.x},${pos.y}`;
      if (seenBlocked.has(key)) {
        issues.push({
          code: 'TILE_CONFLICT',
          source,
          path: `grid.ally_blocked_tiles[${idx}]`,
          message: translate(locale, 'safety.conflictingTileType', {
            stageId: stage.id,
            x: pos.x,
            y: pos.y,
          }),
        });
      } else if (seenAllyBlocked.has(key)) {
        issues.push({
          code: 'TILE_CONFLICT',
          source,
          path: `grid.ally_blocked_tiles[${idx}]`,
          message: translate(locale, 'safety.duplicateAllyBlockedTile', {
            stageId: stage.id,
            x: pos.x,
            y: pos.y,
          }),
        });
      } else {
        seenAllyBlocked.add(key);
      }
    });

    stage.grid.spawn_tiles.forEach((pos, idx) => {
      if (!isTileInBounds(pos, cols, rows)) {
        issues.push({
          code: 'OUT_OF_BOUNDS',
          source,
          path: `grid.spawn_tiles[${idx}]`,
          message: translate(locale, 'safety.outOfBoundsSpawn', { x: pos.x, y: pos.y, cols, rows }),
        });
      }
    });

    if (stage.grid.chief_pos) {
      if (!isTileInBounds(stage.grid.chief_pos, cols, rows)) {
        issues.push({
          code: 'OUT_OF_BOUNDS',
          source,
          path: 'grid.chief_pos',
          message: translate(locale, 'safety.outOfBoundsChief', {
            x: stage.grid.chief_pos.x,
            y: stage.grid.chief_pos.y,
            cols,
            rows,
          }),
        });
      } else if (seenBlocked.has(`${stage.grid.chief_pos.x},${stage.grid.chief_pos.y}`)) {
        issues.push({
          code: 'TILE_CONFLICT',
          source,
          path: 'grid.chief_pos',
          message: translate(locale, 'safety.chiefOnBlockedTile', {
            stageId: stage.id,
            x: stage.grid.chief_pos.x,
            y: stage.grid.chief_pos.y,
          }),
        });
      }
    }

    const stageModifierIds = new Set<string>();
    stage.stage_modifiers.forEach((mod, idx) => {
      if (stageModifierIds.has(mod.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `stage_modifiers[${idx}].id`,
          message: translate(locale, 'safety.duplicateStageMod', {
            modId: mod.id,
            stageId: stage.id,
          }),
        });
      } else {
        stageModifierIds.add(mod.id);
      }
      validateModifierBucket(mod, source, `stage_modifiers[${idx}]`);
    });

    const waveIds = new Set<string>();
    const waveOrders = new Set<number>();
    (stage.waves ?? []).forEach((wave, wIdx) => {
      if (waveIds.has(wave.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `waves[${wIdx}].id`,
          message: translate(locale, 'safety.duplicateWaveId', {
            waveId: wave.id,
            stageId: stage.id,
          }),
        });
      } else {
        waveIds.add(wave.id);
      }
      if (waveOrders.has(wave.order)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `waves[${wIdx}].order`,
          message: translate(locale, 'safety.duplicateWaveOrder', {
            order: wave.order,
            stageId: stage.id,
          }),
        });
      } else {
        waveOrders.add(wave.order);
      }
    });

    const moveRecoveryIds = new Set<string>();
    (stage.move_recovery_events ?? []).forEach((mrEv, mrIdx) => {
      if (moveRecoveryIds.has(mrEv.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `move_recovery_events[${mrIdx}].id`,
          message: translate(locale, 'safety.duplicateMoveRecoveryId', {
            eventId: mrEv.id,
            stageId: stage.id,
          }),
        });
      } else {
        moveRecoveryIds.add(mrEv.id);
      }
      if (mrEv.wave_id !== undefined && !waveIds.has(mrEv.wave_id)) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `move_recovery_events[${mrIdx}].wave_id`,
          message: translate(locale, 'safety.undefinedMoveRecoveryWave', {
            eventId: mrEv.id,
            stageId: stage.id,
            waveId: mrEv.wave_id,
          }),
        });
      }
      if (
        mrEv.requires_stage_buff_id !== undefined &&
        !stageModifierIds.has(mrEv.requires_stage_buff_id)
      ) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `move_recovery_events[${mrIdx}].requires_stage_buff_id`,
          message: translate(locale, 'safety.undefinedMoveRecoveryBuff', {
            eventId: mrEv.id,
            stageId: stage.id,
            buffId: mrEv.requires_stage_buff_id,
          }),
        });
      }
    });

    const enemyIds = new Set<string>();
    stage.enemies.forEach((enemy, eIdx) => {
      if (enemyIds.has(enemy.instance_id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `enemies[${eIdx}].instance_id`,
          message: translate(locale, 'safety.duplicateEnemy', {
            enemyId: enemy.instance_id,
            stageId: stage.id,
          }),
        });
      } else {
        enemyIds.add(enemy.instance_id);
      }

      if (enemy.wave_id !== undefined && !waveIds.has(enemy.wave_id)) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `enemies[${eIdx}].wave_id`,
          message: translate(locale, 'safety.undefinedEnemyWave', {
            enemyId: enemy.instance_id,
            waveId: enemy.wave_id,
          }),
        });
      }

      issues.push(
        ...validateCoreSpecConsistency(
          enemy.core_spec,
          source,
          `enemies[${eIdx}].core_spec`,
          locale
        )
      );

      checkFootprintInBounds(
        enemy.spawn.pos,
        enemy.size,
        enemy.footprint,
        stage,
        source,
        `enemies[${eIdx}].spawn.pos`,
        issues,
        locale
      );

      enemy.path.forEach((kf, pIdx) => {
        checkFootprintInBounds(
          kf.pos,
          enemy.size,
          enemy.footprint,
          stage,
          source,
          `enemies[${eIdx}].path[${pIdx}].pos`,
          issues,
          locale
        );
      });
    });
  }

  // 5. Rosters クロスリファレンスチェック（独立 Roster YAML と Chart インライン roster の共通検証）
  const validatedRosterRefs = new Set<RosterFile>();
  const validateSingleRoster = (roster: RosterFile, source: string, pathPrefix: string): void => {
    if (validatedRosterRefs.has(roster)) return;
    validatedRosterRefs.add(roster);
    const p = (sub: string) => (pathPrefix ? `${pathPrefix}${sub}` : sub);
    const seenConvicts = new Set<string>();

    // 編成が装備する 1 戦闘 1 種類の局長権能 ID の実在性を検証する
    if (roster.chief_potestas !== undefined && !dataset.chiefPotestas[roster.chief_potestas]) {
      issues.push({
        code: 'MISSING_REFERENCE',
        source,
        path: p('chief_potestas'),
        message: translate(locale, 'safety.undefinedRosterPotestas', {
          potestasId: roster.chief_potestas,
          rosterId: roster.id,
        }),
      });
    }

    roster.entries.forEach((entry, idx) => {
      if (seenConvicts.has(entry.convict_id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: p(`entries[${idx}].convict_id`),
          message: translate(locale, 'safety.duplicateConvict', {
            convictId: entry.convict_id,
            rosterId: roster.id,
          }),
        });
      } else {
        seenConvicts.add(entry.convict_id);
      }

      const convict = dataset.convicts[entry.convict_id];
      if (!convict) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: p(`entries[${idx}].convict_id`),
          message: translate(locale, 'safety.undefinedConvict', {
            convictId: entry.convict_id,
            rosterId: roster.id,
          }),
        });
        return;
      }

      const recIds = new Set(convict.reconstructions.map((r) => r.node_id));
      entry.reconstructions.forEach((nodeId, rIdx) => {
        if (!recIds.has(nodeId)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: p(`entries[${idx}].reconstructions[${rIdx}]`),
            message: translate(locale, 'safety.undefinedReconstruction', {
              nodeId,
              convictId: entry.convict_id,
            }),
          });
        }
      });

      // 汎用再構築（Reforge）の段階・アンカー・排他グループ・汎用 EX・コスト上限検証
      const reforgeIssues = validateUnitReforge(convict, entry, dataset.reforgeExAnchors);
      for (const rIssue of reforgeIssues) {
        switch (rIssue.code) {
          case 'REFORGE_UNSUPPORTED':
            issues.push({
              code: 'REFORGE_UNSUPPORTED',
              source,
              path: p(`entries[${idx}].reforge`),
              message: translate(locale, 'safety.reforgeUnsupported', {
                convictId: entry.convict_id,
              }),
            });
            break;
          case 'REFORGE_UNKNOWN_ANCHOR':
            issues.push({
              code: 'REFORGE_UNKNOWN_ANCHOR',
              source,
              path: p(`entries[${idx}].reforge.selected_anchor_ids`),
              message: translate(locale, 'safety.reforgeUnknownAnchor', {
                convictId: entry.convict_id,
                anchorId: rIssue.anchorId ?? '',
              }),
            });
            break;
          case 'REFORGE_DUPLICATE_ANCHOR':
            issues.push({
              code: 'DUPLICATE_ID',
              source,
              path: p(`entries[${idx}].reforge.selected_anchor_ids`),
              message: translate(locale, 'safety.reforgeDuplicateAnchor', {
                convictId: entry.convict_id,
                anchorId: rIssue.anchorId ?? '',
              }),
            });
            break;
          case 'REFORGE_ANCHOR_STAGE_LOCKED':
            issues.push({
              code: 'REFORGE_ANCHOR_STAGE_LOCKED',
              source,
              path: p(`entries[${idx}].reforge.selected_anchor_ids`),
              message: translate(locale, 'safety.reforgeAnchorStageLocked', {
                convictId: entry.convict_id,
                anchorId: rIssue.anchorId ?? '',
                requiredStage: rIssue.requiredStage ?? 1,
                currentStage: rIssue.currentStage ?? 0,
              }),
            });
            break;
          case 'REFORGE_EXCLUSIVE_GROUP_CONFLICT':
            issues.push({
              code: 'REFORGE_EXCLUSIVE_GROUP_CONFLICT',
              source,
              path: p(`entries[${idx}].reforge.selected_anchor_ids`),
              message: translate(locale, 'safety.reforgeExclusiveConflict', {
                convictId: entry.convict_id,
                anchorId: rIssue.anchorId ?? '',
                group: rIssue.exclusiveGroup ?? '',
              }),
            });
            break;
          case 'REFORGE_UNKNOWN_EX_ANCHOR':
            issues.push({
              code: 'REFORGE_UNKNOWN_EX_ANCHOR',
              source,
              path: p(`entries[${idx}].reforge.selected_ex_anchor_ids`),
              message: translate(locale, 'safety.reforgeUnknownExAnchor', {
                convictId: entry.convict_id,
                exAnchorId: rIssue.exAnchorId ?? '',
              }),
            });
            break;
          case 'REFORGE_DUPLICATE_EX_ANCHOR':
            issues.push({
              code: 'DUPLICATE_ID',
              source,
              path: p(`entries[${idx}].reforge.selected_ex_anchor_ids`),
              message: translate(locale, 'safety.reforgeDuplicateExAnchor', {
                convictId: entry.convict_id,
                exAnchorId: rIssue.exAnchorId ?? '',
              }),
            });
            break;
          case 'REFORGE_EX_STAGE_LOCKED':
            issues.push({
              code: 'REFORGE_EX_STAGE_LOCKED',
              source,
              path: p(`entries[${idx}].reforge.selected_ex_anchor_ids`),
              message: translate(locale, 'safety.reforgeExStageLocked', {
                convictId: entry.convict_id,
                exAnchorId: rIssue.exAnchorId ?? '',
                requiredStage: rIssue.requiredStage ?? 1,
                currentStage: rIssue.currentStage ?? 0,
              }),
            });
            break;
          case 'REFORGE_EX_TENDENCY_MISMATCH':
            issues.push({
              code: 'REFORGE_EX_TENDENCY_MISMATCH',
              source,
              path: p(`entries[${idx}].reforge.selected_ex_anchor_ids`),
              message: translate(locale, 'safety.reforgeExTendencyMismatch', {
                convictId: entry.convict_id,
                exAnchorId: rIssue.exAnchorId ?? '',
                tendency: rIssue.convictTendency
                  ? getTendencyLabel(rIssue.convictTendency, locale)
                  : '',
                allowed: (rIssue.allowedTendencies ?? [])
                  .map((td) => getTendencyLabel(td, locale))
                  .join(' / '),
              }),
            });
            break;
          case 'REFORGE_EX_LIMIT_EXCEEDED':
            issues.push({
              code: 'REFORGE_EX_LIMIT_EXCEEDED',
              source,
              path: p(`entries[${idx}].reforge.selected_ex_anchor_ids`),
              message: translate(locale, 'safety.reforgeExLimitExceeded', {
                convictId: entry.convict_id,
                exAnchorId: rIssue.exAnchorId ?? '',
                max: rIssue.maxExAnchors ?? 1,
              }),
            });
            break;
          case 'REFORGE_COST_EXCEEDED':
            issues.push({
              code: 'REFORGE_COST_EXCEEDED',
              source,
              path: p(`entries[${idx}].reforge.selected_anchor_ids`),
              message: translate(locale, 'safety.reforgeCostExceeded', {
                convictId: entry.convict_id,
                usedCost: rIssue.usedCost ?? 0,
                maxCost: rIssue.maxCost ?? 0,
              }),
            });
            break;
        }
      }

      const seenCrimebrands = new Set<string>();
      const occupiedSlots = new Map<number, string>();
      entry.crimebrands.forEach((cbId, cIdx) => {
        if (seenCrimebrands.has(cbId)) {
          issues.push({
            code: 'DUPLICATE_ID',
            source,
            path: p(`entries[${idx}].crimebrands[${cIdx}]`),
            message: translate(locale, 'safety.duplicateCrimebrand', {
              cbId,
              convictId: entry.convict_id,
            }),
          });
          return;
        }
        seenCrimebrands.add(cbId);

        const cbSpec = dataset.crimebrands[cbId];
        if (!cbSpec) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: p(`entries[${idx}].crimebrands[${cIdx}]`),
            message: translate(locale, 'safety.undefinedCrimebrand', {
              cbId,
              convictId: entry.convict_id,
            }),
          });
          return;
        }

        const slots = cbSpec.slots.length > 0 ? cbSpec.slots : [1, 2, 3];
        for (const slot of slots) {
          const prevCbId = occupiedSlots.get(slot);
          if (prevCbId !== undefined) {
            issues.push({
              code: 'CRIMEBRAND_SLOT_CONFLICT',
              source,
              path: p(`entries[${idx}].crimebrands[${cIdx}]`),
              message: translate(locale, 'safety.crimebrandSlotConflict', {
                cbId,
                otherCbId: prevCbId,
                slot,
                convictId: entry.convict_id,
              }),
            });
            break;
          }
          occupiedSlots.set(slot, cbId);
        }
      });
    });
  };

  for (const [rosterId, roster] of Object.entries(dataset.rosters)) {
    const source = sources.rosters?.[rosterId] ?? `roster:${rosterId}`;
    validateSingleRoster(roster, source, '');
  }

  // 6. Charts クロスリファレンス・座標境界・循環参照チェック
  for (const [chartId, chart] of Object.entries(dataset.charts)) {
    const source = sources.charts?.[chartId] ?? `chart:${chartId}`;
    const stage = dataset.stages[chart.stage_id];
    if (chart.roster) {
      validateSingleRoster(chart.roster, source, 'roster.');
    }
    const roster = resolveChartRoster(dataset, chart);

    if (!stage) {
      issues.push({
        code: 'MISSING_REFERENCE',
        source,
        path: 'stage_id',
        message: translate(locale, 'safety.undefinedStage', {
          stageId: chart.stage_id,
          chartId: chart.id,
        }),
      });
    }

    if (!roster) {
      issues.push({
        code: 'MISSING_REFERENCE',
        source,
        path: 'roster_id',
        message: translate(locale, 'safety.undefinedRoster', {
          rosterId: chart.roster_id,
          chartId: chart.id,
        }),
      });
    }

    // selected_buffs は参照先ステージの stage_modifiers[*].id に実在することを確認する
    if (stage) {
      const stageBuffIds = new Set(stage.stage_modifiers.map((m) => m.id));
      chart.selected_buffs.forEach((buffId, bIdx) => {
        if (!stageBuffIds.has(buffId)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `selected_buffs[${bIdx}]`,
            message: translate(locale, 'safety.undefinedStageBuff', {
              buffId,
              chartId: chart.id,
              stageId: stage.id,
            }),
          });
        }
      });
    }

    // selected_modules はマスタ modules.yaml に実在することを確認する
    chart.selected_modules.forEach((modId, mIdx) => {
      if (!dataset.modules[modId]) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `selected_modules[${mIdx}]`,
          message: translate(locale, 'safety.undefinedModule', {
            modId,
            chartId: chart.id,
          }),
        });
      }
    });

    const rosterUnitIds = new Set(roster ? roster.entries.map((e) => e.convict_id) : []);
    const stageEnemyIds = new Set(stage ? stage.enemies.map((e) => e.instance_id) : []);
    const stageWaveIds = new Set(stage?.waves ? stage.waves.map((w) => w.id) : []);

    // enemy_defeats / wave_clears の参照先敵ID・Wave ID の実在性を検証する
    if (stage && chart.enemy_defeats) {
      for (const enemyId of Object.keys(chart.enemy_defeats)) {
        if (!stageEnemyIds.has(enemyId)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `enemy_defeats.${enemyId}`,
            message: translate(locale, 'safety.undefinedDefeatEnemy', {
              chartId: chart.id,
              stageId: stage.id,
              enemyId,
            }),
          });
        }
      }
    }

    if (stage && chart.wave_clears) {
      for (const waveId of Object.keys(chart.wave_clears)) {
        if (!stageWaveIds.has(waveId)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `wave_clears.${waveId}`,
            message: translate(locale, 'safety.undefinedClearWave', {
              chartId: chart.id,
              stageId: stage.id,
              waveId,
            }),
          });
        }
      }
    }

    for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
      if (!dataset.convicts[unitId]) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `initial_positions.${unitId}`,
          message: translate(locale, 'safety.undefinedInitialConvict', { unitId }),
        });
      } else if (roster && !rosterUnitIds.has(unitId)) {
        issues.push({
          code: 'MISSING_REFERENCE',
          source,
          path: `initial_positions.${unitId}`,
          message: translate(locale, 'safety.initialNotInRoster', {
            unitId,
            rosterId: roster.id,
          }),
        });
      }

      if (stage && !isTileInBounds(pos, stage.grid.cols, stage.grid.rows)) {
        issues.push({
          code: 'OUT_OF_BOUNDS',
          source,
          path: `initial_positions.${unitId}`,
          message: translate(locale, 'safety.outOfBoundsInitial', {
            x: pos.x,
            y: pos.y,
            cols: stage.grid.cols,
            rows: stage.grid.rows,
            stageId: stage.id,
          }),
        });
      }
    }

    const commandIds = new Set<string>();
    chart.commands.forEach((cmd, idx) => {
      if (commandIds.has(cmd.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          source,
          path: `commands[${idx}].id`,
          message: translate(locale, 'safety.duplicateCommand', {
            cmdId: cmd.id,
            chartId: chart.id,
          }),
        });
      } else {
        commandIds.add(cmd.id);
      }

      if (cmd.actor === 'chief') {
        if (cmd.summon_id) {
          issues.push({
            code: 'INVALID_SUMMON_COMMAND',
            source,
            path: `commands[${idx}].summon_id`,
            message: translate(locale, 'safety.summonMoveChiefUnsupported', {
              summonId: cmd.summon_id,
              cmdId: cmd.id,
            }),
          });
        }
        if (stage && !stage.chief_enabled) {
          issues.push({
            code: 'CHIEF_DISABLED',
            source,
            path: `commands[${idx}].actor`,
            message: translate(locale, 'safety.chiefDisabled', { stageId: stage.id }),
          });
        }
        if (!dataset.chiefPotestas[cmd.action_id]) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `commands[${idx}].action_id`,
            message: translate(locale, 'safety.undefinedPotestas', { actionId: cmd.action_id }),
          });
        }
      } else {
        const convict = dataset.convicts[cmd.actor];
        if (!convict) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `commands[${idx}].actor`,
            message: translate(locale, 'safety.undefinedCommandConvict', {
              actor: cmd.actor,
              cmdId: cmd.id,
            }),
          });
        } else {
          if (roster && !rosterUnitIds.has(cmd.actor)) {
            issues.push({
              code: 'MISSING_REFERENCE',
              source,
              path: `commands[${idx}].actor`,
              message: translate(locale, 'safety.actorNotInRoster', {
                actor: cmd.actor,
                rosterId: roster.id,
              }),
            });
          }
          if (cmd.summon_id) {
            if (cmd.action_id !== 'move') {
              issues.push({
                code: 'INVALID_SUMMON_COMMAND',
                source,
                path: `commands[${idx}].summon_id`,
                message: translate(locale, 'safety.summonIdOnlyOnMove', {
                  summonId: cmd.summon_id,
                  actionId: cmd.action_id,
                  cmdId: cmd.id,
                }),
              });
            }
            const summonSpec = resolveConvictSummonSpec(convict, cmd.summon_id);
            if (!summonSpec) {
              issues.push({
                code: 'MISSING_REFERENCE',
                source,
                path: `commands[${idx}].summon_id`,
                message: translate(locale, 'safety.undefinedCommandSummon', {
                  actor: cmd.actor,
                  summonId: cmd.summon_id,
                  cmdId: cmd.id,
                }),
              });
            }
          }
          if (cmd.action_id !== 'move') {
            const hasAction = convict.actions.some((a) => a.id === cmd.action_id);
            if (!hasAction) {
              issues.push({
                code: 'MISSING_REFERENCE',
                source,
                path: `commands[${idx}].action_id`,
                message: translate(locale, 'safety.undefinedAction', {
                  actionId: cmd.action_id,
                  actor: cmd.actor,
                }),
              });
            } else if (roster) {
              const rEntry = roster.entries.find((e) => e.convict_id === cmd.actor);
              const lockInfo = isActionLockedByReforge(
                convict,
                rEntry,
                cmd.action_id,
                dataset.reforgeExAnchors
              );
              if (lockInfo.locked) {
                issues.push({
                  code: 'REFORGE_ACTION_LOCKED',
                  source,
                  path: `commands[${idx}].action_id`,
                  message: translate(locale, 'safety.reforgeActionLocked', {
                    actionId: cmd.action_id,
                    actor: cmd.actor,
                    anchors: lockInfo.requiredAnchorIds.join(', '),
                  }),
                });
              }
            }
          }
        }
      }

      if (cmd.target_pos && stage) {
        if (!isTileInBounds(cmd.target_pos, stage.grid.cols, stage.grid.rows)) {
          issues.push({
            code: 'OUT_OF_BOUNDS',
            source,
            path: `commands[${idx}].target_pos`,
            message: translate(locale, 'safety.outOfBoundsTarget', {
              x: cmd.target_pos.x,
              y: cmd.target_pos.y,
              cols: stage.grid.cols,
              rows: stage.grid.rows,
            }),
          });
        }
      }

      if (cmd.target_unit && stage) {
        const isKnownEnemy = stageEnemyIds.has(cmd.target_unit);
        const isKnownAlly = rosterUnitIds.has(cmd.target_unit);
        if (!isKnownEnemy && !isKnownAlly) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `commands[${idx}].target_unit`,
            message: translate(locale, 'safety.undefinedTargetUnit', {
              targetUnit: cmd.target_unit,
              cmdId: cmd.id,
            }),
          });
        }
      }
    });

    chart.commands.forEach((cmd, idx) => {
      cmd.depends_on.forEach((depId, dIdx) => {
        if (!commandIds.has(depId)) {
          issues.push({
            code: 'MISSING_REFERENCE',
            source,
            path: `commands[${idx}].depends_on[${dIdx}]`,
            message: translate(locale, 'safety.undefinedDependsOn', {
              cmdId: cmd.id,
              depId,
            }),
          });
        }
      });
    });

    issues.push(...detectDependencyCycles(chart.commands, source, locale));
  }

  return issues;
}
