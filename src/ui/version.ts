// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import packageJson from '../../package.json';

// package.json の version を唯一の正本として UI 表示へ自動同期する
export const APP_VERSION: string = packageJson.version;
