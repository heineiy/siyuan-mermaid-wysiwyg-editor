/**
 * Mermaid 运行时配置工具。
 *
 * 策略：**尽量贴近思源主窗口的 Mermaid 默认行为**，只做必要的最小覆盖。
 *
 * 思源主窗口渲染 Mermaid 正常（既不裁剪也不出框），说明它的字体环境和
 * Mermaid measureText 是一致的。我们的 Visimer 画布在同一个 document 里，
 * 最稳妥的做法就是**不去覆盖 themeVariables.fontFamily**——让 Mermaid 用默认
 * 的 "trebuchet ms, verdana, arial, sans-serif" 链，和思源主窗口完全相同。
 *
 * 我们只覆盖两项：
 * - startOnLoad: false：Visimer 自己控制 render 时机
 * - securityLevel: loose：Visimer inline editing 需要点击交互 + htmlLabels
 *
 * 关于 htmlLabels：Mermaid 默认 true（思源主窗口也在 htmlLabels 模式下正常），
 * Visimer inline editing 硬依赖 foreignObject 容器，所以必须保持 true，
 * 不传任何覆盖。
 */

/**
 * 构造思源兼容的 Mermaid initialize 配置。
 *
 * 用法：`mermaid.initialize(makeMermaidInitConfig())`
 *
 * 注意：Mermaid v12 配置会**与默认值深度合并**，不传的字段保持默认。
 * 这里我们只显式覆盖 startOnLoad + securityLevel，其他（theme/themeVariables/htmlLabels）
 * 全部走 Mermaid 默认。
 */
export function makeMermaidInitConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    startOnLoad: false,
    securityLevel: "loose",
    ...extra,
  };
}
