import { DEFAULT_AGENT_WORKSPACE_PROJECT_ID } from "@/lib/default-agent-workspace"
import type { SynapseProjectConfig } from "@/types/config"

type AgentProjectScope = {
  readonly projectIds: string[]
  readonly defaultProjectId?: string
}

function resolveAgentProjectScope(
  projects: readonly SynapseProjectConfig[],
): AgentProjectScope {
  const configuredProjectIds = unique(projects.map((project) => project.id).filter(Boolean))
    .filter((projectId) => projectId !== DEFAULT_AGENT_WORKSPACE_PROJECT_ID)
  const projectIds = [DEFAULT_AGENT_WORKSPACE_PROJECT_ID, ...configuredProjectIds]

  return {
    projectIds,
    defaultProjectId: DEFAULT_AGENT_WORKSPACE_PROJECT_ID,
  }
}

function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values))
}

export {
  resolveAgentProjectScope,
  type AgentProjectScope,
}
