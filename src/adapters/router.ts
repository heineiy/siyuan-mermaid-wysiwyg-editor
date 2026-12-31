/**
 * 能力探测与降级路由。
 *
 * 打开编辑前解析 Mermaid 代码判定图类型，并按注册表能力路由三路：
 * 1. 注册表有该类型 supportLevel='full' 的适配器 → 可视化编辑（kind: "full"）。
 * 2. 已知类型但无 full 适配器（含仅注册 readonly 适配器）→ 只读预览（kind: "readonly"）。
 * 3. 未知 / 无法识别类型 → 兜底只读 + 提示（kind: "unknown"）。
 *
 * 类型检测健壮性：
 * - 用本文件 findHeaderLine 正确提取 header line——跳过 YAML frontmatter、
 *   **多行** %%{init/config/directive: ...}%% 指令块（Visimer 的 classifyLines
 *   只支持单行指令，多行指令曾导致全部误路由到只读，2026-12-29 bugfix）、
 *   单行指令、空行、注释行；
 * - 再用 Visimer 的 detectDiagramType 做类型归一化（"flowchart LR" → "flowchart"，
 *   "sequenceDiagram" → "sequence"，"classDiagram-v2" → "class"）；
 * - 未知类型 fallback 到 header line 的第一个 token（供上层展示原始类型名）；
 * - 全空 / 无 header 代码返回 null。
 *
 * 已知类型清单来自 Visimer DIAGRAM_TYPES（2026-09-17：覆盖 flowchart/sequence/class/
 * state/er/gantt/pie/quadrant/requirement/gitgraph/c4/mindmap/timeline/sankey/
 * xychart/block/packet/kanban/architecture/radar/treemap 等 23 种）。
 */

import type { AdapterRegistry, DiagramAdapter } from "./registry";
import { t } from "../utils/i18n";
import {
  DIAGRAM_TYPES,
  detectDiagramType as visimerDetect,
} from "@visimer/core";

/**
 * 从 Mermaid 文本判定图类型关键字（归一化）。
 * - 先用 Visimer 的 scanLines + classifyLines 找到真正的 header line（跳过 frontmatter /
 *   空行 / 注释），再用 detectDiagramType 归一化类型名；
 * - 未知类型 fallback 到 header line 的第一个 token（保留原始类型名供展示）；
 * - 全空 / 无 header 输入返回 null。
 *
 * 示例：
 *   "%%{init: {...}}%%\nflowchart LR\n..."  → "flowchart"  （frontmatter 跳过）
 *   "\n  sequenceDiagram\n..."             → "sequence"   （Visimer 归一化）
 *   "classDiagram-v2\n..."                 → "class"      （归一化，含 v2）
 *   "someNewDiagram foo\n..."              → "someNewDiagram"（未知类型 fallback）
 *   "" / "\n\n"                            → null
 */
export function detectDiagramType(code: string): string | null {
  const headerLine = findHeaderLine(code);
  if (!headerLine) {
    return null; // 全空 / 无 header
  }
  // 尝试 Visimer 归一化
  const info = visimerDetect(headerLine);
  if (info) {
    return info.id;
  }
  // 未知类型：fallback 到 header 首个 token（保留原始类型名供展示）
  return headerLine.split(/\s+/, 1)[0] ?? null;
}

/**
 * 从 Mermaid 文本提取 header line 原始首个 token（供 route 的 unknown 分支展示）。
 * 同样跳过 frontmatter / 空行 / 注释。
 */
function detectHeaderToken(code: string): string | null {
  const headerLine = findHeaderLine(code);
  return headerLine?.split(/\s+/, 1)[0] ?? null;
}

/**
 * 跳过前导噪声行（YAML frontmatter / 多行 %%{...}%% 指令块 / 空行 / 注释行），
 * 返回第一个真正内容行（已 trim）。找不到返回 null。
 *
 * 为什么不用 @visimer/core 的 scanLines + classifyLines（2026-12-29 bugfix）：
 * 它们只正确跳过**单行** `%%{init: {...}%%` 指令。用户真实场景里 init 指令
 * 常横跨多行（themeVariables 每个字段一行），后续行（如 `'primaryColor': ...`）
 * 会被误判为 header line → 类型检测返回未知 → 所有带多行指令的图被错误路由
 * 到 ReadOnlyAdapter（只读降级），永远进不了可视化画布。
 *
 * 指令语法：`%%{` 开始，`}%%` 结束（可同行闭合也可跨行）。
 * 注释行：`%%` 开头但非 `%%{`。
 */
export function findHeaderLine(code: string): string | null {
  const lines = code.split("\n");
  let i = 0;

  // 跳过 YAML frontmatter（首行 --- 到闭合 ---）
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i]?.trim() !== "---") i++;
    i++; // 越过闭合 ---
  }

  let inDirective = false;
  for (; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (inDirective) {
      if (t.includes("}%%")) inDirective = false;
      continue;
    }
    // 指令行检查必须先于注释行检查——%%{... 也以 %% 开头！
    if (t.startsWith("%%{")) {
      // 单行闭合（同行含 }%%）直接跳过；否则进入跨行指令模式
      if (!t.includes("}%%")) inDirective = true;
      continue;
    }
    if (t === "" || t.startsWith("%%") || t.startsWith("#")) continue;
    return t;
  }
  return null;
}

/**
 * 已知 Mermaid 图类型（来自 @visimer/core DIAGRAM_TYPES）。
 * 2026-09-17：23 种类型（22 edit + 1 render-only zenuml）。
 * Visimer 归一化名（与 Mermaid header 名不同）：
 *   sequenceDiagram → "sequence", classDiagram → "class", stateDiagram(-v2) → "state",
 *   erDiagram → "er", flowchart/graph → "flowchart"
 */
export const KNOWN_DIAGRAM_TYPES: readonly string[] = DIAGRAM_TYPES.map((t) => t.id);

const KNOWN_TYPES = new Set<string>(KNOWN_DIAGRAM_TYPES);

/** 已知图类型判定：true → 至少可走只读预览（known-readonly）。 */
export function isKnownDiagramType(type: string): boolean {
  return KNOWN_TYPES.has(type);
}

/** 未知类型兜底提示文案（按当前界面语言）。 */
export const unknownTypeMessage = () => t("error.unknownType");

/** 已知类型仅只读的提示文案（按当前界面语言）。 */
export const readonlyTypeMessage = () => t("error.readonlyType");

/** 路由结果：三路可区分，携带提示文案与适配器。 */
export type RouteResult =
  | {
      kind: "full";
      /** 归一化图类型关键字（如 "flowchart"）。 */
      type: string;
      /** full 适配器实例。 */
      adapter: DiagramAdapter;
      /** full 路径无需提示。 */
      message: null;
    }
  | {
      kind: "readonly";
      type: string;
      /** 已注册的 readonly 适配器；可为 null（由上层用兜底只读适配器）。 */
      adapter: DiagramAdapter | null;
      message: string;
    }
  | {
      kind: "unknown";
      /** 原始 header 首个 token（未知类型无归一化）。 */
      type: string;
      adapter: null;
      message: string;
    };

/**
 * 按类型路由。
 * @param code 纯 Mermaid 文本（围栏剥离后，即 stripFence 输出）。
 * @param registry 适配器注册表。
 */
export function route(code: string, registry: AdapterRegistry): RouteResult {
  const normalizedType = detectDiagramType(code);
  if (normalizedType === null) {
    // 空代码：无可判定类型 → 兜底只读提示。
    return { kind: "unknown", type: "", adapter: null, message: unknownTypeMessage() };
  }

  const adapter = registry.get(normalizedType);
  if (adapter !== undefined && adapter.supportLevel === "full") {
    return { kind: "full", type: normalizedType, adapter, message: null };
  }
  if (isKnownDiagramType(normalizedType)) {
    // 已知类型但无 full 适配器 → 只读预览（有已注册 readonly 适配器则携带，否则上层兜底）。
    return { kind: "readonly", type: normalizedType, adapter: adapter ?? null, message: readonlyTypeMessage() };
  }
  // 未知类型：用原始 header token 展示给用户
  const rawType = detectHeaderToken(code) ?? normalizedType;
  return { kind: "unknown", type: rawType, adapter: null, message: unknownTypeMessage() };
}
