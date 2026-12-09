import {
  $isCodeBlockNode,
  createRootEditorSubscription$,
  lexical,
  realmPlugin,
  viewMode$,
  type ViewMode,
} from '@mdxeditor/editor'
import type { DriveEditorCodeBlockTextReader } from './drive-editor-comment-geometry'

type LexicalEditor = ReturnType<typeof lexical.createEditor>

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
        params.onCodeBlockTextReaderChange?.(reader)
        const unregister = editor.registerUpdateListener(params.onEditorUpdate)
        params.onEditorUpdate()
        return () => {
          unregister()
          params.onCodeBlockTextReaderChange?.(null)
        }
      })
    },
  })

function readCodeBlockTextByElement(
  editor: LexicalEditor
): ReadonlyMap<HTMLElement, string> {
  const result = new Map<HTMLElement, string>()
  editor.getEditorState().read(() => {
    const visit = (node: lexical.LexicalNode): void => {
      if ($isCodeBlockNode(node)) {
        const element = editor.getElementByKey(node.getKey())
        if (element) result.set(element, node.getCode())
        return
      }
      if (lexical.$isElementNode(node)) {
        for (const child of node.getChildren()) visit(child)
      }
    }
    visit(lexical.$getRoot())
  })
  return result
}
