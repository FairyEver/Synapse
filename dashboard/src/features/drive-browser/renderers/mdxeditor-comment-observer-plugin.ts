import {
  $isCodeBlockNode,
  CodeBlockNode,
  createRootEditorSubscription$,
  lexical,
  realmPlugin,
  viewMode$,
  type ViewMode,
} from '@mdxeditor/editor'
import type { DriveEditorCodeBlockTextReader } from './drive-editor-comment-geometry'

type LexicalEditor = ReturnType<typeof lexical.createEditor>

const EMPTY_CODE_BLOCK_TEXT_BY_ELEMENT: ReadonlyMap<HTMLElement, string> =
  new Map()

type MdxEditorCommentObserverPluginParams = {
  readonly onEditorUpdate: () => void
  readonly onViewModeChange: (mode: ViewMode) => void
  readonly onCodeBlockTextReaderChange?: (
    reader: DriveEditorCodeBlockTextReader | null
  ) => void
}

export const mdxEditorCommentObserverPlugin =
  realmPlugin<MdxEditorCommentObserverPluginParams>({
    init(realm, params) {
      if (!params) return
      realm.sub(viewMode$, params.onViewModeChange)
      realm.pub(createRootEditorSubscription$, (editor) => {
        const reader: DriveEditorCodeBlockTextReader = () =>
          readCodeBlockTextByElement(editor)
        let readerAttached = false
        const attachReader = (rootElement: HTMLElement | null) => {
          if (rootElement) {
            readerAttached = true
            params.onCodeBlockTextReaderChange?.(reader)
            params.onEditorUpdate()
          } else if (readerAttached) {
            readerAttached = false
            params.onCodeBlockTextReaderChange?.(null)
          }
        }
        const unregisterRoot = editor.registerRootListener((rootElement) => {
          attachReader(rootElement)
        })
        const unregisterUpdate = editor.registerUpdateListener(() => {
          if (!readerAttached && editor.getRootElement()) {
            attachReader(editor.getRootElement())
            return
          }
          params.onEditorUpdate()
        })
        if (editor.getRootElement()) {
          attachReader(editor.getRootElement())
        } else {
          params.onEditorUpdate()
        }
        return () => {
          unregisterRoot()
          unregisterUpdate()
          if (readerAttached) {
            readerAttached = false
            params.onCodeBlockTextReaderChange?.(null)
          }
        }
      })
    },
  })

function readCodeBlockTextByElement(
  editor: LexicalEditor
): ReadonlyMap<HTMLElement, string> {
  if (!editor.getRootElement()) return EMPTY_CODE_BLOCK_TEXT_BY_ELEMENT
  const result = new Map<HTMLElement, string>()
  editor.getEditorState().read(() => {
    for (const node of lexical.$nodesOfType(CodeBlockNode)) {
      if (!$isCodeBlockNode(node)) continue
      const element = editor.getElementByKey(node.getKey())
      if (element) result.set(element, node.getCode())
    }
  })
  return result.size > 0 ? result : EMPTY_CODE_BLOCK_TEXT_BY_ELEMENT
}
