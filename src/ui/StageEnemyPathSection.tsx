// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useMemo } from 'react';
import { formatRemainingTime, type SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  resolveEnemyFootprintDims,
  type EnemyInstance,
  type Stage,
} from '../schema/index.ts';
import {
  checkEnemyPathBlockedCollision,
  type EnemyPathPointInput,
  type EnemyPathPointPatch,
} from './stage_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';

export interface StageEnemyPathSectionProps {
  sim: SimulationTimeline;
  draftStage: Stage;
  enemy: EnemyInstance;
  isPickingPathPoint: boolean;
  onTogglePickPathPoint: () => void;
  onAddPathPoint: (enemyId: string, input?: EnemyPathPointInput) => void;
  onUpdatePathPoint: (enemyId: string, pointIndex: number, patch: EnemyPathPointPatch) => void;
  onRemovePathPoint: (enemyId: string, pointIndex: number) => void;
  onClearPath: (enemyId: string) => void;
}

export function StageEnemyPathSection({
  sim,
  draftStage,
  enemy,
  isPickingPathPoint,
  onTogglePickPathPoint,
  onAddPathPoint,
  onUpdatePathPoint,
  onRemovePathPoint,
  onClearPath,
}: StageEnemyPathSectionProps) {
  const { t } = useLocale();
  const tooltip = useTooltip();

  const { cols, rows } = draftStage.grid;
  const dims = resolveEnemyFootprintDims(enemy);
  const maxX = Math.max(0, cols - dims.w);
  const maxY = Math.max(0, rows - dims.h);
  const fps = sim.fps;
  const timeLimitF = draftStage.time_limit_f;

  const blockedCheck = useMemo(
    () => checkEnemyPathBlockedCollision(draftStage, enemy),
    [draftStage, enemy]
  );
  const blockedPointSet = useMemo(
    () => new Set(blockedCheck.blockedPointIndices),
    [blockedCheck.blockedPointIndices]
  );

  const formatFrameRem = (f: number): string =>
    t('stageEditor.frameTimeReadout', {
      rem: formatRemainingTime(Math.max(0, f), timeLimitF, fps),
    });

  return (
    <div className="stage-subsection">
      <div className="stage-path-head">
        <div className="stage-subsection-title">
          {t('stageEditor.pathSectionTitle', { count: enemy.path.length })}
        </div>
        <div className="stage-path-actions">
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => onAddPathPoint(enemy.instance_id)}
            {...tooltip.bind({
              title: t('stageEditor.addPathPointBtn'),
              lines: [t('stageEditor.addPathPointTip')],
              accent: 'cyan',
            })}
          >
            {t('stageEditor.addPathPointBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-xs${isPickingPathPoint ? ' btn-primary' : ''}`}
            onClick={onTogglePickPathPoint}
            {...tooltip.bind({
              title: t('stageEditor.pickPathPointBtn'),
              lines: [t('stageEditor.pickPathPointTip')],
              accent: 'amber',
            })}
          >
            {isPickingPathPoint
              ? t('stageEditor.pickPathPointActiveBtn')
              : t('stageEditor.pickPathPointBtn')}
          </button>
          {enemy.path.length > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-danger"
              onClick={() => onClearPath(enemy.instance_id)}
              {...tooltip.bind({
                title: t('stageEditor.clearPathBtn'),
                lines: [t('stageEditor.clearPathTip')],
                accent: 'dmg',
              })}
            >
              {t('stageEditor.clearPathBtn')}
            </button>
          )}
        </div>
      </div>

      {blockedCheck.hasBlockedCollision && (
        <div className="stage-path-warning" role="alert">
          {t('stageEditor.pathBlockedWarning')}
        </div>
      )}

      {isPickingPathPoint && (
        <div className="stage-paint-active-hint">{t('stageEditor.pickPathActiveHint')}</div>
      )}

      {enemy.path.length === 0 ? (
        <div className="stage-empty-note">{t('stageEditor.noPathPoints')}</div>
      ) : (
        <div className="stage-path-list">
          {enemy.path.map((kf, idx) => {
            const isBlocked = blockedPointSet.has(idx);
            return (
              <div
                key={`${idx}-${kf.f}`}
                className={`stage-path-row${idx === 0 ? ' is-origin' : ''}${isBlocked ? ' is-blocked-hit' : ''}`}
              >
                <span
                  className={`stage-path-index${idx === 0 ? ' is-origin' : ''}${isBlocked ? ' is-blocked-hit' : ''}`}
                  {...tooltip.bind({
                    title:
                      idx === 0
                        ? t('stageEditor.pathOriginTip')
                        : t('stageEditor.pathWaypointTip', { index: idx + 1 }),
                    accent: isBlocked ? 'dmg' : idx === 0 ? 'amber' : 'cyan',
                  })}
                >
                  {idx + 1}
                </span>

                <label className="stage-expose-mini">
                  <span>{t('stageEditor.pathFrameLabel')}</span>
                  <input
                    type="number"
                    min={0}
                    max={timeLimitF}
                    step={1}
                    className="stage-input stage-input-mini"
                    value={kf.f}
                    onChange={(e) =>
                      onUpdatePathPoint(enemy.instance_id, idx, {
                        f: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <span className="stage-frame-readout">{formatFrameRem(kf.f)}</span>

                <label className="stage-expose-mini">
                  <span>X</span>
                  <input
                    type="number"
                    min={0}
                    max={maxX}
                    step={1}
                    className="stage-input stage-input-tiny"
                    value={kf.pos.x}
                    onChange={(e) =>
                      onUpdatePathPoint(enemy.instance_id, idx, {
                        pos: { x: Number(e.target.value), y: kf.pos.y },
                      })
                    }
                  />
                </label>

                <label className="stage-expose-mini">
                  <span>Y</span>
                  <input
                    type="number"
                    min={0}
                    max={maxY}
                    step={1}
                    className="stage-input stage-input-tiny"
                    value={kf.pos.y}
                    onChange={(e) =>
                      onUpdatePathPoint(enemy.instance_id, idx, {
                        pos: { x: kf.pos.x, y: Number(e.target.value) },
                      })
                    }
                  />
                </label>

                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  aria-label={t('stageEditor.removePathPointTip')}
                  onClick={() => onRemovePathPoint(enemy.instance_id, idx)}
                  {...tooltip.bind({
                    title: t('stageEditor.removePathPointTip'),
                    accent: 'dmg',
                  })}
                >
                  {t('stageEditor.removePathPointBtn')}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
