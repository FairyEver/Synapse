import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { renderDriveMermaidSvg } from '../markdown-mermaid-renderer'
import type { DriveTipTapNodeViewFactories } from './tiptap-schema-extensions'
import { DriveCodeBlockView } from './tiptap-code-block-view'
import { DriveImageView } from './tiptap-image-view'
import {
  DriveHtmlCommentBlockView,
  DriveHtmlCommentInlineView,
  DriveRawMarkdownBlockView,
  DriveRawMarkdownInlineView,
} from './tiptap-raw-markdown-views'

export type DriveTipTapMermaidUnregister = () => void

export type DriveTipTapRenderMermaidSvg = typeof renderDriveMermaidSvg

export type DriveTipTapEditorContextValue = {
  readonly readOnly: boolean
  readonly relativeImagePreviewUrls: ReadonlyMap<string, string | null>
  readonly registerMermaidPreviewElement: (
    element: HTMLElement,
    getSource: () => string,
  ) => DriveTipTapMermaidUnregister
  readonly notifyEditorUpdate: () => void
  readonly renderMermaidSvg: DriveTipTapRenderMermaidSvg
}

export type DriveTipTapEditorContextProviderProps = {
  readonly readOnly?: boolean
  readonly relativeImagePreviewUrls?: ReadonlyMap<string, string | null>
  readonly registerMermaidPreviewElement?: (
    element: HTMLElement,
    getSource: () => string,
  ) => DriveTipTapMermaidUnregister
  readonly notifyEditorUpdate?: () => void
  readonly renderMermaidSvg?: DriveTipTapRenderMermaidSvg
  readonly children: ReactNode
}

export const EMPTY_RELATIVE_IMAGE_URLS: ReadonlyMap<string, string | null> = new Map()

function noopUnregister(): void {}

function noopRegisterMermaidPreviewElement(): DriveTipTapMermaidUnregister {
  return noopUnregister
}

function noopNotifyEditorUpdate(): void {}

const DEFAULT_CONTEXT_VALUE: DriveTipTapEditorContextValue = {
  readOnly: false,
  relativeImagePreviewUrls: EMPTY_RELATIVE_IMAGE_URLS,
  registerMermaidPreviewElement: noopRegisterMermaidPreviewElement,
  notifyEditorUpdate: noopNotifyEditorUpdate,
  renderMermaidSvg: renderDriveMermaidSvg,
}

const DriveTipTapEditorContext = createContext<DriveTipTapEditorContextValue>(DEFAULT_CONTEXT_VALUE)

/**
 * Provides runtime integration callbacks and read-only state to TipTap custom NodeViews.
 */
export function DriveTipTapEditorContextProvider({
  readOnly = false,
  relativeImagePreviewUrls = EMPTY_RELATIVE_IMAGE_URLS,
  registerMermaidPreviewElement = noopRegisterMermaidPreviewElement,
  notifyEditorUpdate = noopNotifyEditorUpdate,
  renderMermaidSvg = renderDriveMermaidSvg,
  children,
}: DriveTipTapEditorContextProviderProps) {
  const value = useMemo<DriveTipTapEditorContextValue>(
    () => ({
      readOnly,
      relativeImagePreviewUrls,
      registerMermaidPreviewElement,
      notifyEditorUpdate,
      renderMermaidSvg,
    }),
    [
      readOnly,
      relativeImagePreviewUrls,
      registerMermaidPreviewElement,
      notifyEditorUpdate,
      renderMermaidSvg,
    ],
  )

  return (
    <DriveTipTapEditorContext.Provider value={value}>
      {children}
    </DriveTipTapEditorContext.Provider>
  )
}

/**
 * Reads the shared TipTap NodeView context (image URL proxy, Mermaid registration, and read-only mode).
 */
export function useDriveTipTapEditorContext(): DriveTipTapEditorContextValue {
  return useContext(DriveTipTapEditorContext)
}

function shouldStopDriveNodeViewEvent({ event }: { readonly event: Event }): boolean {
  const target = event.target
  if (!(target instanceof Element)) return false
  if (target.closest('[data-node-view-content]')) return false
  if (event.type.startsWith('drag') || event.type === 'drop') return false
  return Boolean(
    target.closest(
      '[data-drive-tiptap-node-ui="true"], [data-drive-mermaid-diagram="true"], button, input, textarea, select, [role="button"], [role="combobox"], [role="listbox"], [role="option"]',
    ),
  )
}

/**
 * Builds the ReactNodeViewRenderer factories consumed by `createDriveTipTapExtensions`.
 */
export function createDriveTipTapNodeViews(): DriveTipTapNodeViewFactories {
  return {
    codeBlock: ReactNodeViewRenderer(DriveCodeBlockView, {
      contentDOMElementTag: 'span',
      stopEvent: shouldStopDriveNodeViewEvent,
      update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
        if (newNode.type !== oldNode.type) return false
        const oldLang = typeof oldNode.attrs.language === 'string'
          ? oldNode.attrs.language.trim().toLowerCase()
          : ''
        const newLang = typeof newNode.attrs.language === 'string'
          ? newNode.attrs.language.trim().toLowerCase()
          : ''
        if (
          oldLang === newLang
          && oldLang !== 'mermaid'
          && oldNode.attrs.language === newNode.attrs.language
          && oldDecorations.length === newDecorations.length
          && oldDecorations.every((decoration, index) => decoration === newDecorations[index])
        ) {
          return true
        }
        updateProps()
        return true
      },
    }),
    driveImage: ReactNodeViewRenderer(DriveImageView, {
      stopEvent: shouldStopDriveNodeViewEvent,
      update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
        if (newNode.type !== oldNode.type) return false
        const oldStandalone = oldDecorations.some(
          (decoration) =>
            (decoration.spec as { readonly standaloneDriveImage?: boolean } | undefined)
              ?.standaloneDriveImage === true,
        )
        const newStandalone = newDecorations.some(
          (decoration) =>
            (decoration.spec as { readonly standaloneDriveImage?: boolean } | undefined)
              ?.standaloneDriveImage === true,
        )
        if (oldNode === newNode && oldStandalone === newStandalone) {
          return true
        }
        updateProps()
        return true
      },
    }),
    rawMarkdownBlock: ReactNodeViewRenderer(DriveRawMarkdownBlockView, {
      stopEvent: shouldStopDriveNodeViewEvent,
    }),
    rawMarkdownInline: ReactNodeViewRenderer(DriveRawMarkdownInlineView, {
      stopEvent: shouldStopDriveNodeViewEvent,
    }),
    htmlCommentBlock: ReactNodeViewRenderer(DriveHtmlCommentBlockView),
    htmlCommentInline: ReactNodeViewRenderer(DriveHtmlCommentInlineView),
  }
}
