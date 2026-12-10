import { createMissingBridgeError, getSynapseBridge } from "@/lib/electron-bridge"
import type {
  SynapseContentInstallResult,
  SynapseEditorAdapterSummary,
  SynapseEditorResolvedTarget,
  SynapseReadEditorInstallFormValuesPayload,
  SynapseReadEditorInstallFormValuesResult,
  SynapseResolveEditorTargetPayload,
} from "@/types/editor"
import type { SynapseEditorInstallStatusResult } from "@/types/editor-install-status"
import type {
  SynapseInstallSourceToEditorPayload,
  SynapseInstallSourceToEditorTargetsPayload,
  SynapseInstallSourceToEditorTargetsResult,
  SynapsePrepareLocalSkillSourcePayload,
  SynapseSkillEnvInspectionResult,
  SynapseSkillInstallerSource,
} from "@/types/installers"

const DEFAULT_INSTALLERS_BRIDGE_ERROR_MESSAGE =
  "当前页面没有加载 Synapse 安装器桥接。"

type RendererInstallersBridge = NonNullable<Window["synapse"]>["installers"]

function requireInstallersBridge(): RendererInstallersBridge {
  const bridge = getSynapseBridge()?.installers
  if (!bridge) {
    throw createMissingBridgeError(DEFAULT_INSTALLERS_BRIDGE_ERROR_MESSAGE)
  }
  return bridge
}

async function prepareLocalSkillSource(
  payload: SynapsePrepareLocalSkillSourcePayload,
): Promise<SynapseSkillInstallerSource> {
  return requireInstallersBridge().prepareLocalSkillSource(payload)
}

async function getEditorAdapters(): Promise<SynapseEditorAdapterSummary[]> {
  const bridge = getSynapseBridge()?.editor
  if (!bridge) {
    throw createMissingBridgeError(DEFAULT_INSTALLERS_BRIDGE_ERROR_MESSAGE)
  }
  return bridge.getAdapters()
}

async function resolveEditorInstallTarget(
  payload: SynapseResolveEditorTargetPayload,
): Promise<SynapseEditorResolvedTarget> {
  return requireInstallersBridge().resolveEditorInstallTarget(payload)
}

async function readEditorInstallFormValues(
  payload: SynapseReadEditorInstallFormValuesPayload,
): Promise<SynapseReadEditorInstallFormValuesResult> {
  return requireInstallersBridge().readEditorInstallFormValues(payload)
}

async function inspectSkillEnvSource(
  source: SynapseSkillInstallerSource,
): Promise<SynapseSkillEnvInspectionResult> {
  return requireInstallersBridge().inspectSkillEnvSource(source)
}

async function inspectGlobalSkillInstallations(
  source: SynapseSkillInstallerSource,
): Promise<SynapseEditorInstallStatusResult> {
  return requireInstallersBridge().inspectGlobalSkillInstallations(source)
}

async function installSourceToEditor(
  payload: SynapseInstallSourceToEditorPayload,
): Promise<SynapseContentInstallResult> {
  return requireInstallersBridge().installSourceToEditor(payload)
}

async function installSourceToEditorTargets(
  payload: SynapseInstallSourceToEditorTargetsPayload,
): Promise<SynapseInstallSourceToEditorTargetsResult> {
  return requireInstallersBridge().installSourceToEditorTargets(payload)
}

export {
  getEditorAdapters,
  inspectGlobalSkillInstallations,
  inspectSkillEnvSource,
  installSourceToEditorTargets,
  installSourceToEditor,
  prepareLocalSkillSource,
  readEditorInstallFormValues,
  resolveEditorInstallTarget,
}
