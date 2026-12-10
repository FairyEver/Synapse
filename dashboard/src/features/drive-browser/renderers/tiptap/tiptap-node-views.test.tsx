// @vitest-environment jsdom

import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NodeSelection } from '@tiptap/pm/state'
import { Editor, EditorContent } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDriveTipTapExtensions,
  type DriveTipTapNodeViewFactories,
} from './tiptap-schema-extensions'
import {
  createDriveTipTapNodeViews,
  DriveTipTapEditorContextProvider,
} from './tiptap-editor-context'
import { createDriveEditorTextModel } from '../drive-editor-comment-geometry'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

type MountedHarness = {
  readonly editor: Editor
  readonly container: HTMLDivElement
  readonly unmount: () => Promise<void>
}

const harnesses: MountedHarness[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.unmount()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function createMockSvgElement(label = '流程图'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', label)
  svg.setAttribute('viewBox', '0 0 120 60')
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text')
  text.textContent = label
  svg.appendChild(text)
  return svg
}

function HarnessView({
  content,
  nodeViews,
  readOnly = false,
  relativeImagePreviewUrls,
  registerMermaidPreviewElement,
  notifyEditorUpdate,
  renderMermaidSvg,
  onEditorReady,
}: {
  readonly content: Parameters<typeof Editor['prototype']['commands']['setContent']>[0]
  readonly nodeViews: DriveTipTapNodeViewFactories
  readonly readOnly?: boolean
  readonly relativeImagePreviewUrls?: ReadonlyMap<string, string | null>
  readonly registerMermaidPreviewElement?: (
    element: HTMLElement,
    getSource: () => string,
  ) => () => void
  readonly notifyEditorUpdate?: () => void
  readonly renderMermaidSvg?: (input: {
    readonly source: string
    readonly root: HTMLElement
    readonly signal?: AbortSignal
  }) => Promise<SVGSVGElement>
  readonly onEditorReady: (editor: Editor) => void
}) {
  const [editor] = useState(
    () =>
      new Editor({
        editable: !readOnly,
        content,
        extensions: createDriveTipTapExtensions({ nodeViews }),
      }),
  )

  useEffect(() => {
    onEditorReady(editor)
    return () => {
      editor.destroy()
    }
  }, [editor, onEditorReady])

  return (
    <DriveTipTapEditorContextProvider
      readOnly={readOnly}
      relativeImagePreviewUrls={relativeImagePreviewUrls}
      registerMermaidPreviewElement={registerMermaidPreviewElement}
      notifyEditorUpdate={notifyEditorUpdate}
      renderMermaidSvg={renderMermaidSvg}
    >
      <div className="drive-tiptap-content">
        <EditorContent editor={editor} />
      </div>
    </DriveTipTapEditorContextProvider>
  )
}

async function mountEditor(options: {
  readonly content: Parameters<typeof Editor['prototype']['commands']['setContent']>[0]
  readonly readOnly?: boolean
  readonly relativeImagePreviewUrls?: ReadonlyMap<string, string | null>
  readonly registerMermaidPreviewElement?: (
    element: HTMLElement,
    getSource: () => string,
  ) => () => void
  readonly notifyEditorUpdate?: () => void
  readonly renderMermaidSvg?: (input: {
    readonly source: string
    readonly root: HTMLElement
    readonly signal?: AbortSignal
  }) => Promise<SVGSVGElement>
}): Promise<MountedHarness> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  let capturedEditor: Editor | null = null
  const nodeViews = createDriveTipTapNodeViews()

  await act(async () => {
    root.render(
      <HarnessView
        content={options.content}
        nodeViews={nodeViews}
        readOnly={options.readOnly}
        relativeImagePreviewUrls={options.relativeImagePreviewUrls}
        registerMermaidPreviewElement={options.registerMermaidPreviewElement}
        notifyEditorUpdate={options.notifyEditorUpdate}
        renderMermaidSvg={options.renderMermaidSvg}
        onEditorReady={(editor) => {
          capturedEditor = editor
        }}
      />,
    )
  })
  await flushEffects()

  if (!capturedEditor) {
    throw new Error('Failed to capture mounted TipTap editor')
  }

  const harness: MountedHarness = {
    editor: capturedEditor,
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
      container.remove()
    },
  }
  harnesses.push(harness)
  return harness
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function findButton(label: string, scope: ParentNode = document): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll('button')).find((candidate) =>
    candidate.textContent?.trim().includes(label),
  )
  if (!button) {
    throw new Error(`Button containing "${label}" not found`)
  }
  return button
}

describe('tiptap-node-views', () => {
  it('renders normal code blocks with excluded language control and native <pre><code> without mermaid registration, then switches to mermaid preview', async () => {
    const registered = new Map<HTMLElement, () => string>()
    const registerMermaidPreviewElement = vi.fn((el: HTMLElement, getSource: () => string) => {
      registered.set(el, getSource)
      return () => {
        registered.delete(el)
      }
    })
    const notifyEditorUpdate = vi.fn()
    const renderMermaidSvg = vi.fn(async ({ source }: { readonly source: string }) =>
      createMockSvgElement(`diagram:${source}`),
    )

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'typescript' },
            content: [{ type: 'text', text: 'graph TD; A-->B' }],
          },
        ],
      },
      registerMermaidPreviewElement,
      notifyEditorUpdate,
      renderMermaidSvg,
    })

    const codeBlockHost = container.querySelector<HTMLElement>('[data-drive-code-block="true"]')
    expect(codeBlockHost).not.toBeNull()
    const select = container.querySelector('select')
    expect(select).not.toBeNull()
    expect(select?.closest('[data-drive-markdown-comment-excluded="true"]')).not.toBeNull()

    const pre = container.querySelector('pre')
    const code = pre?.querySelector('code')
    expect(pre).not.toBeNull()
    expect(code?.textContent).toBe('graph TD; A-->B')
    expect(pre?.hasAttribute('hidden')).toBe(false)
    expect(registerMermaidPreviewElement).not.toHaveBeenCalled()
    expect(renderMermaidSvg).not.toHaveBeenCalled()

    await act(async () => {
      select!.value = 'mermaid'
      select!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushEffects()

    expect(editor.state.doc.child(0).attrs.language).toBe('mermaid')
    expect(renderMermaidSvg).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'graph TD; A-->B' }),
    )
    expect(registerMermaidPreviewElement).toHaveBeenCalledTimes(1)
    expect(registered.size).toBe(1)
    expect(container.querySelector('[data-drive-mermaid-diagram="true"] svg')).not.toBeNull()
    expect(pre?.hasAttribute('hidden')).toBe(true)
  })

  it('toggles Mermaid between SVG preview and editable source with codeBlockTextReader registration and error fallback (Review Focus #3)', async () => {
    const registered = new Map<HTMLElement, () => string>()
    const unregisterSpies: Array<ReturnType<typeof vi.fn>> = []
    const registerMermaidPreviewElement = vi.fn((el: HTMLElement, getSource: () => string) => {
      registered.set(el, getSource)
      const cleanup = vi.fn(() => {
        registered.delete(el)
      })
      unregisterSpies.push(cleanup)
      return cleanup
    })
    const notifyEditorUpdate = vi.fn()
    const renderMermaidSvg = vi.fn(async ({ source }: { readonly source: string }) => {
      if (source.includes('INVALID')) {
        throw new Error('syntax error')
      }
      return createMockSvgElement(`svg:${source}`)
    })

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: 'flowchart TD\nA --> B' }],
          },
        ],
      },
      registerMermaidPreviewElement,
      notifyEditorUpdate,
      renderMermaidSvg,
    })

    expect(renderMermaidSvg).toHaveBeenCalledTimes(1)
    expect(registerMermaidPreviewElement).toHaveBeenCalledTimes(1)
    expect(registered.size).toBe(1)
    const [registeredEl, getRegisteredSource] = Array.from(registered.entries())[0]!
    expect(getRegisteredSource()).toBe('flowchart TD\nA --> B')
    expect(container.querySelector('[data-drive-mermaid-rendered="true"] svg')).not.toBeNull()

    const pre = container.querySelector('pre')!
    expect(pre.hasAttribute('hidden')).toBe(true)
    expect(pre.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')

    // Switch to source mode
    notifyEditorUpdate.mockClear()
    const editSourceBtn = findButton('编辑源码', container)
    expect(editSourceBtn.closest('[data-drive-markdown-comment-excluded="true"]')).not.toBeNull()
    await act(async () => {
      editSourceBtn.click()
    })
    await flushEffects()

    expect(unregisterSpies[0]).toHaveBeenCalledTimes(1)
    expect(registered.size).toBe(0)
    expect(notifyEditorUpdate).toHaveBeenCalled()
    expect(pre.hasAttribute('hidden')).toBe(false)
    expect(pre.hasAttribute('data-drive-markdown-comment-excluded')).toBe(false)
    expect(pre.querySelector('code')?.textContent).toBe('flowchart TD\nA --> B')
    expect(container.querySelector('[data-drive-mermaid-diagram="true"]')).toBeNull()

    // Switch back to preview mode
    notifyEditorUpdate.mockClear()
    const previewBtn = findButton('预览', container)
    await act(async () => {
      previewBtn.click()
    })
    await flushEffects()

    expect(registerMermaidPreviewElement).toHaveBeenCalledTimes(2)
    expect(registered.size).toBe(1)
    expect(registered.has(registeredEl)).toBe(true)
    expect(notifyEditorUpdate).toHaveBeenCalled()
    expect(container.querySelector('[data-drive-mermaid-rendered="true"] svg')).not.toBeNull()

    // Trigger Mermaid render error and confirm fallback to editable source + unregister
    await act(async () => {
      editor.commands.command(({ tr }) => {
        tr.insertText('INVALID\n', 1)
        return true
      })
    })
    await flushEffects()

    expect(registered.size).toBe(0)
    const errorEl = container.querySelector('[data-drive-mermaid-error="true"]')
    expect(errorEl?.textContent).toBe('无法渲染流程图，已显示源码。')
    expect(errorEl?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
    expect(pre.hasAttribute('hidden')).toBe(false)
    expect(pre.querySelector('code')?.textContent).toContain('INVALID')
  })

  it('displays resolved relativeImagePreviewUrls on <img> without mutating node.attrs.src or emitting empty title', async () => {
    const relativeUrls = new Map<string, string | null>([
      ['./images/a.png', '/resolved/a.png'],
    ])

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'driveImage',
                attrs: {
                  src: './images/a.png',
                  alt: '架构图',
                  title: null,
                  width: 320,
                  height: 180,
                  loading: 'lazy',
                  decoding: 'async',
                  fetchPriority: 'low',
                  referrerPolicy: 'no-referrer',
                  crossOrigin: 'anonymous',
                },
              },
              {
                type: 'driveImage',
                attrs: {
                  src: 'https://example.com/b.png',
                  alt: '外链',
                  title: 'Diagram Title',
                },
              },
            ],
          },
        ],
      },
      relativeImagePreviewUrls: relativeUrls,
    })

    const imgs = container.querySelectorAll('img[src]')
    expect(imgs).toHaveLength(2)

    expect(imgs[0]?.getAttribute('src')).toBe('/resolved/a.png')
    expect(imgs[0]?.getAttribute('alt')).toBe('架构图')
    expect(imgs[0]?.getAttribute('width')).toBe('320')
    expect(imgs[0]?.getAttribute('height')).toBe('180')
    expect(imgs[0]?.getAttribute('loading')).toBe('lazy')
    expect(imgs[0]?.getAttribute('decoding')).toBe('async')
    expect(imgs[0]?.getAttribute('fetchpriority')).toBe('low')
    expect(imgs[0]?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(imgs[0]?.getAttribute('crossorigin')).toBe('anonymous')
    expect(imgs[0]?.hasAttribute('title')).toBe(false)

    // Persisted node attribute remains relative
    const firstImageNode = editor.state.doc.child(0).child(0)
    expect(firstImageNode.attrs.src).toBe('./images/a.png')

    expect(imgs[1]?.getAttribute('src')).toBe('https://example.com/b.png')
    expect(imgs[1]?.getAttribute('title')).toBe('Diagram Title')

    // Trigger load error fallback and verify exclusion from comments
    await act(async () => {
      imgs[0]!.dispatchEvent(new Event('error'))
    })
    await flushEffects()

    const fallback = container.querySelector('[data-drive-markdown-image-fallback="true"]')
    expect(fallback).not.toBeNull()
    expect(fallback?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
    expect(imgs[0]?.hasAttribute('hidden')).toBe(true)

    // Reload restores image
    await act(async () => {
      imgs[0]!.dispatchEvent(new Event('load'))
    })
    await flushEffects()

    expect(container.querySelector('[data-drive-markdown-image-fallback="true"]')).toBeNull()
    expect(imgs[0]?.hasAttribute('hidden')).toBe(false)
  })

  it('resolves relativeImagePreviewUrls across percent-encoding, Unicode NFC/NFD, and Windows backslash variations without mutating authored src', async () => {
    const nfcName = 'cafe\u0301.png'.normalize('NFC')
    const nfdName = 'cafe\u0301.png'.normalize('NFD')
    const relativeUrls = new Map<string, string | null>([
      ['./images/图 1.png', '/resolved/spaced.png'],
      [`./images/${nfcName}`, '/resolved/nfc.png'],
      ['.\\images\\win.png', '/resolved/win.png'],
    ])

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'driveImage', attrs: { src: './images/%E5%9B%BE%201.png', alt: '编码图' } },
              { type: 'driveImage', attrs: { src: `./images/${nfdName}`, alt: 'NFD图' } },
              { type: 'driveImage', attrs: { src: '.%5Cimages%5Cwin.png', alt: 'Win图' } },
            ],
          },
        ],
      },
      relativeImagePreviewUrls: relativeUrls,
    })

    const imgs = container.querySelectorAll('img[src]')
    expect(imgs).toHaveLength(3)
    expect(imgs[0]?.getAttribute('src')).toBe('/resolved/spaced.png')
    expect(imgs[1]?.getAttribute('src')).toBe('/resolved/nfc.png')
    expect(imgs[2]?.getAttribute('src')).toBe('/resolved/win.png')

    // Authored relative paths in ProseMirror remain untouched
    expect(editor.state.doc.child(0).child(0).attrs.src).toBe('./images/%E5%9B%BE%201.png')
    expect(editor.state.doc.child(0).child(1).attrs.src).toBe(`./images/${nfdName}`)
    expect(editor.state.doc.child(0).child(2).attrs.src).toBe('.%5Cimages%5Cwin.png')
  })

  it('unregisters Mermaid preview when switching language away or unmounting, preserves unlisted languages, and enforces readOnly controls', async () => {
    const registered = new Map<HTMLElement, () => string>()
    const registerMermaidPreviewElement = vi.fn((el: HTMLElement, getSource: () => string) => {
      registered.set(el, getSource)
      return () => {
        registered.delete(el)
      }
    })
    const notifyEditorUpdate = vi.fn()
    const renderMermaidSvg = vi.fn(async () => createMockSvgElement())

    const { editor, container, unmount } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: 'graph LR; X-->Y' }],
          },
          {
            type: 'codeBlock',
            attrs: { language: 'dockerfile' },
            content: [{ type: 'text', text: 'FROM node:22' }],
          },
        ],
      },
      registerMermaidPreviewElement,
      notifyEditorUpdate,
      renderMermaidSvg,
    })

    expect(registered.size).toBe(1)
    const selects = container.querySelectorAll('select')
    expect(selects).toHaveLength(2)
    expect(selects[1]?.value).toBe('dockerfile')
    expect(editor.state.doc.child(1).attrs.language).toBe('dockerfile')

    // Switch mermaid block to typescript -> unregisters immediately
    await act(async () => {
      selects[0]!.value = 'typescript'
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushEffects()

    expect(registered.size).toBe(0)
    expect(editor.state.doc.child(0).attrs.language).toBe('typescript')

    // Switch back to mermaid -> re-registers; then unmount -> cleans up registration
    await act(async () => {
      selects[0]!.value = 'mermaid'
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushEffects()
    expect(registered.size).toBe(1)

    await unmount()
    expect(registered.size).toBe(0)

    // Verify readOnly hides editing actions on raw blocks/inlines and disables codeBlock language select
    const readOnlyHarness = await mountEditor({
      readOnly: true,
      content: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: 'graph TD; A-->B' }],
          },
          {
            type: 'rawMarkdownBlock',
            attrs: { kind: 'frontmatter', label: 'Frontmatter', raw: '---\ntitle: Demo\n---' },
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'rawMarkdownInline',
                attrs: { kind: 'footnote-reference', raw: '[^1]' },
              },
            ],
          },
        ],
      },
      renderMermaidSvg,
    })

    const roSelect = readOnlyHarness.container.querySelector('select')
    expect(roSelect?.disabled).toBe(true)
    expect(readOnlyHarness.container.textContent).toContain('查看源码')
    const roBlock = readOnlyHarness.container.querySelector('[data-drive-raw-markdown-block="true"]')!
    expect(roBlock.textContent).toContain('Frontmatter')
    expect(roBlock.querySelectorAll('button')).toHaveLength(0)
    const roInline = readOnlyHarness.container.querySelector('[data-drive-raw-markdown-inline="true"]')!
    expect(roInline.querySelector('button')).toBeNull()
    expect(roInline.textContent).toBe('[^1]')
  })

  it('keeps tiptap-editor.css free of hardcoded colors and reader.css/mdxeditor references', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const css = await fs.readFile(path.resolve(__dirname, 'tiptap-editor.css'), 'utf8')

    expect(css).toContain('.drive-tiptap-content')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/iu)
    expect(css).not.toMatch(/\brgba?\s*\(/iu)
    expect(css).not.toMatch(/\bhsla?\s*\(/iu)
    expect(css).not.toMatch(/\boklch\s*\(/iu)
    expect(css).not.toMatch(/reader\.css|mdxeditor/iu)
    expect(css).not.toMatch(/\[data-selected=['"]true['"]\]/iu)
    expect(css).not.toMatch(/ProseMirror-selectednode/iu)
  })

  it('renders rawMarkdownBlock and rawMarkdownInline safely without script execution, supports editing/deleting, and hides html comments', async () => {
    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'rawMarkdownBlock',
            attrs: {
              kind: 'html',
              label: null,
              raw: '<details><summary>Hi</summary><script>alert(1)</script></details>',
            },
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Inline ' },
              {
                type: 'rawMarkdownInline',
                attrs: {
                  kind: 'html',
                  label: null,
                  raw: '<script>window.__inlineXss=1</script>',
                },
              },
              { type: 'text', text: ' end' },
              {
                type: 'htmlCommentInline',
                attrs: { raw: '<!-- inline secret -->' },
              },
            ],
          },
          {
            type: 'htmlCommentBlock',
            attrs: { raw: '<!-- block secret -->' },
          },
        ],
      },
    })

    expect(container.querySelectorAll('script')).toHaveLength(0)
    expect(document.querySelectorAll('script')).toHaveLength(0)

    const blockCard = container.querySelector<HTMLElement>('[data-drive-raw-markdown-block="true"]')
    expect(blockCard).not.toBeNull()
    expect(blockCard?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
    expect(blockCard?.textContent).toContain('HTML 片段')
    expect(blockCard?.textContent).toContain('<script>alert(1)</script>')

    const blockComment = container.querySelector<HTMLElement>('[data-drive-html-comment-block="true"]')
    expect(blockComment?.hasAttribute('hidden')).toBe(true)
    expect(blockComment?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
    expect(blockComment?.textContent).toBe('')

    const inlineComment = container.querySelector<HTMLElement>('[data-drive-html-comment-inline="true"]')
    expect(inlineComment?.hasAttribute('hidden')).toBe(true)
    expect(inlineComment?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
    expect(inlineComment?.textContent).toBe('')

    // Edit rawMarkdownBlock via Modal
    await act(async () => {
      findButton('编辑源码', blockCard!).click()
    })
    await flushEffects()

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const textarea = dialog?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).not.toBeNull()
    expect(textarea.value).toContain('<script>alert(1)</script>')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, '<details><summary>Updated</summary></details>')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      findButton('保存', dialog!).click()
    })
    await flushEffects()

    expect(editor.state.doc.child(0).attrs.raw).toBe('<details><summary>Updated</summary></details>')

    // Edit rawMarkdownInline via Popover
    const inlineTrigger = container.querySelector<HTMLButtonElement>(
      '[data-drive-raw-markdown-inline="true"] button',
    )
    expect(inlineTrigger).not.toBeNull()
    expect(inlineTrigger?.closest('[data-drive-markdown-comment-excluded="true"]')).not.toBeNull()

    await act(async () => {
      inlineTrigger!.click()
    })
    await flushEffects()

    const popoverDialog = document.querySelector('[data-slot="popover-dialog"]')
    expect(popoverDialog).not.toBeNull()
    const inlineInput = popoverDialog?.querySelector('input') as HTMLInputElement
    expect(inlineInput).not.toBeNull()
    expect(inlineInput.value).toBe('<script>window.__inlineXss=1</script>')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(inlineInput, '<kbd>Cmd+K</kbd>')
      inlineInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      findButton('保存', popoverDialog!).click()
    })
    await flushEffects()

    expect(editor.state.doc.child(1).child(1).attrs.raw).toBe('<kbd>Cmd+K</kbd>')

    // Delete rawMarkdownInline via Popover
    const updatedInlineTrigger = container.querySelector<HTMLButtonElement>(
      '[data-drive-raw-markdown-inline="true"] button',
    )
    await act(async () => {
      updatedInlineTrigger!.click()
    })
    await flushEffects()

    const popoverForDelete = document.querySelector('[data-slot="popover-dialog"]')
    await act(async () => {
      findButton('删除', popoverForDelete!).click()
    })
    await flushEffects()

    expect(container.querySelector('[data-drive-raw-markdown-inline="true"]')).toBeNull()

    // Delete rawMarkdownBlock via card delete button
    await act(async () => {
      findButton('删除', blockCard!).click()
    })
    await flushEffects()

    expect(container.querySelector('[data-drive-raw-markdown-block="true"]')).toBeNull()
  })

  it('produces exact createDriveEditorTextModel offsets across normal codeBlock, Mermaid preview/source toggles, rawMarkdownBlock, and htmlCommentBlock', async () => {
    const registered = new Map<HTMLElement, () => string>()
    const registerMermaidPreviewElement = (el: HTMLElement, getSource: () => string) => {
      registered.set(el, getSource)
      return () => {
        registered.delete(el)
      }
    }
    const renderMermaidSvg = vi.fn(async () => createMockSvgElement('Diagram'))

    const { container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
          {
            type: 'codeBlock',
            attrs: { language: 'ts' },
            content: [{ type: 'text', text: 'const x = 1' }],
          },
          {
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: 'graph TD; A-->B' }],
          },
          {
            type: 'rawMarkdownBlock',
            attrs: { kind: 'html', raw: '<details>ignored</details>' },
          },
          {
            type: 'htmlCommentBlock',
            attrs: { raw: '<!-- ignored -->' },
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Tail' }] },
        ],
      },
      registerMermaidPreviewElement,
      renderMermaidSvg,
    })

    const contentRoot = container.querySelector<HTMLElement>('.drive-tiptap-content')!
    const snapshotMap = () =>
      new Map(Array.from(registered.entries()).map(([el, getSource]) => [el, getSource()]))

    const previewModel = createDriveEditorTextModel(contentRoot, snapshotMap())
    expect(previewModel.text).toBe('Introconst x = 1graph TD; A-->BTail')
    expect(previewModel.segments.find((s) => previewModel.text.slice(s.start, s.end) === 'const x = 1')?.node).not.toBeNull()
    expect(previewModel.segments.find((s) => previewModel.text.slice(s.start, s.end) === 'graph TD; A-->B')?.unmeasurable).toBe(true)

    const mermaidBlock = container.querySelectorAll<HTMLElement>('[data-drive-code-block="true"]')[1]!
    await act(async () => {
      findButton('编辑源码', mermaidBlock).click()
    })
    await flushEffects()

    expect(registered.size).toBe(0)
    const sourceModel = createDriveEditorTextModel(contentRoot, snapshotMap())
    expect(sourceModel.text).toBe('Introconst x = 1graph TD; A-->BTail')
    expect(sourceModel.segments.find((s) => sourceModel.text.slice(s.start, s.end) === 'graph TD; A-->B')?.node).not.toBeNull()

    await act(async () => {
      findButton('预览', mermaidBlock).click()
    })
    await flushEffects()

    expect(registered.size).toBe(1)
    const backToPreviewModel = createDriveEditorTextModel(contentRoot, snapshotMap())
    expect(backToPreviewModel.text).toBe('Introconst x = 1graph TD; A-->BTail')
    expect(backToPreviewModel.segments.find((s) => backToPreviewModel.text.slice(s.start, s.end) === 'graph TD; A-->B')?.unmeasurable).toBe(true)
  })

  it('Batch D: resolves explicit null relative image to empty src, blocks data/blob schemes, gates syncStandalone on docChanged, and preserves broken-image alt offsets', async () => {
    const relativeUrls = new Map<string, string | null>([
      ['./missing.png', null],
    ])

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: '前' },
              { type: 'driveImage', attrs: { src: './missing.png', alt: '缺失图' } },
              { type: 'text', text: '中' },
              { type: 'driveImage', attrs: { src: 'https://example.com/broken.png', alt: '坏图' } },
              { type: 'text', text: '后' },
              { type: 'driveImage', attrs: { src: 'data:image/svg+xml,<svg/>', alt: '内联SVG' } },
              { type: 'driveImage', attrs: { src: 'blob:https://example.com/1', alt: 'Blob图' } },
            ],
          },
        ],
      },
      relativeImagePreviewUrls: relativeUrls,
    })

    // Only https://example.com/broken.png renders an <img>; null relative and data:/blob: render fallbacks without <img>
    const imgs = container.querySelectorAll<HTMLImageElement>('img[src]')
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.getAttribute('src')).toBe('https://example.com/broken.png')

    await act(async () => {
      imgs[0]!.dispatchEvent(new Event('error'))
    })
    await flushEffects()

    const fallbacks = container.querySelectorAll<HTMLElement>('[data-drive-markdown-image-fallback="true"]')
    expect(fallbacks).toHaveLength(4)
    expect(fallbacks[0]?.getAttribute('data-drive-image-src')).toBe('./missing.png')
    expect(fallbacks[0]?.getAttribute('data-drive-markdown-image-alt')).toBe('缺失图')
    expect(fallbacks[1]?.getAttribute('data-drive-image-src')).toBe('https://example.com/broken.png')
    expect(fallbacks[1]?.getAttribute('data-drive-markdown-image-alt')).toBe('坏图')
    expect(fallbacks[2]?.getAttribute('data-drive-image-src')).toBe('data:image/svg+xml,<svg/>')
    expect(fallbacks[3]?.getAttribute('data-drive-image-src')).toBe('blob:https://example.com/1')

    // createDriveEditorTextModel must account for all broken/fallback image alts while skipping "图片无法显示"
    const contentRoot = container.querySelector<HTMLElement>('.drive-tiptap-content')!
    const model = createDriveEditorTextModel(contentRoot)
    expect(model.text).toBe('前缺失图中坏图后内联SVGBlob图')
    expect(model.text).not.toContain('图片无法显示')

    // Cursor move (selection-only transaction without docChanged) must not call doc.resolve for image nodes
    const resolveSpy = vi.spyOn(editor.state.doc, 'resolve')
    await act(async () => {
      editor.commands.setTextSelection(1)
    })
    await flushEffects()
    const imageNodePositions = new Set<number>()
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'driveImage') {
        imageNodePositions.add(pos)
      }
    })
    const imageResolveCalls = resolveSpy.mock.calls.filter(([pos]) =>
      imageNodePositions.has(pos),
    )
    expect(imageResolveCalls).toEqual([])
  })

  it('Batch D: caches Mermaid SVG across preview/source toggles, deduplicates case-insensitive languages, and selects codeBlock on diagram click', async () => {
    const renderMermaidSvg = vi.fn(async ({ source }: { readonly source: string }) =>
      createMockSvgElement(`cached:${source}`),
    )

    const { editor, container } = await mountEditor({
      content: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'Mermaid' },
            content: [{ type: 'text', text: 'flowchart TD\nA --> B' }],
          },
          {
            type: 'codeBlock',
            attrs: { language: 'TypeScript' },
            content: [{ type: 'text', text: 'const x = 1' }],
          },
        ],
      },
      renderMermaidSvg,
    })

    // Initial Mermaid render runs once
    expect(renderMermaidSvg).toHaveBeenCalledTimes(1)
    const blocks = container.querySelectorAll<HTMLElement>('[data-drive-code-block="true"]')
    const selects = container.querySelectorAll('select')
    expect(selects).toHaveLength(2)

    // No duplicate language option for 'Mermaid' or 'TypeScript'
    const mermaidOptions = Array.from(selects[0]!.options).map((o) => o.value)
    expect(mermaidOptions.filter((v) => v.toLowerCase() === 'mermaid')).toEqual(['mermaid'])
    const tsOptions = Array.from(selects[1]!.options).map((o) => o.value)
    expect(tsOptions.filter((v) => v.toLowerCase() === 'typescript')).toEqual(['typescript'])

    // Re-selecting canonical 'mermaid' / 'typescript' preserves original node.attrs.language
    await act(async () => {
      selects[0]!.value = 'mermaid'
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }))
      selects[1]!.value = 'typescript'
      selects[1]!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushEffects()
    expect(editor.state.doc.child(0).attrs.language).toBe('Mermaid')
    expect(editor.state.doc.child(1).attrs.language).toBe('TypeScript')

    // Click rendered diagram -> selects the codeBlock node via NodeSelection instead of hidden contentDOM
    const diagramFigure = blocks[0]!.querySelector<HTMLElement>('[data-drive-mermaid-diagram="true"]')!
    await act(async () => {
      diagramFigure.click()
    })
    await flushEffects()
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(0)

    // Toggle Mermaid to source and back without edits -> SVG restores from cache without calling renderMermaidSvg again
    await act(async () => {
      findButton('编辑源码', blocks[0]!).click()
    })
    await flushEffects()
    expect(blocks[0]!.querySelector('[data-drive-mermaid-rendered="true"] svg')).toBeNull()

    await act(async () => {
      findButton('预览', blocks[0]!).click()
    })
    await flushEffects()
    expect(blocks[0]!.querySelector('[data-drive-mermaid-rendered="true"] svg')).not.toBeNull()
    expect(renderMermaidSvg).toHaveBeenCalledTimes(1)
  })

  it('Batch D: guards empty rawMarkdown saves, keeps multiline inline TextArea mounted on newline deletion, focuses editor on delete, and closes overlays on readOnly', async () => {
    const content = {
      type: 'doc',
      content: [
        {
          type: 'rawMarkdownBlock',
          attrs: { kind: 'html', label: null, raw: '<div>Block</div>' },
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Before ' },
            {
              type: 'rawMarkdownInline',
              attrs: { kind: 'html', label: null, raw: '<span>Line1\nLine2</span>' },
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    let capturedEditor: Editor | null = null
    const nodeViews = createDriveTipTapNodeViews()

    function ToggleableReadOnlyHarness({ readOnly }: { readonly readOnly: boolean }) {
      const [editor] = useState(
        () =>
          new Editor({
            editable: true,
            content,
            extensions: createDriveTipTapExtensions({ nodeViews }),
          }),
      )
      useEffect(() => {
        capturedEditor = editor
        return () => {
          editor.destroy()
        }
      }, [editor])
      return (
        <DriveTipTapEditorContextProvider readOnly={readOnly}>
          <div className="drive-tiptap-content">
            <EditorContent editor={editor} />
          </div>
        </DriveTipTapEditorContextProvider>
      )
    }

    await act(async () => {
      root.render(<ToggleableReadOnlyHarness readOnly={false} />)
    })
    await flushEffects()
    harnesses.push({
      editor: capturedEditor!,
      container,
      unmount: async () => {
        await act(async () => root.unmount())
        container.remove()
      },
    })

    // 1. Block Modal: empty/whitespace disables 保存 and shows FieldError; readOnly closes modal
    const blockCard = container.querySelector<HTMLElement>('[data-drive-raw-markdown-block="true"]')!
    await act(async () => {
      findButton('编辑源码', blockCard).click()
    })
    await flushEffects()
    const modalDialog = document.querySelector('[role="dialog"]')!
    const modalTextarea = modalDialog.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(modalTextarea, '   ')
      modalTextarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(findButton('保存', modalDialog).disabled).toBe(true)
    expect(modalDialog.textContent).toContain('源码不能为空')

    // Flipping readOnly to true closes the open Modal cleanly (and stays closed when readOnly returns to false)
    await act(async () => {
      root.render(<ToggleableReadOnlyHarness readOnly={true} />)
    })
    await flushEffects()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await act(async () => {
      root.render(<ToggleableReadOnlyHarness readOnly={false} />)
    })
    await flushEffects()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const inlineTrigger = container.querySelector<HTMLButtonElement>(
      '[data-drive-raw-markdown-inline="true"] button',
    )!
    await act(async () => {
      inlineTrigger.click()
    })
    await flushEffects()

    const popoverDialog = document.querySelector('[data-slot="popover-dialog"]')!
    const inlineTextarea = popoverDialog.querySelector('textarea')!
    expect(inlineTextarea).not.toBeNull()
    inlineTextarea.focus()

    // Deleting the newline keeps the exact same <textarea> element mounted and focused
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(inlineTextarea, '<span>SingleLine</span>')
      inlineTextarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(popoverDialog.querySelector('textarea')).toBe(inlineTextarea)
    expect(document.activeElement).toBe(inlineTextarea)

    // Empty inline draft disables 保存
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(inlineTextarea, '  ')
      inlineTextarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(findButton('保存', popoverDialog).disabled).toBe(true)
    expect(popoverDialog.textContent).toContain('源码不能为空')

    // Flipping readOnly to true closes the open Popover and keeps it closed when editable again
    await act(async () => {
      root.render(<ToggleableReadOnlyHarness readOnly={true} />)
    })
    await flushEffects()
    expect(document.querySelector('[data-slot="popover-dialog"]')).toBeNull()

    await act(async () => {
      root.render(<ToggleableReadOnlyHarness readOnly={false} />)
    })
    await flushEffects()
    expect(document.querySelector('[data-slot="popover-dialog"]')).toBeNull()

    // Reopen popover and verify deleteNode calls editor.commands.focus() -> focuses editor view
    const reopenedTrigger = container.querySelector<HTMLButtonElement>(
      '[data-drive-raw-markdown-inline="true"] button',
    )!
    await act(async () => {
      reopenedTrigger.click()
    })
    await flushEffects()
    const popoverForDelete = document.querySelector('[data-slot="popover-dialog"]')!
    const focusSpy = vi.spyOn(capturedEditor!.view, 'focus')
    await act(async () => {
      findButton('删除', popoverForDelete).click()
    })
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    await flushEffects()
    expect(focusSpy).toHaveBeenCalled()
    expect(container.querySelector('[data-drive-raw-markdown-inline="true"]')).toBeNull()
  })

  it('tracks standalone image paragraph state via extension decorations during inline edits', async () => {
    const harness = await mountEditor({
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
          {
            type: 'paragraph',
            content: [{ type: 'driveImage', attrs: { src: '/object/img_standalone', alt: '独图' } }],
          },
          { type: 'paragraph', content: [{ type: 'text', text: '末段' }] },
        ],
      },
    })

    const imageWrapper = () =>
      harness.container.querySelector<HTMLElement>('[data-drive-image-wrapper="true"]')!
    expect(imageWrapper().getAttribute('data-standalone')).toBe('true')

    // Editing an unrelated paragraph keeps the image standalone
    await act(async () => {
      harness.editor.commands.insertContentAt(1, '补充')
    })
    await flushEffects()
    expect(imageWrapper().getAttribute('data-standalone')).toBe('true')

    // Inserting inline text into the image's own paragraph drops standalone status
    let imageParagraphEnd = -1
    harness.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.childCount === 1 && node.child(0).type.name === 'driveImage') {
        imageParagraphEnd = pos + node.nodeSize - 1
        return false
      }
      return undefined
    })
    expect(imageParagraphEnd).toBeGreaterThan(0)
    await act(async () => {
      harness.editor.commands.insertContentAt(imageParagraphEnd, '说明')
    })
    await flushEffects()
    expect(imageWrapper().getAttribute('data-standalone')).toBeNull()
  })
})
