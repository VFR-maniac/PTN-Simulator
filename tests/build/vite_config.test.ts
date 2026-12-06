// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import viteConfig, { resolveManualChunk } from '../../vite.config.ts';

describe('Vite server/preview ports, relative base, and manualChunks (vite.config.ts)', () => {
  it('configures base ./ and default port 5732 with strictPort disabled for dev and preview', () => {
    expect(viteConfig.base).toBe('./');
    expect(viteConfig.server?.port).toBe(5732);
    expect(viteConfig.server?.strictPort).toBe(false);
    expect(viteConfig.preview?.port).toBe(5732);
    expect(viteConfig.preview?.strictPort).toBe(false);

    const output = viteConfig.build?.rollupOptions?.output;
    expect(output).toBeDefined();
    expect(Array.isArray(output)).toBe(false);
    if (output && !Array.isArray(output)) {
      expect(output.manualChunks).toBe(resolveManualChunk);
    }
  });

  it('partitions vendor packages into dedicated vendor chunks', () => {
    expect(resolveManualChunk('/repo/node_modules/react/index.js')).toBe('vendor-react');
    expect(resolveManualChunk('node_modules/react')).toBe('vendor-react');
    expect(resolveManualChunk('/repo/node_modules/react-dom/client.js')).toBe('vendor-react');
    expect(resolveManualChunk('/repo/node_modules/scheduler/cjs/scheduler.production.js')).toBe(
      'vendor-react'
    );
    expect(resolveManualChunk('/repo/node_modules/zod/lib/index.mjs')).toBe('vendor-zod');
    expect(resolveManualChunk('/repo/node_modules/js-yaml/dist/js-yaml.mjs')).toBe('vendor-yaml');
    expect(resolveManualChunk('/repo/node_modules/some-other-pkg/index.js')).toBe('vendor');
  });

  it('partitions internal app modules along acyclic responsibility boundaries (POSIX and Windows paths)', () => {
    // Pure i18n core -> app-i18n, React context -> index (undefined) to avoid circular chunks
    expect(resolveManualChunk('/repo/src/i18n/locales/ja.ts')).toBe('app-i18n');
    expect(resolveManualChunk('src/i18n/locales/')).toBe('app-i18n');
    expect(resolveManualChunk('src\\i18n\\resolve.ts')).toBe('app-i18n');
    expect(resolveManualChunk('/repo/src/i18n/LocaleContext.tsx')).toBeUndefined();

    // Pure schema / safety / engine -> app-core
    expect(resolveManualChunk('/repo/src/schema/common.ts')).toBe('app-core');
    expect(resolveManualChunk('/repo/src/safety/safety_guard.ts')).toBe('app-core');
    expect(resolveManualChunk('/repo/src/engine/area.ts')).toBe('app-core');
    expect(resolveManualChunk('src\\engine\\area.ts')).toBe('app-core');
    expect(resolveManualChunk('/repo/src/engine/timeline.ts')).toBe('app-core');
    expect(resolveManualChunk('src/engine/')).toBe('app-core');
    expect(resolveManualChunk('src\\engine\\breakdown.ts')).toBe('app-core');

    // Bundled 5-layer YAML assets & loader -> app-data
    expect(resolveManualChunk('/repo/src/data/loader.ts')).toBe('app-data');
    expect(resolveManualChunk('/repo/data/rules/rules.yaml?raw')).toBe('app-data');
    expect(resolveManualChunk('/repo/data/master/convicts/requiem.yaml?raw')).toBe('app-data');
    expect(resolveManualChunk('data/')).toBe('app-data');
    expect(resolveManualChunk('data\\stages\\black_abyss_yakuzo.yaml?raw')).toBe('app-data');

    // Pure UI controllers -> app-ui-logic
    expect(resolveManualChunk('/repo/src/ui/view_helpers.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/board_hud.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\board_hud.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/easy_replay_feed.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\easy_replay_feed.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/log_export.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\log_export.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/chart_editor.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/roster_editor.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/stage_editor.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\stage_editor.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/ownership_store.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\ownership_store.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/verification_ui.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\verification_ui.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/transient_warning.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\transient_warning.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/viewport_layout.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('src\\ui\\viewport_layout.ts')).toBe('app-ui-logic');
    expect(resolveManualChunk('/repo/src/ui/yaml_upload.ts')).toBe('app-ui-logic');

    // React UI components remain in index chunk (undefined)
    expect(resolveManualChunk('/repo/src/App.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/TacticalBoard.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/TimelinePane.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/SameFrameConflictBanner.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/TransientWarningBanner.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/VerificationModal.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/StageEditorPane.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/StageWaveEditorSection.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/StageEnemyPathSection.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/MobileMenuSheet.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/MobilePlaybackBar.tsx')).toBeUndefined();
    expect(resolveManualChunk('/repo/src/ui/MobileEntityCard.tsx')).toBeUndefined();

    // Parent directory containing /data/ must not misclassify non-data files
    expect(resolveManualChunk('/mnt/data/ptn_simulator/src/App.tsx')).toBeUndefined();
    expect(resolveManualChunk('/mnt/data/ptn_simulator/package.json')).toBeUndefined();
    expect(resolveManualChunk('/mnt/data/ptn_simulator/data/rules/rules.yaml?raw')).toBe(
      'app-data'
    );
  });
});
