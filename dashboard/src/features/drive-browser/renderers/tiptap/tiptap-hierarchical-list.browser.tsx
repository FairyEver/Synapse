import { describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DriveTipTapRenderer } from './tiptap-renderer'
import { TipTapMessageEditor } from './tiptap-message-editor'
import type { DriveBrowserItemDto, DriveBrowserPreviewDto } from '@synapse/shared'

const COMPLEX_DOC_MD = `---
title: Complex Doc
---

# Title

3. Ordered third
4. Ordered fourth

   7. Nested seventh
   8. Nested eighth

* Plain star
* [x] Checked task
* [ ] Open task

\`\`\`mermaid
graph TD
    A[Start] --> B[End]
\`\`\`

| Col A | Col B |
| --- | --- |
| 1 | 2 |
| extra | mid | third |

<details>
<summary>Details</summary>
Inner
</details>

<script>window.__tiptapXssProbe = 'BAD'</script>
`

describe('TipTap real-browser stability with editable ordered lists and complex markdown', () => {
  it('mounts editable DriveTipTapRenderer with nested ordered lists without freezing and sets hierarchical markers', async () => {
    const container = document.createElement('div')
    container.style.height = '750px'
    container.style.width = '1200px'
    document.body.appendChild(container)
    const root = createRoot(container)
    const queryClient = new QueryClient()
    const item = {
      id: 'item-repro-full',
      name: 'repro.md',
      kind: 'file',
      mimeType: 'text/markdown',
      size: COMPLEX_DOC_MD.length,
      updatedAt: '2026-12-09T00:00:00.000Z',
    } as unknown as DriveBrowserItemDto
    const preview = {
      kind: 'text',
      text: COMPLEX_DOC_MD,
      truncated: false,
      relativeImages: [],
    } as unknown as DriveBrowserPreviewDto

    try {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DriveTipTapRenderer
            current={item}
            preview={preview}
            edit={{
              canEdit: true,
              currentVersionId: 'v1',
            }}
            editContext={{
              savingText: false,
              reloading: false,
              saveText: async () => undefined,
              reload: async () => undefined,
            }}
          />
        </QueryClientProvider>,
      )

      await new Promise((resolve) => setTimeout(resolve, 400))

      const markers = Array.from(
        container.querySelectorAll<HTMLLIElement>('.drive-tiptap-content ol > li'),
      ).map((li) => li.getAttribute('data-drive-list-marker'))

      expect(markers).toEqual(['3.', '4.', '4.7', '4.8'])
      const taskItems = Array.from(
        container.querySelectorAll<HTMLLIElement>(".drive-tiptap-content ul[data-type='taskList'] > li"),
      )
      expect(taskItems.length).toBe(2)
      for (const taskItem of taskItems) {
        expect(getComputedStyle(taskItem).display).toBe('flex')
      }
      expect((window as unknown as { __tiptapXssProbe?: unknown }).__tiptapXssProbe).toBeUndefined()
    } finally {
      root.unmount()
      container.remove()
    }
  })

  it('mounts editable DriveTipTapMessageEditor with ordered lists without freezing', async () => {
    const container = document.createElement('div')
    container.style.width = '390px'
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      root.render(
        <TipTapMessageEditor
          value={'1. First step\n2. Second step\n\n   5. Sub step\n'}
          onChange={() => undefined}
        />,
      )

      await new Promise((resolve) => setTimeout(resolve, 350))

      const markers = Array.from(
        container.querySelectorAll<HTMLLIElement>('.drive-tiptap-content ol > li'),
      ).map((li) => li.getAttribute('data-drive-list-marker'))

      expect(markers).toEqual(['1.', '2.', '2.5'])
    } finally {
      root.unmount()
      container.remove()
    }
  })
})
