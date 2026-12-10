import { describe, expect, it } from "vitest"

import { DATABASE_DOMAIN } from "../../database/shared/capability-registry"
import {
  MODEL_PRICE_DOMAIN,
  MODEL_PRICE_MCP_TOOL_ACTIONS,
  buildModelPriceTools,
} from "../../synapse-capabilities/shared/model-price-domain"
import {
  APP_DOMAIN,
  APP_MCP_TOOL_ACTIONS,
  buildAppTools,
} from "../../synapse-capabilities/shared/app-domain"
import { TERMINAL_CAPABILITY_CATALOG } from "../../app-capabilities/terminal/shared/capability"
import {
  ACCOUNT_LOGIN_START_MCP_TOOL_NAME,
  ACCOUNT_STATE_GET_MCP_TOOL_NAME,
} from "../../app-capabilities/account/shared/capability"
import { buildNotificationTools } from "../../app-capabilities/account/shared/notification-mcp"
import {
  SECRETS_CAPABILITY_IDS,
  SECRETS_MCP_TOOL_NAMES,
} from "../../app-capabilities/secrets/shared/capability"
import { SECRET_NAME_REGEX } from "../../app-capabilities/secrets/shared/schema"
import { SYSTEM_NOTIFIER_TRIGGER_MCP_TOOL_NAME } from "../../app-capabilities/system-notifier/shared/capability"
import { PROBLEM_FEEDBACK_SUBMIT_MCP_TOOL_NAME } from "../../app-capabilities/problem-feedback/shared/capability"
import {
  JSON_REPAIR_CAPABILITY_ID,
  JSON_REPAIR_MCP_TOOL_NAME,
} from "../../app-capabilities/json-repair/shared/capability"
import {
  HTML_GENERATOR_EJS_CAPABILITY_ID,
  HTML_GENERATOR_EJS_FILE_CAPABILITY_ID,
  HTML_GENERATOR_EJS_FILE_MCP_TOOL_NAME,
  HTML_GENERATOR_EJS_MCP_TOOL_NAME,
} from "../../app-capabilities/html-generator/shared/capability"
import {
  TEXT_EXTRACTOR_CAPABILITY_ID,
  TEXT_EXTRACTOR_MCP_TOOL_NAME,
  TEXT_EXTRACTOR_TO_FILE_CAPABILITY_ID,
  TEXT_EXTRACTOR_TO_FILE_MCP_TOOL_NAME,
} from "../../app-capabilities/text-extractor/shared/capability"
import {
  AGENT_CONVERSATION_CAPABILITY_CATALOG,
  AGENT_CONVERSATION_OPEN_CAPABILITY_ID,
  AGENT_CONVERSATION_OPEN_MCP_TOOL_NAME,
} from "../../app-capabilities/agent/shared/capability"
import {
  MCP_TOOL_ACTIONS,
  buildAllMcpTools,
  getActionDomainId,
} from "../../synapse-capabilities/shared/registry"
import { isCanonicalCapabilityId } from "../../synapse-capabilities/shared/naming"
import { buildWorkflowTools } from "../../synapse-capabilities/shared/workflow-domain"

describe("Synapse capability domains", () => {
  it("keeps Database capabilities in the Database domain", () => {
    expect(DATABASE_DOMAIN.id).toBe("database")
    expect(DATABASE_DOMAIN.capabilities.map((capability) => capability.id)).toContain("app.database.table.list")
  })

  it("keeps every MCP tool schema compatible with clients that reject top-level combinators", () => {
    for (const tool of buildAllMcpTools()) {
      expect(tool.inputSchema, tool.name).not.toHaveProperty("oneOf")
      expect(tool.inputSchema, tool.name).not.toHaveProperty("anyOf")
      expect(tool.inputSchema, tool.name).not.toHaveProperty("allOf")
    }
  })
})

describe("App capability naming", () => {
  it("accepts generate as a canonical app capability action", () => {
    expect(isCanonicalCapabilityId("app.document_template.docx.generate")).toBe(true)
    expect(isCanonicalCapabilityId(HTML_GENERATOR_EJS_CAPABILITY_ID)).toBe(true)
    expect(isCanonicalCapabilityId(HTML_GENERATOR_EJS_FILE_CAPABILITY_ID)).toBe(true)
  })

  it("accepts extract as a canonical app capability action", () => {
    expect(isCanonicalCapabilityId(TEXT_EXTRACTOR_CAPABILITY_ID)).toBe(true)
    expect(isCanonicalCapabilityId(TEXT_EXTRACTOR_TO_FILE_CAPABILITY_ID)).toBe(true)
    expect(isCanonicalCapabilityId("app.system_notifier.notification.trigger")).toBe(true)
    expect(isCanonicalCapabilityId(JSON_REPAIR_CAPABILITY_ID)).toBe(true)
  })
})

describe("App capability domain", () => {
  it("registers document template docx generation", () => {
    expect(APP_DOMAIN.id).toBe("app")
    expect(APP_DOMAIN.capabilities).toContainEqual(expect.objectContaining({
      id: AGENT_CONVERSATION_OPEN_CAPABILITY_ID,
      mutates: false,
    }))
    expect(APP_DOMAIN.capabilities).toContainEqual(expect.objectContaining({
      id: TEXT_EXTRACTOR_CAPABILITY_ID,
      mutates: false,
    }))
    expect(APP_DOMAIN.capabilities).toContainEqual(expect.objectContaining({
      id: JSON_REPAIR_CAPABILITY_ID,
      mutates: false,
    }))
    expect(APP_DOMAIN.capabilities.map((capability) => capability.id)).toContain("app.document_template.docx.generate")
    expect(APP_MCP_TOOL_ACTIONS[TEXT_EXTRACTOR_MCP_TOOL_NAME])
      .toBe(TEXT_EXTRACTOR_CAPABILITY_ID)
    expect(APP_MCP_TOOL_ACTIONS.app_document_template_docx_generate).toBe("app.document_template.docx.generate")
    expect(buildAppTools().map((tool) => tool.name)).toEqual([
      "app_connectors_portal_link_credential_get",
      "app_connectors_portal_link_test_credential_get",
      "app_update_state_get",
      "app_update_check",
      "app_update_run",
      "app_desktop_restart",
      ACCOUNT_STATE_GET_MCP_TOOL_NAME,
      ACCOUNT_LOGIN_START_MCP_TOOL_NAME,
      ...buildNotificationTools().map((tool) => tool.name),
      ...AGENT_CONVERSATION_CAPABILITY_CATALOG.map((capability) => capability.toolName),
      TEXT_EXTRACTOR_MCP_TOOL_NAME,
      TEXT_EXTRACTOR_TO_FILE_MCP_TOOL_NAME,
      "app_document_template_docx_generate",
      "app_file_opener_file_open",
      "app_text_file_writer_file_write",
      HTML_GENERATOR_EJS_MCP_TOOL_NAME,
      HTML_GENERATOR_EJS_FILE_MCP_TOOL_NAME,
      ...TERMINAL_CAPABILITY_CATALOG.map((capability) => capability.toolName),
      SYSTEM_NOTIFIER_TRIGGER_MCP_TOOL_NAME,
      PROBLEM_FEEDBACK_SUBMIT_MCP_TOOL_NAME,
      JSON_REPAIR_MCP_TOOL_NAME,
      ...Object.values(SECRETS_MCP_TOOL_NAMES),
    ])
    expect(APP_MCP_TOOL_ACTIONS.app_terminal_session_resize).toBe("app.terminal.session.resize")
    expect(APP_MCP_TOOL_ACTIONS[AGENT_CONVERSATION_OPEN_MCP_TOOL_NAME])
      .toBe(AGENT_CONVERSATION_OPEN_CAPABILITY_ID)
    expect(APP_MCP_TOOL_ACTIONS.app_terminal_group_rename).toBe("app.terminal.group.rename")
    expect(APP_MCP_TOOL_ACTIONS.app_terminal_group_launch_update).toBe("app.terminal.group_launch.update")
    expect(APP_MCP_TOOL_ACTIONS.app_terminal_group_delete).toBe("app.terminal.group.delete")
    expect(APP_MCP_TOOL_ACTIONS.app_secrets_item_list).toBe("app.secrets.item.list")
    expect(APP_MCP_TOOL_ACTIONS.app_secrets_item_upsert).toBe("app.secrets.item.upsert")
  })
})

describe("Model price capability domain", () => {
  it("registers model price rule actions", () => {
    expect(MODEL_PRICE_DOMAIN.id).toBe("model_price")
    expect(MODEL_PRICE_DOMAIN.capabilities.map((capability) => capability.id)).toEqual([
      "app.model_price.preset.list",
      "app.model_price.preset.import",
      "app.model_price.rule.list",
      "app.model_price.rule.get",
      "app.model_price.rule.create",
      "app.model_price.rule.update",
      "app.model_price.rule.clear",
      "app.model_price.rule.delete",
      "app.model_price.rule.enable",
      "app.model_price.rule.disable",
    ])
  })

  it("maps model price MCP tools to canonical actions", () => {
    expect(MODEL_PRICE_MCP_TOOL_ACTIONS.app_model_price_preset_import).toBe("app.model_price.preset.import")
    expect(MODEL_PRICE_MCP_TOOL_ACTIONS.app_model_price_rule_update).toBe("app.model_price.rule.update")
    expect(MODEL_PRICE_MCP_TOOL_ACTIONS.app_model_price_rule_clear).toBe("app.model_price.rule.clear")
    expect(MODEL_PRICE_MCP_TOOL_ACTIONS.app_model_price_rule_disable).toBe("app.model_price.rule.disable")
  })

  it("defines model price MCP schemas with ruleId-based mutations", () => {
    const tools = buildModelPriceTools()
    expect(tools.find((tool) => tool.name === "app_model_price_rule_get")?.inputSchema.required).toEqual(["ruleId"])
    expect(tools.find((tool) => tool.name === "app_model_price_rule_update")?.inputSchema.required).toEqual(["ruleId"])
    expect(tools.find((tool) => tool.name === "app_model_price_rule_delete")?.inputSchema.required).toEqual(["ruleId"])
    expect(tools.find((tool) => tool.name === "app_model_price_rule_update")?.inputSchema.properties).not.toHaveProperty("enabled")
  })

  it("combines model price tools with all MCP tools", () => {
    const toolNames = buildAllMcpTools().map((tool) => tool.name)
    expect(toolNames).not.toContain("app_model_price_used_model_list")
    expect(toolNames).toContain("app_model_price_rule_create")
    expect(toolNames).toContain("app_model_price_rule_delete")
    expect(MCP_TOOL_ACTIONS.app_model_price_rule_enable).toBe("app.model_price.rule.enable")
    expect(getActionDomainId("app.model_price.rule.list")).toBe("model_price")
  })
})

describe("Secrets app capability surface", () => {
  it("registers user-scoped secret CRUD actions in the App domain", () => {
    expect(APP_DOMAIN.capabilities.map((capability) => capability.id)).toEqual(expect.arrayContaining([
      ...SECRETS_CAPABILITY_IDS,
    ]))
    expect(SECRETS_CAPABILITY_IDS).toEqual([
      "app.secrets.item.list",
      "app.secrets.item.get",
      "app.secrets.item.create",
      "app.secrets.item.update",
      "app.secrets.item.upsert",
      "app.secrets.item.delete",
    ])
  })

  it("maps secret MCP tools to canonical app actions", () => {
    expect(APP_MCP_TOOL_ACTIONS.app_secrets_item_list).toBe("app.secrets.item.list")
    expect(APP_MCP_TOOL_ACTIONS.app_secrets_item_get).toBe("app.secrets.item.get")
    expect(APP_MCP_TOOL_ACTIONS.app_secrets_item_upsert).toBe("app.secrets.item.upsert")
    expect(Object.values(SECRETS_MCP_TOOL_NAMES)).toEqual([
      "app_secrets_item_list",
      "app_secrets_item_get",
      "app_secrets_item_create",
      "app_secrets_item_update",
      "app_secrets_item_upsert",
      "app_secrets_item_delete",
    ])
  })

  it("keeps secret list from exposing a value field", () => {
    const listTool = buildAppTools().find((tool) => tool.name === "app_secrets_item_list")
    expect(listTool?.inputSchema.properties).not.toHaveProperty("includeValue")
    expect(listTool?.inputSchema.properties).not.toHaveProperty("value")
    expect(listTool?.inputSchema.properties).not.toHaveProperty("repositoryUuid")
    expect(listTool?.description).not.toContain("repository")
  })

  it("does not expose repositoryUuid on secret tools", () => {
    for (const tool of buildAppTools().filter((item) => item.name.startsWith("app_secrets_item_"))) {
      expect(tool.inputSchema.properties).not.toHaveProperty("repositoryUuid")
    }
  })

  it("advertises the runtime secret name constraint on every named secret tool", () => {
    const namedTools = buildAppTools().filter((item) => (
      item.name.startsWith("app_secrets_item_")
      && item.inputSchema.required?.includes("name")
    ))

    expect(namedTools).toHaveLength(5)
    for (const tool of namedTools) {
      expect(tool.inputSchema.properties.name).toEqual(expect.objectContaining({
        pattern: SECRET_NAME_REGEX.source,
      }))
    }
  })
})

describe("Secrets combined MCP tools", () => {
  it("combines Secrets tools with all MCP tools without retired repository or content tools", () => {
    const toolNames = buildAllMcpTools().map((tool) => tool.name)
    expect(toolNames).not.toContain("app_settings_repository_item_list")
    expect(toolNames).not.toContain("app_resource_repository_skill_list")
    expect(toolNames).toContain("app_secrets_item_list")
    expect(toolNames).toContain("app_secrets_item_upsert")
    expect(toolNames).not.toContain(["variable", "item", "list"].join("_"))
    expect(toolNames).not.toContain(["app", "settings", "variable", "item", "list"].join("_"))
    expect(MCP_TOOL_ACTIONS.app_secrets_item_delete).toBe("app.secrets.item.delete")
    expect(getActionDomainId("app.settings.repository.item.list")).toBeNull()
    expect(getActionDomainId("app.resource_repository.skill.list")).toBeNull()
    expect(getActionDomainId("app.secrets.item.upsert")).toBe("app")
    expect(getActionDomainId(["app", "settings", "variable", "item", "upsert"].join("."))).toBeNull()
  })
})

describe("Workflow MCP tool schemas", () => {
  function tool(name: string) {
    const found = buildWorkflowTools().find((item) => item.name === name)
    if (!found) throw new Error(`Missing workflow tool ${name}`)
    return found
  }

  it("exposes workflow-level default project, provider, model tier, and timeout fields", () => {
    const createProperties = tool("app_workflow_definition_create").inputSchema.properties
    expect(createProperties).toHaveProperty("defaultProjectId")
    expect(createProperties).toHaveProperty("defaultProviderId")
    expect(createProperties).toHaveProperty("defaultModelTier")
    expect(createProperties).toHaveProperty("defaultNodeTimeoutMins")

    const updateDefinition = tool("app_workflow_definition_update").inputSchema.properties.definition as {
      properties?: Record<string, unknown>
      required?: string[]
    }
    expect(updateDefinition.properties).toHaveProperty("defaultProjectId")
    expect(updateDefinition.properties).toHaveProperty("defaultProviderId")
    expect(updateDefinition.properties).toHaveProperty("defaultModelTier")
    expect(updateDefinition.properties).toHaveProperty("defaultNodeTimeoutMins")
    expect(updateDefinition.required).toContain("meta")
    expect(updateDefinition.properties?.meta).toEqual(expect.objectContaining({
      required: ["schemaVersion"],
    }))
  })

  it("documents executable workflow errors with node and timeout diagnostics", () => {
    expect(tool("app_workflow_definition_inspect").description).toContain("field")
    expect(tool("app_workflow_definition_inspect").description).toContain("nodeName")
    expect(tool("app_workflow_run_get").description).toContain("durationMs")
    expect(tool("app_workflow_run_get").description).toContain("timeoutMs")
    expect(tool("app_workflow_run_get").description).toContain("retryable")
  })
})
