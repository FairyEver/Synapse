import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { DriveChangeHistoryPage } from '@/features/drive-browser/change-history/drive-change-history-page'

export const Route = createFileRoute('/share/$shareId_/changes')({
  validateSearch: parseSharePasswordSearch,
  component: RouteComponent,
})

function RouteComponent() {
  const { shareId } = Route.useParams()
  const { password } = Route.useSearch()
  const navigate = Route.useNavigate()
  const clearPasswordSearch = useCallback(() => {
    void navigate({
      replace: true,
      search: (prev) => ({ ...prev, password: undefined }),
    })
  }, [navigate])

  return (
    <DriveChangeHistoryPage
      key={`share:${shareId}`}
      context='share'
      shareId={shareId}
      initialPassword={password}
      onInitialPasswordConsumed={clearPasswordSearch}
    />
  )
}

function parseSharePasswordSearch(search: Record<string, unknown>): {
  password?: string
} {
  return typeof search.password === 'string' && search.password.length > 0
    ? { password: search.password }
    : {}
}
