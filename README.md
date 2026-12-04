# ptn_simulator

『無期迷途（Path to Nowhere）』の戦術タイムラインを **15fps 整数フレーム基準** で解析・検証・可視化・共有するための静的 Web アプリケーション（SPA）です。

- **完全クライアントサイド動作**：外部 API 通信やバックエンドを必要とせず、ローカル環境および GitHub Pages 上で自己完結して動作します。
- **計算根拠の全開示**：乗区ごとの合算・乗算・MAX 参照による破棄理由・条件未達理由・希釈後の実質伸び率を構造化して可視化する設計を採用しています。
- **オープンデータ分離＆多言語対応（i18n）**：計算ルール・マスタ定義・ステージ・育成スナップショット・戦術チャートを 5 層の YAML ファイルに分離し、単一文字列 YAML 互換を保ったままインライン多言語マップ（`{ ja, en, ... }`）とヘッダからの即時 `JA / EN` 切替に対応します。

---

## クイックスタート

Node.js（LTS 推奨）および npm がインストールされた環境で以下を実行します。

```bash
# 依存パッケージのインストール
npm install

# 開発サーバの起動（Vite HMR / 既定 URL: http://localhost:5732/）
npm run dev

# 単体テストの実行（Vitest）
npm test

# 型チェックおよび静的サイトの本番ビルド（dist/ 出力）
npm run build

# ビルド済み静的ファイルのローカルプレビュー（既定 URL: http://localhost:5732/）
npm run preview
```

ローカル開発サーバ（`npm run dev`）およびプレビューサーバ（`npm run preview`）は既定で **`http://localhost:5732/`** で起動します（ポート競合時は Vite 標準フォールバック）。またビルド成果物（`dist/`）は `base: './'` 設定によりサブパス配信（GitHub Pages 等）に対応しています。

---

## ライセンスと権利表記方針

- 本リポジトリのソースコードは **ISC License**（`Copyright (c) 2026 Yusuke Nakamura`）の下で提供されます。詳細は `LICENSE` を参照してください。
- **公式ゲームアセット非同梱**：ゲーム本編の立ち絵・アイコン・スプライト・BGM・効果音などの公式画像／音声アセットは一切同梱しません。ユニット・敵・ギミックはテキスト、特化カラー、および自作 SVG 図形のみで表現します。
- 依存パッケージはパーミッシブ系ライセンス（MIT / ISC / Apache-2.0 / BSD）のみに限定しています。

---

## リポジトリ構成

```text
ptn_simulator/
├── .github/workflows/deploy.yml  # GitHub Pages 静的デプロイ用ワークフロー
├── LICENSE                       # ISC License
├── README.md                     # 総合案内図（本ファイル）
├── SPEC.md                       # 全体設計憲法・コア不変条件・仕様書索引
├── index.html                    # SPA エントリ HTML
├── package.json                  # 依存関係・npm スクリプト定義
├── tsconfig.json                 # TypeScript strict 設定
├── vite.config.ts                # Vite / Vitest 統合設定（base: './'、dev/preview ポート 5732、vendor・アプリ責務別チャンク分離）
├── data/                         # 5 層 YAML データ資産
│   ├── rules/                    # 乗区定義・ダメージタグ継承ルール
│   ├── master/                   # コンビクト・汎用刻印・局長権能・モジュールマスタ
│   │   └── convicts/             # コンビクト個別定義 YAML
│   ├── stages/                   # ステージ盤面・敵出現／コア露出・移動経路
│   ├── rosters/                  # 育成スナップショット（枷・専属・刻印・ステ上書き）
│   └── charts/                   # 15fps 戦術タイムライン譜面
├── docs/                         # 階層化ドキュメント群
│   ├── CODING_STYLE.md           # TypeScript/React 規約・バージョニング・Git 運用
│   ├── HISTORY.md                # リリースマイルストーン履歴
│   └── specs/
│       ├── data_schema.md        # 5 層 YAML スキーマ・境界検証仕様
│       └── engine_and_ui.md      # 計算エンジン・Web UI 仕様
├── src/                          # アプリケーションソースコード
│   ├── main.tsx                  # React マウントエントリ（LocaleProvider 結線）
│   ├── App.tsx                   # 3 ペイン統合・再生ループ・ショートカット・D&D オーケストレータ
│   ├── i18n/                     # 多言語対応基盤（純粋 TS コア＋薄い React コンテキスト層）
│   │   ├── types.ts              # Locale / LocalizedText 型定義・永続化キー定数
│   │   ├── resolve.ts            # resolveLocalizedText・補間翻訳・マーク/合成則/特化解決・localStorage 永続化
│   │   ├── locales/              # UI・エンジン・安全弁メッセージ正本辞書（ja.ts / en.ts）
│   │   ├── index.ts              # React/DOM 非依存の純粋 i18n バレル
│   │   └── LocaleContext.tsx     # React LocaleProvider / useLocale フック（document.documentElement.lang 同期）
│   ├── schema/                   # 責務別 Zod スキーマ（LocalizedText 対応）＆出力型契約
│   ├── safety/                   # 外部 YAML 境界検証・クロスリファレンス安全弁（ロケール対応エラー）
│   ├── data/                     # バンドル YAML ローダ（import.meta.glob）
│   ├── engine/                   # React/DOM 非依存の純粋 TypeScript 計算エンジン（locale オプション対応）
│   │   ├── time.ts               # 15fps 整数センチ秒 mm:ss.mm 時間フォーマット・厳密ソート比較
│   │   ├── expr.ts               # ホワイトリスト型・安全式評価器（eval 不使用、空間・距離判定ヘルパ含む）
│   │   ├── waves.ts              # 動的 Wave 開始・全滅湧き早め／タイムアウト移行・理論最速ロス算出・敵相対フレーム解決
│   │   ├── timeline.ts           # 5層データからの 15fps 離散タイムライン展開（全8種局長権能・能力付与+3F座標ロック・イベント起動型刻印トリガー・Wave開始・敵撃破退場含む）
│   │   ├── state.ts              # 任意 (abs_f, sub_f) の盤面・戦闘状態スナップショット（直近移動味方・権能/必殺/撃破回数・特化種類数・期限切れバフ履歴含む）
│   │   ├── lint.ts               # 操作ロック・空切替・索敵・破核・マーク漏れ・撃破済み着弾・出現前撃破・専属未開放・権能空振り／誤爆・1セット限定刻印上限超過リント（全12種）
│   │   ├── breakdown.ts          # 乗区合成・MAX破棄・加算希釈・根拠ツリー・空間／戦闘状態コンテキスト・依存由来トレース算出
│   │   ├── damage_ledger.ts      # 全ダメージ着弾の事前集計台帳（DamageLedger）・敵別累積＆寄与集計（撃破済み敵除外）
│   │   ├── causal_graph.ts       # 選択ヒット専用の依存因果グラフ＆ニアミス検出（期限切れニアミス含む）純粋ビルダー
│   │   ├── crimebrand_finder.ts  # 最適刻印ファインダー（3枠 I/II/III 合法パズル探索・レアリティ絞り込み・未所持刻印除外＆在庫プール連動1セット限定グレーアウト行＋入替試着対応＆現行ベースライン比較維持・一次イベント有無による高速スキップ枝刈り・単発／チャート全体・本人／チーム／指定主砲評価・イベント起動型刻印連動・補助刻印参考抽出）
│   │   └── index.ts              # エンジン公開 API バレル
│   └── ui/                       # 3 ペイン Web UI コンポーネント＆純粋 UI コントローラ
│       ├── types.ts              # UI 共通型定義
│       ├── version.ts            # package.json バージョン自動同期ヘルパ
│       ├── playback.ts           # 15fps / sub_f コマ送り・イベント／DMGスナップ・mm:ss.mm 時計表記
│       ├── shortcuts.ts          # 左手完結キーボードショートカット・編集 Undo/Redo・Fキー局長権能＆フォーカス保護ガード
│       ├── chart_editor.ts       # React/DOM 非依存の純粋 Draft Chart・Undo/Redo・盤面占有解決＆移動／2人スワップ＆スキル発動ヘルパ・アクティブキャラ最寄りコマンド同期・オートホールド状態遷移・ラウンドトリップ YAML シリアライザ
│       ├── roster_editor.ts      # React/DOM 非依存の純粋 Draft Roster・Undo/Redo・最大6名コンビクト追加／入替／削除＆空きマス自動配置＆1 Undo 連動（addConvictToRoster / removeConvictFromRoster / replaceConvictInRoster / filterConvicts / commitRosterAndChartEdit）・助戦在庫プール切替（setRosterUnitAssist）・枷/Lv/専属/スキルLv更新・刻印 I/II/III スロット制約＆同プール他味方入替装着（transferCrimebrand）＆一括試着／入替試着＆レアリティ(ALL/S/A/B)・未所持除外・日英絞り込み検索＆部位ステ整形・局長権能同期・ラウンドトリップ Roster YAML シリアライザ
│       ├── ownership_store.ts    # React/DOM 非依存の純粋所持管理ストア（ブラックリスト方式：未所持刻印・未所持コンビクト ID 配列の正規化・個別/一括トグル・リセット・localStorage 安全永続化）
│       ├── useChartEditor.ts     # Draft Chart ＆ Draft Roster・Undo/Redo・盤面ダイレクト操作・単一ソース局長権能同期・アクティブキャラ編集同期・オートホールド・YAML 出力コントローラフック
│       ├── yaml_upload.ts        # ローカル YAML 読込・差分統合・検証エラー整形
│       ├── easy_replay_feed.ts   # React/DOM 非依存の純粋「かんたんリプレイ」アクションストリップ整形（2人スワップ統合・指定マス／範囲／倍率／権能成否集約・移動フィルタ・現在位置追従）
│       ├── view_helpers.ts       # ログフィルタ・phase 手順カード・状態／位置連動型の常駐刻印バフ区間導出・解像度別タイムライン帯フィルタ＆重複サブ行分離・因果リンク索引／盤面状態分離・UI倍率／左右ペイン配置／スキルパレット表示方式管理・キャラ横スキルポップアップ衝突回避座標算出・盤面ポップアップ衝突回避・y=0 バッジ安全配置・ツールチップ4辺クランプ座標算出・2段ピン＆目盛り配置・因果ミニタイムライン縦レーン分離座標レイアウト・敵選択ラベル整形
│       ├── TooltipLayer.tsx      # アプリ共通の大型ダークテーマ・カスタムツールチップ基盤（--ui-scale 連動・SVG/HTML対応・ゴースト防止）
│       ├── HeaderBar.tsx         # 上部ヘッダ（チャート切替・編集モード＆スキルUI切替＆Undo/Redo/YAML出力・mm:ss.mm時計・再生・前/次DMG・解像度・左右ペイン入替・UI倍率切替・JA/EN言語切替・YAML読込）
│       ├── BoardActionDock.tsx   # 2D盤面ペイン編集モード下部ドック方式（固定高さのコンビクト切替＆アクティブコンビクト全スキルバー）
│       ├── TacticalBoard.tsx     # 既定右ペイン（左右入替可）：固定高さヘッダ／フッタ＆オーバーレイ層の 0px レイアウト不変 SVG 2D タクティカル盤面・巨大ボス重なり配置（allow_ally_overlap）の2層描画（下層ダメージ判定床 pointer-events: none ＋ 右上クリック可能ボス情報カード ＋ 上層味方コマ最前面）・味方直接 D&D 移動＆スワップ・キャラ横スキルポップアップ／下ドック切替・右下大型丸型局長権能オーバーレイ＆Fキー高速発動・かんたんリプレイ連動ホバー／ピン留めライブハイライト層・上部フローティング案内／操作中ポーズピル・現在Waveバッジ・撃破敵退場・発動/遅延着弾バッジ分離・y=0 上端クリップ防止・矢印ラベル・累積DMGバッジ・衝突回避ポップアップ・1×1境界収容・供給ライン
│       ├── InspectorPane.tsx     # 既定左ペイン（左右入替可）：ログ（解像度1：高密度インタラクティブ「かんたんリプレイ」アクションストリップ＋移動表示／再生追従トグル） / 警告 / 計算式 / 編集 / 編成の 5 タブ（--ui-scale 130% 折り返し保護・折りたたみWave進行＆ロスサマリ・Wave開始/敵撃破ログ・DMG実効倍率バッジ・発動元/着弾往復チップ対応）
│       ├── CommandEditorPane.tsx # 右ペイン [編集] タブ：単一ソース装備中局長権能セレクト・盤面アクティブキャラ同期＆整合案内パネル・選択コマンドクイック調整・折りたたみ詳細オプション・敵撃破＆Wave全滅エディタ
│       ├── RosterEditorPane.tsx  # 右ペイン [編成] タブ：2連サブビュー切替（編成パラメータ ⇔ 最適刻印検索）・最大6名出撃バッジ＆展開式コンビクト追加／入替ピッカー（日英名/ID/型番検索・レアリティ ALL/S/A/B・特化フィルタ・未所持を隠す連動・フレーム精度バッジ・空きマス自動配置＆1 Undo連動）・各カード [入替]／[外す]・助戦（別局長プール）トグル＆バッジ・枷数(0-5)・キャラLv(1-90)・専属Lv(0-3)・スキルLv(1-10)＆プリセット・コンビクト所持/未所持トグル・刻印 I/II/III 検索ピッカー＆1限定グレーアウト入替装着・局長権能同期・Roster YAML コピー＆保存
│       ├── CrimebrandFinderPane.tsx # [編成] サブビュー：最適刻印ファインダー（単発／チャート全体・本人／チーム全体／指定主砲・助戦プール自動連動＆自前未所持バイパス・レアリティ ALL/S/A/B フィルタ・未所持刻印除外＆同プール1セット限定グレーアウト行「使用中」＋[入替試着]＆topN非圧迫・他キャラ装着除外・1クリック試着＆1 Undo復帰・部位ステ＆1限定＆入替試着付き補助刻印参考セクション）
│       ├── FormulaInspector.tsx  # 累積ダメージ集計・味方別寄与・発動元ジャンプ付き履歴・Waveラベル付き敵選択・[この1撃の最適刻印を探す] 直結導線・依存因果ミニタイムライン統合・DamageBreakdown 乗区カード
│       ├── BreakdownCausalTimeline.tsx # [計算式] タブ内：選択ヒット専用の依存因果ミニタイムライン SVG/HTML フォーカス図（上段着弾ピル・ルーラー縦分離）
│       ├── TimelinePane.tsx      # 下ペイン：15fps タイムライン（Wave帯レーン・理論最速マーカー・Wave境界縦破線・敵生存バー＆デバフ帯＆撃破ピン・解像度1/2/3常時表示の通常／状態連動刻印バフ帯＆重複サブ行分離・コマンド／撃破ピン 1F ドラッグ編集・DMGサマリレーン・発動→着弾 SVG 因果アーク・2段ピン＆目盛り・スクラブ）
│       ├── ErrorPanel.tsx        # 検証エラー詳細パネル＆ワンクリックコピー
│       └── styles.css            # 100vh 3 ペイン・--ui-scale 比例スケーリング高コントラストダークテーマ CSS
└── tests/                        # サブシステム別 Vitest 単体テスト
    ├── build/                    # Vite ポート・base・manualChunks チャンク振り分け検証テスト
    ├── i18n/                     # LocalizedText 解決・辞書キー完全一致・永続化・スキーマ＆エンジン多言語互換テスト
    ├── schema/                   # サンプル YAML・収録6コンビクト（基礎ステ＆4×5厄像重なり＆6名編成フルシム）＆ グローバル版実装済み全104刻印カタログ整合性検証テスト
    ├── safety/                   # 不正入力・循環参照・論理矛盾の拒絶テスト
    ├── engine/                   # 式評価・タイムライン／状態・局長権能座標ロック＆刻印トリガー・リント・計算根拠・ダメージ台帳・依存因果グラフ・最適刻印ファインダーテスト
    └── ui/                       # ショートカット・再生境界値・移動フィルタ・YAML読込エラー・高密度かんたんリプレイ整形＆スワップ統合＆左右ペイン配置永続化・Draft Chart ＆ Draft Roster 編集＆YAMLラウンドトリップ・所持管理ストア永続化＆刻印検索＆実計算連動・因果リンク索引・UI倍率／盤面＆タイムライン＆ツールチップ＆因果ミニ図非衝突テスト
```

---

## ドキュメント案内

- **全体設計とコア不変条件**：`SPEC.md`
- **データ構造と境界検証**：`docs/specs/data_schema.md`
- **計算エンジンと 3 ペイン UI 設計**：`docs/specs/engine_and_ui.md`
- **コーディング規約と開発フロー**：`docs/CODING_STYLE.md`
- **変更履歴**：`docs/HISTORY.md`
