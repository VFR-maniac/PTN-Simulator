// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useRef, useState } from 'react';
import { formatSafetyIssues, type SafetyValidationIssue } from '../safety/safety_guard.ts';

export interface ErrorPanelProps {
  title: string;
  issues: readonly SafetyValidationIssue[];
  onDismiss?: () => void;
  onResetBundled?: () => void;
  variant?: 'banner' | 'full';
}

export function ErrorPanel({
  title,
  issues,
  onDismiss,
  onResetBundled,
  variant = 'banner',
}: ErrorPanelProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const text = formatSafetyIssues(issues);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
    } catch {
      setCopied(false);
    }
  };

  const containerClass = variant === 'full' ? 'error-panel-card' : 'error-banner';

  return (
    <section role="alert" className={containerClass}>
      <div className="error-header">
        <h2 className="error-title">
          {title}（{issues.length} 件）
        </h2>
        <div className="header-group">
          <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleCopy()}>
            {copied ? 'コピー済み' : 'エラー文をコピー'}
          </button>
          {onResetBundled && (
            <button type="button" className="btn btn-sm" onClick={onResetBundled}>
              初期データへ戻す
            </button>
          )}
          {onDismiss && (
            <button type="button" className="btn btn-sm" onClick={onDismiss}>
              閉じる
            </button>
          )}
        </div>
      </div>

      <div className="error-list">
        {issues.map((issue, idx) => (
          <div key={`${issue.code}-${issue.source}-${issue.path}-${idx}`} className="error-item">
            <div className="error-item-meta">
              <span className="badge badge-error">{issue.code}</span>
              <span style={{ color: '#bae6fd' }}>{issue.source}</span>
              <span style={{ color: '#fde68a' }}>{issue.path}</span>
            </div>
            <div style={{ color: '#ffe4e6', wordBreak: 'break-word' }}>{issue.message}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
