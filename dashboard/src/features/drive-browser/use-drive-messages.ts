import { useCallback, useMemo } from 'react'
import type { DriveMessageDto } from '@synapse/shared'
import { useAuthStore } from '@/stores/auth-store'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { DriveDocumentImageUploadContext, DriveMessageApiContext } from '@/lib/api'
import { trackedDriveMessageApi as api } from './shared/drive-telemetry-api'

const EMPTY_MESSAGES: readonly DriveMessageDto[] = []

export type DriveMessageContext = DriveMessageApiContext

export function driveMessagesQueryKey(context: DriveMessageContext) {
  return context.context === 'owner'
    ? ['drive-messages', 'owner', context.itemId] as const
    : ['drive-messages', 'share', context.shareId, context.itemId ?? null] as const
}

export function useDriveMessages(requestedContext: DriveMessageContext | undefined) {
  const sessionReady = useAuthStore((state) => state.auth.initialized !== false)
  const sessionPending = requestedContext?.context === 'share' && !sessionReady
  const context = sessionPending ? undefined : requestedContext
  const client = useQueryClient()
  const queryKey = context ? driveMessagesQueryKey(context) : ['drive-messages', 'disabled'] as const
  const query = useQuery({
    queryKey,
    enabled: Boolean(context),
    refetchOnWindowFocus: true,
    queryFn: () => context ? api.list(context) : Promise.resolve({ itemId: '', canPost: false, messages: [] }),
  })
  const invalidate = useCallback(
    () => client.invalidateQueries({ queryKey }),
    [client, context?.context, context?.context === 'share' ? context.shareId : null, context?.itemId ?? null],
  )
  const imageUploadContext = useMemo<DriveDocumentImageUploadContext | undefined>(() => {
    if (!context) return undefined
    return context.context === 'owner'
      ? { kind: 'owner', itemId: context.itemId, purpose: 'message' }
      : { kind: 'share', shareId: context.shareId, itemId: context.itemId, purpose: 'message' }
  }, [context?.context, context?.context === 'share' ? context.shareId : null, context?.itemId ?? null])
  const create = useMutation({ mutationFn: (body: string) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.create(context, body)
  }, onSuccess: invalidate })
  const update = useMutation({ mutationFn: (input: { messageId: string; body: string }) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.update(context, input.messageId, input.body)
  }, onSuccess: invalidate })
  const remove = useMutation({ mutationFn: (messageId: string) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.delete(context, messageId)
  }, onSuccess: invalidate })
  const reply = useMutation({ mutationFn: (input: { messageId: string; parentCommentId: string | null; body: string }) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.reply(context, input.messageId, input.parentCommentId, input.body)
  }, onSuccess: invalidate })
  const updateComment = useMutation({ mutationFn: (input: { commentId: string; body: string }) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.updateComment(context, input.commentId, input.body)
  }, onSuccess: invalidate })
  const deleteComment = useMutation({ mutationFn: (commentId: string) => {
    if (!context) throw new Error('Drive message context is missing.')
    return api.deleteComment(context, commentId)
  }, onSuccess: invalidate })
  return {
    imageUploadContext,
    messages: query.data?.messages ?? EMPTY_MESSAGES,
    canPost: query.data?.canPost ?? false,
    loading: sessionPending || query.isLoading,
    refreshing: query.isFetching,
    error: query.error instanceof Error ? query.error.message : null,
    refresh: query.refetch,
    invalidate,
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    reply: reply.mutateAsync,
    updateComment: updateComment.mutateAsync,
    deleteComment: deleteComment.mutateAsync,
  }
}
