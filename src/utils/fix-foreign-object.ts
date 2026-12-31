/**
 * 后处理 Mermaid SVG：修复 foreignObject 文字溢出 / 裁剪问题。
 *
 * 根因链：
 *   Mermaid 在渲染时用 fastdom.measure + div.getBoundingClientRect() 测字体，
 *   然后把 foreignObject 的 width/height 烘焙成固定值。但字体加载有时序差
 *   （比如思源主窗口字体在 Mermaid render 后才真正 settle，或者 Visimer
 *   remeasure 因为 fonts.status === 'loaded' 被短路了），导致 measure 时用
 *   fallback 字体（窄）、实际渲染时用真实字体（宽，尤其中文 PingFang SC）。
 *
 *   结果：foreignObject 设窄了 → 文字被 overflow:hidden 裁剪；设
 *   overflow:visible 又会出框（节点 rect 没同步扩大）。
 *
 * 本修复：渲染完成后在真实 DOM 里测量（字体已经 settle），同步扩大：
 *   1. foreignObject 本身（让文字不被裁剪）
 *   2. label 背景 rect（避免透明大 FO 里露出小的白色 label rect = "白色内框"）
 *   3. label 组 transform（让 label 重新居中在节点 rect 里）
 *
 *   仅放大不缩小——Mermaid 偶尔算得比 DOM 宽时我们不瞎搞。
 */

export interface ForeignObjectFixResult {
  nodeIndex: number;
  originalFOWidth: number;
  originalFOHeight: number;
  finalFOWidth: number;
  finalFOHeight: number;
  transformUpdated: boolean;
  labelRectHidden: boolean;
  deltaW: number;
  deltaH: number;
}

/**
 * 对 Mermaid SVG 做 foreignObject 溢出修复。
 *
 * @param svgRoot SVG 根元素或包含 SVG 的容器
 * @returns 修复详情数组
 */
export function fixMermaidForeignObjectOverflow(
  svgRoot: SVGSVGElement | HTMLElement,
): ForeignObjectFixResult[] {
  const results: ForeignObjectFixResult[] = [];

  // 拿到 <svg> 根
  let svg: SVGSVGElement;
  if (svgRoot instanceof SVGSVGElement) {
    svg = svgRoot;
  } else {
    const found = svgRoot.querySelector("svg");
    if (!found) return results;
    svg = found as SVGSVGElement;
  }

  // 1. 临时让所有 foreignObject overflow:visible，让浏览器能正确测量内容
  const allFOs = svg.querySelectorAll<SVGForeignObjectElement>("foreignObject");
  allFOs.forEach((fo) => fo.setAttribute("overflow", "visible"));

  // 强制浏览器 reflow（读取 layout 属性触发）
  void svg.getBoundingClientRect();

  // 2. 逐个处理
  let nodeIndex = 0;
  allFOs.forEach((fo) => {
    const div = fo.querySelector<HTMLDivElement>("div");
    if (!div) return;

    // 真实渲染尺寸
    const contentW = Math.max(div.scrollWidth, div.clientWidth, 1);
    const contentH = Math.max(div.scrollHeight, div.clientHeight, 1);

    // 当前 foreignObject 尺寸（去掉末尾的 "px" 之类单位）
    const curFOw = parseFloat(fo.getAttribute("width") || "0");
    const curFOh = parseFloat(fo.getAttribute("height") || "0");

    // 需要增加多少（仅在内容比 FO 大时才修）
    const deltaW = Math.max(0, contentW - curFOw);
    const deltaH = Math.max(0, contentH - curFOh);
    if (deltaW === 0 && deltaH === 0) return;

    // 安全余量（2px 防 sub-pixel 误差）
    const pad = 2;
    const newW = curFOw + deltaW + pad;
    const newH = curFOh + deltaH + pad;

    // === 2a. 更新 foreignObject ===
    fo.setAttribute("width", String(newW));
    fo.setAttribute("height", String(newH));

    // === 2b. 找 label 组 <g class="label"> 并更新 transform ===
    // label 组是 foreignObject 的 parentElement（通常是 <g class="label">）。
    // 注意：**只处理 class="label"**——节点/边 label。cluster（子图）标题的
    // 父组是 <g class="cluster-label">，其 transform 是 translate(绝对x, 绝对y)
    // 定位而非 translate(-w/2,-h/2) 居中形式，套用居中改写会把子图标题
    // 拽到负坐标（PNG 导出时全部堆叠到图左上角，2026-12-30 bugfix）。
    const labelGroup = fo.parentElement as SVGGElement | null;
    let transformUpdated = false;
    if (labelGroup && labelGroup.tagName === "g" && labelGroup.classList.contains("label")) {
      // label 组的 transform 是 translate(-bbox.w/2, -bbox.h/2)
      // 我们需要根据新的 bbox 更新它
      // 但 translate 是相对于父节点（节点 rect 中心）的偏移，所以要重新算
      //
      // 先看看当前 transform 长什么样
      const curTransform = labelGroup.getAttribute("transform") || "";
      // 尝试解析 translate(-x, -y) 的格式
      const m = curTransform.match(/translate\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/);
      if (m) {
        // 新的 transform：translate(-newW/2, -newH/2)
        labelGroup.setAttribute("transform", `translate(${-newW / 2}, ${-newH / 2})`);
        transformUpdated = true;
      }
    }

    // === 2c. 把 label 背景 rect 设为完全透明 ===
    // Mermaid 在 L236 `labelEl.insert("rect", ":first-child")` 插了一个 label 背景 rect，
    // 有默认 fill/stroke。外层节点 rect 已经是边框了，这个内层 rect 纯属多余——
    // 放大它会在节点内部形成"框内框"（用户截图看到的就是这个）。
    // 正确做法：直接把它设透明，让外层节点 rect 成为唯一边框。
    let labelRectHidden = false;
    if (labelGroup) {
      const labelRect = labelGroup.querySelector(":scope > rect");
      if (labelRect) {
        labelRect.setAttribute("fill", "none");
        labelRect.setAttribute("stroke", "none");
        labelRectHidden = true;
      }
    }

    results.push({
      nodeIndex: nodeIndex++,
      originalFOWidth: curFOw,
      originalFOHeight: curFOh,
      finalFOWidth: newW,
      finalFOHeight: newH,
      transformUpdated,
      labelRectHidden,
      deltaW,
      deltaH,
    });
  });

  // 3. 还原 overflow（现在精确匹配了，hidden 不会裁剪）
  allFOs.forEach((fo) => fo.setAttribute("overflow", "hidden"));

  return results;
}
