import { describe, expect, it } from "vitest"

import {
  DEFAULT_AGENT_WORKSPACE_PROJECT_ID,
  DEFAULT_AGENT_WORKSPACE_PROJECT_NAME,
} from "@/lib/default-agent-workspace"
import { resolveAgentProjectScope } from "../project-resolution"

describe("resolveAgentProjectScope", () => {
  it("always includes the built-in local Agent workspace when no configured projects exist", () => {
    expect(resolveAgentProjectScope([])).toEqual({
      defaultProjectId: DEFAULT_AGENT_WORKSPACE_PROJECT_ID,
      projectIds: [DEFAULT_AGENT_WORKSPACE_PROJECT_ID],
    })
  })

  it("prepends the built-in local Agent workspace before configured projects and deduplicates ids", () => {
    expect(resolveAgentProjectScope([
      { id: "project-2", name: "Other", path: "/Users/liyang/Other" },
      { id: "project-1", name: "Desktop Project", path: "/Users/liyang/Desktop" },
      { id: "project-1", name: "Duplicate", path: "/Users/liyang/Desktop" },
      { id: DEFAULT_AGENT_WORKSPACE_PROJECT_ID, name: "Default", path: "/default" },
    ])).toEqual({
      defaultProjectId: DEFAULT_AGENT_WORKSPACE_PROJECT_ID,
      projectIds: [DEFAULT_AGENT_WORKSPACE_PROJECT_ID, "project-2", "project-1"],
    })
  })

  it("keeps the built-in workspace display name stable", () => {
    expect(DEFAULT_AGENT_WORKSPACE_PROJECT_NAME).toBe("本地对话")
  })
})
