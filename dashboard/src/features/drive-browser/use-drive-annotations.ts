import { useAuthStore } from '@/stores/auth-store'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  DriveAnnotationCommentUpdateInput,
  DriveAnnotationCreateInput,
  DriveAnnotationReplyInput,
  DriveAnnotationThreadDto,
  DriveAnnotationThreadStatusUpdateInput,
} from '@synapse/shared'
import { trackedDriveAnnotationApi as driveAnnotationApi } from './shared/drive-telemetry-api'
import { startDriveOperation } from './shared/drive-telemetry'

export type DriveAnnotationContext =
  | { readonly context: 'owner'; readonly itemId: string }
  | { readonly context: 'share'; readonly shareId: string; readonly itemId?: string | null; readonly canComment?: boolean }

const EMPTY_THREADS: readonly DriveAnnotationThreadDto[] = []

export function driveAnnotationsQueryKey(input: DriveAnnotationContext) {
  return input.context === 'owner'
    ? ['drive-annotations', 'owner', input.itemId] as const
    : ['drive-annotations', 'share', input.shareId, input.itemId ?? null] as const
}

export function useDriveAnnotations(requestedContext: DriveAnnotationContext | null | undefined) {
  const sessionReady = useAuthStore((state) => state.auth.initialized !== false)
  const sessionPending = requestedContext?.context === 'share' && !sessionReady
  const input = sessionPending ? undefined : requestedContext
  const queryClient = useQueryClient()
  const queryKey = input ? driveAnnotationsQueryKey(input) : ['drive-annotations', 'disabled'] as const
  const query = useQuery({
    queryKey,
    enabled: Boolean(input),
    queryFn: () => {
      if (!input) return Promise.resolve([] as DriveAnnotationThreadDto[])
      return input.context === 'owner'
        ? driveAnnotationApi.listOwner(input.itemId)
        : driveAnnotationApi.listShare(input.shareId, input.itemId)
    },
  })
  const invalidate = async () => {
    if (!input) return
    await queryClient.invalidateQueries({ queryKey })
  }
  const createMutation = useMutation({
    mutationFn: (body: DriveAnnotationCreateInput) => {
      if (!input) throw new Error('Drive annotation context is missing.')
      return trackAnnotationOperation('web.drive.comment.create', () => input.context === 'owner'
        ? driveAnnotationApi.createOwner(input.itemId, body)
        : driveAnnotationApi.createShare(input.shareId, input.itemId, body))
    },
    onSuccess: invalidate,
  })
  const replyMutation = useMutation({
    mutationFn: (variables: { readonly threadId: string } & DriveAnnotationReplyInput) => {
      if (!input) throw new Error('Drive annotation context is missing.')
      const { threadId, ...body } = variables
      return trackAnnotationOperation('web.drive.comment.reply', () => input.context === 'owner'
        ? driveAnnotationApi.replyOwner(input.itemId, threadId, body)
        : driveAnnotationApi.replyShare(input.shareId, input.itemId, threadId, body))
    },
    onSuccess: invalidate,
  })
  const updateMutation = useMutation({
    mutationFn: (variables: { readonly commentId: string } & DriveAnnotationCommentUpdateInput) => {
      if (!input) throw new Error('Drive annotation context is missing.')
      const { commentId, ...body } = variables
      return trackAnnotationOperation('web.drive.comment.update', () => input.context === 'owner'
        ? driveAnnotationApi.updateOwnerComment(input.itemId, commentId, body)
        : driveAnnotationApi.updateShareComment(input.shareId, input.itemId, commentId, body))
    },
    onSuccess: invalidate,
  })
  const updateStatusMutation = useMutation({
    mutationFn: (variables: { readonly threadId: string } & DriveAnnotationThreadStatusUpdateInput) => {
      if (!input) throw new Error('Drive annotation context is missing.')
      const { threadId, ...body } = variables
      return trackAnnotationOperation('web.drive.comment.status-update', () => input.context === 'owner'
        ? driveAnnotationApi.updateOwnerThreadStatus(input.itemId, threadId, body)
        : driveAnnotationApi.updateShareThreadStatus(input.shareId, input.itemId, threadId, body))
    },
    onSuccess: async (thread) => {
      // Replace only the changed discussion without dropping any mounted composers.
      queryClient.setQueryData<DriveAnnotationThreadDto[]>(queryKey, (threads) =>
        threads?.map((current) => current.id === thread.id ? thread : current))
      await invalidate()
    },
  })
  const deleteCommentMutation = useMutation({
    mutationFn: (commentId: string) => {
      if (!input) throw new Error('Drive annotation context is missing.')
      return trackAnnotationOperation('web.drive.comment.delete', () => input.context === 'owner'
        ? driveAnnotationApi.deleteOwnerComment(input.itemId, commentId)
        : driveAnnotationApi.deleteShareComment(input.shareId, input.itemId, commentId))
    },
    onSuccess: invalidate,
  })
  return {
    threads: query.data ?? EMPTY_THREADS,
    loading: sessionPending || query.isLoading,
    refreshing: query.isFetching,
    error: query.error instanceof Error ? query.error.message : null,
    refresh: query.refetch,
    invalidate,
    createThread: createMutation.mutateAsync,
    creatingThread: createMutation.isPending,
    reply: replyMutation.mutateAsync,
    replying: replyMutation.isPending,
    updateComment: updateMutation.mutateAsync,
    updateThreadStatus: updateStatusMutation.mutateAsync,
    updatingComment: updateMutation.isPending,
    deleteComment: deleteCommentMutation.mutateAsync,
    deletingComment: deleteCommentMutation.isPending,
  }
}

async function trackAnnotationOperation<T>(eventKey: string, operation: () => Promise<T>): Promise<T> {
  const finish = startDriveOperation(eventKey, 'drive-comments')
  try {
    const result = await operation()
    finish('success')
    return result
  } catch (error) {
    finish('failure')
    throw error
  }
}
