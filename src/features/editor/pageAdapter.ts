import type { ThemeManifest } from '../../themes/types';
import type { SectionInstance } from '../theme/installs';
import { defaultsFor } from '../theme/editor';
import { buildDoc, type EditorAdapter, type EditorDoc } from './state';

/**
 * The shared visual editor's adapter for a content page or a blog post (M8C part C). The editor shell reads everything
 * document-specific from here: where to save, what the preview frame loads, which section types the live theme offers,
 * and that these documents have no theme-wide settings and are not autosaved (they are saved on the live row).
 */

export type ContentKind = 'page' | 'post';

export function contentAdapter(input: {
  kind: ContentKind;
  manifest: ThemeManifest;
  /** The edit screen itself. */
  loadUrl: string;
  /** The page or blog route that saves the form. */
  saveUrl: string;
  /** The preview route the frame shows first, for example /app/preview/page/<id>. */
  previewUrl: string;
  /** POST target of the live preview render (/app/api/editor/preview). */
  renderUrl: string;
}): EditorAdapter {
  return {
    kind: input.kind,
    loadUrl: input.loadUrl,
    saveUrl: input.saveUrl,
    previewUrl: input.previewUrl,
    renderUrl: input.renderUrl,
    sectionTypes: Object.entries(input.manifest.sections).map(([type, def]) => ({
      type,
      label: def.label,
      defaults: defaultsFor(def.schema),
    })),
    settingsSchema: [],
    publishMode: 'page-published-switch',
    labels: { sectionsTab: 'Sections', settingsTab: '', publish: 'Save and publish' },
    autosave: false,
  };
}

/** The editor document of a page or post: its title as the name, its sections, and no theme settings. */
export function contentDoc(
  item: { title: string; sections: SectionInstance[] },
  themeId: string,
  manifest: ThemeManifest,
  maxRichText: number,
): EditorDoc {
  return buildDoc({ name: item.title, themeId, settings: {}, sections: item.sections }, manifest, maxRichText);
}
