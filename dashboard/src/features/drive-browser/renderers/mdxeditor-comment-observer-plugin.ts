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
        const codeBlockKeys = new Set<string>()
        const unregisterMutation = editor.registerMutationListener(
          CodeBlockNode,
          (mutations) => {
            for (const [key, mutation] of mutations) {
              if (mutation === 'destroyed') codeBlockKeys.delete(key)
              else codeBlockKeys.add(key)
            }
          },
          { skipInitialization: false }
        )
        const reader: DriveEditorCodeBlockTextReader = () =>
          readCodeBlockTextByElement(editor, codeBlockKeys)
        params.onCodeBlockTextReaderChange?.(reader)
        const unregisterUpdate = editor.registerUpdateListener(
          params.onEditorUpdate
        )
        params.onEditorUpdate()
        return () => {
          unregisterMutation()
          unregisterUpdate()
          codeBlockKeys.clear()
          params.onCodeBlockTextReaderChange?.(null)
        }
      })
    },
  })

function readCodeBlockTextByElement(
  editor: LexicalEditor,
  codeBlockKeys: ReadonlySet<string>
): ReadonlyMap<HTMLElement, string> {
  if (codeBlockKeys.size === 0) return EMPTY_CODE_BLOCK_TEXT_BY_ELEMENT
  const result = new Map<HTMLElement, string>()
  editor.getEditorState().read(() => {
    for (const key of codeBlockKeys) {
      const node = lexical.$getNodeByKey(key)
      if (!$isCodeBlockNode(node)) continue
      const element = editor.getElementByKey(key)
      if (element) result.set(element, node.getCode())
    }
  })
  return result
}
