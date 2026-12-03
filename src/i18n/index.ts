// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 純粋 TypeScript の i18n 公開バレル（React/DOM 非依存のため src/engine/・src/safety/ からも安全に参照可能）。
export * from './types.ts';
export * from './resolve.ts';
export { jaMessages, type MessageKey } from './locales/ja.ts';
export { enMessages } from './locales/en.ts';
