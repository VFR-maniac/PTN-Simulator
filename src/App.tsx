// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef, useState } from 'react';
import { loadBundledDataset } from './data/loader.ts';
import { formatSafetyIssues } from './safety/safety_guard.ts';

export function App() {
  const datasetResult = useMemo(() => loadBundledDataset(), []);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyErrors = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#0f1117',
        color: '#e6eaf2',
        fontFamily: '"BIZ UDPGothic", "Meiryo UI", "Yu Gothic UI", sans-serif',
        padding: '24px',
        boxSizing: 'border-box',
      }}
    >
      <header
        style={{
          borderBottom: '1px solid #2b3242',
          paddingBottom: '12px',
          marginBottom: '20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <h1 style={{ margin: 0, fontSize: '1.35rem', letterSpacing: '0.02em' }}>
          ptn_simulator <span style={{ fontSize: '0.85rem', color: '#8ea0c0' }}>v0.1.0</span>
        </h1>
        <span style={{ fontSize: '0.85rem', color: '#9fb0cc' }}>
          15fps Tactical Timeline Foundation — Static SPA
        </span>
      </header>

      {!datasetResult.ok ? (
        <section
          role="alert"
          style={{
            backgroundColor: '#25151a',
            border: '1px solid #8c2f39',
            borderRadius: '8px',
            padding: '16px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '12px',
            }}
          >
            <h2 style={{ margin: 0, fontSize: '1.05rem', color: '#ffb3ba' }}>
              YAML 検証エラー ({datasetResult.issues.length} 件)
            </h2>
            <button
              type="button"
              onClick={() => void handleCopyErrors(formatSafetyIssues(datasetResult.issues))}
              style={{
                backgroundColor: '#3a2026',
                color: '#ffe3e6',
                border: '1px solid #8c2f39',
                borderRadius: '4px',
                padding: '6px 12px',
                cursor: 'pointer',
              }}
            >
              {copied ? 'コピー済み' : 'エラー詳細をコピー'}
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: '0.85rem',
              lineHeight: 1.5,
            }}
          >
            {formatSafetyIssues(datasetResult.issues)}
          </pre>
        </section>
      ) : (
        <main style={{ display: 'grid', gap: '16px', maxWidth: '960px' }}>
          <section
            style={{
              backgroundColor: '#161b24',
              border: '1px solid #2b3242',
              borderRadius: '8px',
              padding: '16px',
            }}
          >
            <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem', color: '#9ad1ff' }}>
              バンドル YAML データ検証サマリ（全検査合格）
            </h2>
            <dl
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '12px',
                margin: 0,
              }}
            >
              <div>
                <dt style={{ fontSize: '0.8rem', color: '#8ea0c0' }}>基準 FPS / 乗区数</dt>
                <dd style={{ margin: '4px 0 0', fontSize: '1.1rem', fontWeight: 700 }}>
                  {datasetResult.data.rules.fps} fps / {datasetResult.data.rules.buckets.length}
                </dd>
              </div>
              <div>
                <dt style={{ fontSize: '0.8rem', color: '#8ea0c0' }}>コンビクト</dt>
                <dd style={{ margin: '4px 0 0', fontSize: '1.1rem', fontWeight: 700 }}>
                  {Object.keys(datasetResult.data.convicts).length}
                </dd>
              </div>
              <div>
                <dt style={{ fontSize: '0.8rem', color: '#8ea0c0' }}>汎用刻印 / 局長権能</dt>
                <dd style={{ margin: '4px 0 0', fontSize: '1.1rem', fontWeight: 700 }}>
                  {Object.keys(datasetResult.data.crimebrands).length} /{' '}
                  {Object.keys(datasetResult.data.chiefPotestas).length}
                </dd>
              </div>
              <div>
                <dt style={{ fontSize: '0.8rem', color: '#8ea0c0' }}>ステージ / 編成 / チャート</dt>
                <dd style={{ margin: '4px 0 0', fontSize: '1.1rem', fontWeight: 700 }}>
                  {Object.keys(datasetResult.data.stages).length} /{' '}
                  {Object.keys(datasetResult.data.rosters).length} /{' '}
                  {Object.keys(datasetResult.data.charts).length}
                </dd>
              </div>
            </dl>
          </section>

          <section
            style={{
              backgroundColor: '#161b24',
              border: '1px solid #2b3242',
              borderRadius: '8px',
              padding: '16px',
            }}
          >
            <h2 style={{ margin: '0 0 10px', fontSize: '1rem', color: '#9ad1ff' }}>
              読み込み済みチャート一覧
            </h2>
            <ul style={{ margin: 0, paddingLeft: '20px', lineHeight: 1.7 }}>
              {Object.values(datasetResult.data.charts).map((chart) => (
                <li key={chart.id}>
                  <strong>{chart.name}</strong> (<code>{chart.id}</code>) — stage:{' '}
                  <code>{chart.stage_id}</code> / roster: <code>{chart.roster_id}</code> / commands:{' '}
                  {chart.commands.length}
                </li>
              ))}
            </ul>
          </section>
        </main>
      )}
    </div>
  );
}

export default App;
