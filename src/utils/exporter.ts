/**
 * exporter.ts — Mermaid 高清图片导出模块
 *
 * 纯浏览器 API，零新依赖。支持：
 *   - SVG 原始矢量导出（优先取已渲染 SVG 节点；无则 mermaid.render 兜底）
 *   - PNG 高清栅格化（SVG → Image → Canvas → toBlob, scale 2x/3x）
 *   - 文件下载（downloadBlob: createObjectURL + a[download]）
 *   - 剪贴板复制（Clipboard API + execCommand 降级）
 *
 * 设计决策（参考开源项目 syplugin-copyAsImage）：优先**直接取宿主里已经渲染好的
 * SVG DOM 节点**（Visimer 画布 / ReadOnly 预览），经高分辨率画布转成 PNG/SVG，
 * 避免重新 mermaid.render（规避了传 container 触发 insertLookDefs、懒加载时序等
 * 渲染问题，也更快）。宿主未渲染出 SVG 时才回退到重新 render。
 */

import { t } from "./i18n";
import { fixMermaidForeignObjectOverflow } from "./fix-foreign-object";

export interface ExporterOptions {
  /** 获取当前 Mermaid 源码（渲染兜底时使用） */
  getCode: () => string;
  /** mermaid 实例（带 render 方法，签名 render(id, text, container?)） */
  mermaid: {
    render: (id: string, code: string, container?: HTMLElement) => Promise<{ svg: string }>;
  };
  /** 可选：宿主当前已渲染的 SVG 元素（Visimer 画布 / ReadOnly 预览）。有则直接用它导出，不再重新 render。 */
  getSvgElement?: () => SVGSVGElement | null;
}

const EXPORTER_ID_PREFIX = "id";

/**
 * 导出裁剪时四边保留的内边距（用户单位，约等于 px）。
 * 取 2 是因为 SVG `getBBox()` 不包含描边（stroke），mermaid 连线默认 2px 线宽，
 * 每边需留 1px 才能避免线条被裁掉，再留 1px 余量。
 */
export const EXPORT_PADDING = 2;

/**
 * 导出 SVG/PNG 统一字体栈。
 *
 * 背景：foreignObject 内 HTML 的字体在「思源页面内测量」与「<img> 栅格化渲染」
 * 两个上下文里默认不同（页面继承思源字体，img 用 SVG 默认字体），度量差异导致
 * 文字被 FO overflow:hidden 裁剪。显式声明系统字体栈后两边解析结果一致，
 * 测出的 FO 尺寸与栅格化渲染严格匹配。只含系统字体，img 上下文可用。
 */
const EXPORT_FONT_STACK = `"Helvetica Neue", "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif`;

/** SVG 用户坐标下的矩形（与 DOMRect 兼容的子集） */
export interface SvgBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 工具：自动生成唯一 id（避免多次 render 冲突）。
 *
 * 注意：id 格式必须能被 mermaid 的 `select('[id="..."]')` 属性选择器命中。
 * 实测以 `__` 开头的 id（如上轮的 `__exporter_<rand>_<ts>`）会导致
 * flowchart 的 getDiagramElement 从 body 查不到 SVG，触发
 * `Cannot read properties of null (reading 'getAttribute')`。
 * 改为字母开头的干净格式后正常。
 */
const nextRenderId = () => `${EXPORTER_ID_PREFIX}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

export class Exporter {
  private readonly opts: ExporterOptions;

  constructor(opts: ExporterOptions) {
    this.opts = opts;
  }

  // ---------- 核心导出 ----------

  /**
   * 渲染 SVG 字符串，遇 mermaid 懒加载时序错误自动重试。
   *
   * 采用 mermaid 官方默认：**不传 container**。mermaid 会自动把临时节点挂到
   * body 并在渲染完成后自行移除，无需宿主管理。此前曾传自定义 container，
   * 实测在真实环境触发 flowchart 的 `insertLookDefs` 读到 null SVG 元素
   * （`Cannot read properties of null (reading 'getAttribute')`）。
   *
   * mermaid 12 按需加载各图类型渲染器，首次/高并发可能瞬态失败，重试可救回。
   */
  private async renderWithRetry(code: string): Promise<string> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { svg } = await this.opts.mermaid.render(nextRenderId(), code);
        if (!svg.trim()) throw new Error("Mermaid render returned empty SVG");
        return svg;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const transient = /getAttribute|not in render tree|undefined\n|UnknownDiagram|no diagram type/i.test(msg);
        if (transient && attempt < 2) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
        throw lastErr;
      }
    }
    throw lastErr;
  }

  /**
   * 导出 SVG 原始矢量。
   *
   * 两条路径都先收缩到图形内容边界（四边仅留 EXPORT_PADDING），
   * 避免 mermaid 默认 padding / 画布视口带来大片空白。
   *
   * @returns Blob type=image/svg+xml
   */
  async exportSVG(): Promise<Blob> {
    // 优先：直接取宿主已渲染的 SVG 节点导出，避免重新渲染
    const svgEl = this.opts.getSvgElement?.() ?? null;
    if (svgEl) {
      return new Blob([Exporter.serializeSVG(Exporter.normalizeSvgBounds(svgEl))], {
        type: "image/svg+xml",
      });
    }
    // 兜底：重新 mermaid.render
    Exporter.assertCode(this.opts.getCode());
    const svg = await this.renderWithRetry(this.opts.getCode());
    return new Blob([Exporter.serializeSVG(Exporter.normalizeSvgBounds(Exporter.parseSvg(svg) as unknown as SVGSVGElement))], {
      type: "image/svg+xml",
    });
  }

  /**
   * 导出 PNG 高清栅格化。
   *
   * @param scale DPI 倍率，默认 2（Retina 友好），可选 3
   * @returns Blob type=image/png
   */
  async exportPNG(scale: 1 | 2 | 3 = 2): Promise<Blob> {
    // 用 normalize + serialize 产出和 exportSVG **完全相同**的 SVG 字符串，
    // 然后交给 svgToPngBlob 栅格化——避免 svgElementToPngBlob 的 clone + 重设
    // width/height 引入额外差异，保证 SVG 矢量和 PNG 位图在视觉上 1:1 对齐。
    Exporter.assertCode(this.opts.getCode());
    const svgStr = await this.renderWithRetry(this.opts.getCode());
    const root = Exporter.parseSvg(svgStr) as unknown as SVGSVGElement;
    const tight = Exporter.normalizeSvgBounds(root);
    const serialized = Exporter.serializeSVG(tight);
    return Exporter.svgToPngBlob(serialized, scale);
  }

  // ---------- 下载 + 复制 ----------

  /**
   * 触发浏览器下载 Blob 到本地。
   *
   * 纯前端 createObjectURL + a[download]，不依赖内核 API。
   */
  static downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // 异步释放 object URL（给浏览器时间读文件）
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * 将 PNG 复制到剪贴板。
   *
   * 优先 Clipboard API（navigator.clipboard.write），降级尝试 execCommand('copy')。
   * 非 HTTPS 环境 Clipboard API 可能不可用 → 抛出让调用方友好提示。
   */
  async copyPNG(): Promise<void> {
    const blob = await this.exportPNG(2);
    return Exporter.copyBlob(blob);
  }

  /**
   * 将 SVG 同时以 XML 文本 + image/svg+xml 两种形式复制到剪贴板。
   *
   * 粘贴到 Preview/Word → 可能解析出矢量图；粘贴到文本编辑器 → 得到 XML 代码。
   */
  async copySVG(): Promise<void> {
    const blob = await this.exportSVG();
    const text = await blob.text();
    try {
      if (navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            [blob.type]: blob,
            "text/plain": new Blob([text], { type: "text/plain" }),
          }),
        ]);
        return;
      }
    } catch {
      // Clipboard API 失败（非 HTTPS / 权限拒绝）→ 降级到 textarea
    }
    // 降级：execCommand('copy')
    Exporter.fallbackCopyText(text);
  }

  // ---------- 工具 ----------

  /**
   * 文件名生成：`{diagramType}_{YYYYMMDD_HHmmss}.{ext}`
   * diagramType 来自 header line（flowchart / sequenceDiagram / classDiagram ...）。
   */
  static buildFileName(diagramType: string, ext: "png" | "svg"): string {
    // 规范化 diagramType（去掉 -v2 后缀、小写）
    const type = diagramType
      .replace(/-v\d+$/, "")
      .toLowerCase()
      .replace(/[^\w-]/g, "");
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, "0");
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `${type || "diagram"}_${ts}.${ext}`;
  }

  // ---------- 私有静态 ----------

  /**
   * 解析 mermaid.render 输出的 svg 字符串，返回根元素。
   *
   * mermaid 可能返回空串 / 非法 XML（如渲染失败时的 <parsererror> 或纯文本），
   * 此时 DOMParser.documentElement 为 null 或非 svg 根。直接访问会抛裸
   * `Cannot read properties of null (reading 'getAttribute')`，难以定位。
   * 这里统一校验并抛清晰错误。
   *
   * @throws 解析失败 / 根非 svg 时抛出 `Error`
   */
  static parseSvg(svg: string): Element {
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg") {
      throw new Error(t("export.svgInvalid"));
    }
    return root;
  }

  /** 校验 Mermaid 源码非空（兜底 render 前调用）。 */
  static assertCode(code: string): void {
    if (!code.trim()) throw new Error("Mermaid code is empty");
  }

  /** 序列化 SVG 元素为 XML 字符串（参考 copyAsImage serializeSVG）。 */
  static serializeSVG(svgEl: SVGSVGElement): string {
    return new XMLSerializer().serializeToString(svgEl);
  }

  /**
   * 读取 SVG 的视口矩形（viewBox 优先，其次数值型 width/height）。
   *
   * 百分比尺寸（如 `width="100%"`）没有内在尺寸，返回 null——调用方保持原样，
   * 不做裁剪，避免算出错误视口。
   */
  static readViewBox(svgEl: SVGSVGElement): SvgBox | null {
    const raw = svgEl.getAttribute("viewBox");
    if (raw) {
      const parts = raw.trim().split(/[\s,]+/).map(Number);
      if (parts.length !== 4) return null;
      const [x, y, width, height] = parts;
      if (x === undefined || y === undefined || width === undefined || height === undefined) return null;
      if (![x, y, width, height].every((n) => Number.isFinite(n)) || width <= 0 || height <= 0) return null;
      return { x, y, width, height };
    }
    const w = Exporter.parseLength(svgEl.getAttribute("width"));
    const h = Exporter.parseLength(svgEl.getAttribute("height"));
    if (w === null || h === null || w <= 0 || h <= 0) return null;
    return { x: 0, y: 0, width: w, height: h };
  }

  /**
   * 计算导出用的紧凑视口。
   *
   * 内容包围盒无效（未测量到 / 全 0 / NaN）时回退到原视口，
   * 保证裁剪逻辑只会“减少空白”，不会因测量失败而破坏导出。
   */
  static computeTightBox(
    content: SvgBox | null | undefined,
    current: SvgBox,
    padding: number = EXPORT_PADDING,
  ): SvgBox {
    const valid =
      content != null &&
      [content.x, content.y, content.width, content.height].every((n) => Number.isFinite(n)) &&
      content.width > 0 &&
      content.height > 0;
    if (!valid) return current;
    return {
      x: content.x - padding,
      y: content.y - padding,
      width: content.width + padding * 2,
      height: content.height + padding * 2,
    };
  }

  /**
   * 把 SVG 视口收缩到图形实际内容边界，四边仅保留 padding。
   *
   * 背景：mermaid 默认带 diagramPadding（如 flowchart 上下左右各 8），宿主画布
   * 的 SVG 更是按整个可视区域设 viewBox，直接导出会得到四周大片空白的图片。
   *
   * `getBBox()` 需要元素有布局，因此先把克隆挂到屏外容器测量，再移除。
   * 测量失败 / 环境不支持（如 happy-dom）时原样返回，导出链路不受影响。
   *
   * @returns 已裁剪的 SVG 克隆（不修改传入元素）
   */
  static normalizeSvgBounds(svgEl: SVGSVGElement, padding: number = EXPORT_PADDING): SVGSVGElement {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    // 显式字体栈：测量（宿主文档，继承思源页面字体）与栅格化（<img> 独立 SVG 文档，
    // 无页面 CSS、用默认字体）必须解析到同一字体，否则文字宽度不一致 → 文字超出
    // foreignObject 被 overflow:hidden 裁剪。svg 根显式 style 在两种上下文里都生效
    // （继承样式永远敌不过元素自身 style），且系统字体在 <img> 中可用。
    clone.style.fontFamily = EXPORT_FONT_STACK;
    // 剥离宿主画布的 panZoom transform：从画布 SVG 直接导出时根节点带有
    // translate(...) scale(0.1x) 的缩放状态，序列化后独立打开会让整个图
    // 缩成 microscopic（文字 1-2px，看起来"只有结构没有文字"）。
    clone.style.transform = "";

    const current = Exporter.readViewBox(clone);
    if (!current) return clone;

    let content: SvgBox | null = null;
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    // 关键：不用 opacity:0 / visibility:hidden——有些 Chromium 版本在这些状态下
    // foreignObject 内部 HTML 的 scrollWidth 测量不可靠（返回 0）。
    // 直接把 host 移出视口，保持正常渲染布局，scrollWidth 一定准确。
    host.style.cssText = "position:fixed;left:-100000px;top:0;width:10000px;height:10000px;overflow:hidden";
    document.body.appendChild(host);
    try {
      host.appendChild(clone);
      // 等字体 settle 后修正 foreignObject 尺寸（canvas.measureText vs DOM 渲染差导致的裁剪）
      fixMermaidForeignObjectOverflow(clone);
      // 临时清空 viewBox：根 SVG 的 getBBox() 在浏览器里直接返回 viewBox 值（不遍历内容），
      // 必须清掉才能让 measureContentBox 走 children 遍历回退，把 fix 后放大的 foreignObject 算进去。
      // 测完如果 content 无效（如 happy-dom 无 canvas），下面会恢复原始 viewBox。
      const savedViewBox = clone.getAttribute("viewBox");
      if (savedViewBox) clone.removeAttribute("viewBox");
      content = Exporter.measureContentBox(clone);
      if (content === null && savedViewBox) clone.setAttribute("viewBox", savedViewBox);
    } catch {
      // 测量失败（跨环境/异常 DOM）→ 不裁剪
      content = null;
    } finally {
      host.remove();
    }

    const box = Exporter.computeTightBox(content, current, padding);
    if (box === current) return clone;

    clone.setAttribute("viewBox", `${box.x} ${box.y} ${box.width} ${box.height}`);
    clone.setAttribute("width", String(box.width));
    clone.setAttribute("height", String(box.height));
    // 宿主画布/ mermaid 可能带 max-width、100% 宽高等内联样式，会压过上面的数值尺寸
    clone.style.maxWidth = "";
    clone.style.width = `${box.width}px`;
    clone.style.height = `${box.height}px`;
    return clone;
  }

  /** 用 `getBBox()` 测量 SVG 内容包围盒；不可用或无效时返回 null。 */
  static measureContentBox(svgEl: SVGSVGElement): SvgBox | null {
    const own = Exporter.measureElement(svgEl);
    if (own) return own;

    // 回退：部分引擎未在根 <svg> 上实现 getBBox，改为合并直接图形子元素的包围盒
    let union: SvgBox | null = null;
    for (const child of Array.from(svgEl.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === "defs" || tag === "style" || tag === "title" || tag === "desc") continue;
      const box = Exporter.measureElement(child);
      if (!box) continue;
      union = union ? Exporter.unionBox(union, box) : box;
    }
    return union;
  }

  /** 测量单个元素的 `getBBox()`；不可用 / 抛错 / 无效时返回 null。 */
  private static measureElement(el: Element): SvgBox | null {
    const measurable = el as unknown as { getBBox?: () => SvgBox };
    if (typeof measurable.getBBox !== "function") return null;
    let box: SvgBox;
    try {
      box = measurable.getBBox();
    } catch {
      return null;
    }
    if (!box || !Number.isFinite(box.width) || !Number.isFinite(box.height)) return null;
    if (box.width <= 0 || box.height <= 0) return null;
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  }

  /** 合并两个包围盒。 */
  private static unionBox(a: SvgBox, b: SvgBox): SvgBox {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
      x,
      y,
      width: Math.max(a.x + a.width, b.x + b.width) - x,
      height: Math.max(a.y + a.height, b.y + b.height) - y,
    };
  }

  /** 解析长度属性为数字；百分比/非法值返回 null。 */
  private static parseLength(value: string | null): number | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (trimmed.endsWith("%")) return null;
    const n = parseFloat(trimmed);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * 把宿主已渲染的 SVG 元素转为高分辨率 PNG Blob（参考 copyAsImage getCanvasFromSVG）。
   *
   * clone SVG → 放大到 1920 宽并保持比例 → base64 data URI → Image → Canvas(scale 倍) → PNG。
   * 直接复用宿主已渲染的节点，避免重新 mermaid.render。
   *
   * @param svgEl 已渲染的 SVG 元素
   * @param scale 分辨率倍率（1/2/3）
   */
  static svgElementToPngBlob(svgEl: SVGSVGElement, scale: 1 | 2 | 3 = 2): Promise<Blob> {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    // 尺寸优先取 viewBox（已由 normalizeSvgBounds 收缩为图形内容边界）；
    // 其次 width/height 属性；最后默认 800x600
    const box = Exporter.readViewBox(svgEl);
    const attrW = Exporter.parseLength(svgEl.getAttribute("width"));
    const attrH = Exporter.parseLength(svgEl.getAttribute("height"));
    const w = box?.width || attrW || svgEl.clientWidth || 800;
    const h = box?.height || attrH || svgEl.clientHeight || 600;
    const aspect = h > 0 ? w / h : 1;
    const targetW = 1920;
    const targetH = Math.round(targetW / aspect);
    clone.setAttribute("width", String(targetW));
    clone.setAttribute("height", String(targetH));
    if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");

    const xml = Exporter.serializeSVG(clone);
    const b64 = btoa(unescape(encodeURIComponent(xml)));
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${b64}`;
    return new Promise<Blob>((resolve, reject) => {
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(targetW * scale);
        canvas.height = Math.round(targetH * scale);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))), "image/png");
      };
      img.onerror = () => reject(new Error("SVG image failed to load"));
    });
  }

  /**
   * SVG 字符串 → PNG Blob（Canvas 栅格化）。
   *
   * @param svg mermaid.render 返回的 svgString
   * @param scale DPI 倍率（1/2/3）
   */
  static async svgToPngBlob(svg: string, scale: 1 | 2 | 3): Promise<Blob> {
    // 1. 解析 SVG 拿 width/height（解析失败抛清晰错误，而非裸 TypeError）
    const root = Exporter.parseSvg(svg);

    // 确保有 xmlns（缺了 Image 加载会失败）
    if (!root.getAttribute("xmlns")) root.setAttribute("xmlns", "http://www.w3.org/2000/svg");

    let w = parseFloat(root.getAttribute("width") || "400");
    let h = parseFloat(root.getAttribute("height") || "300");
    // mermaid 可能给 "400px" → strip
    if (root.getAttribute("width")?.includes("px")) w = parseFloat(root.getAttribute("width")!.replace("px", ""));
    if (root.getAttribute("height")?.includes("px")) h = parseFloat(root.getAttribute("height")!.replace("px", ""));

    // 画布尺寸钳制：超大图 × scale 会超过 Chromium canvas 单边上限（16384px），
    // 超限时 canvas.toBlob 返回 null → "canvas 返回空图片"。自动降低倍率适配。
    const MAX_CANVAS_SIDE = 16384;
    const effScale = Math.min(scale, MAX_CANVAS_SIDE / Math.max(w, h));

    // 2. base64 编码为 data URI（避免 URL 长度限制）
    const svgWithNs = root.outerHTML;
    const b64 = btoa(unescape(encodeURIComponent(svgWithNs)));
    const dataUri = `data:image/svg+xml;base64,${b64}`;

    // 3. Image → Canvas(scale 倍) → toBlob
    const img = new Image();
    img.crossOrigin = "anonymous";
    const loaded = new Promise<HTMLImageElement>((resolve, reject) => {
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t("export.svgLoadFailed")));
    });
    img.src = dataUri;
    await loaded;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * effScale);
    canvas.height = Math.round(h * effScale);
    const ctx = canvas.getContext("2d")!;
    // 白色背景（SVG 可能透明）
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(t("export.blobNull")))),
        "image/png",
      );
    });
  }

  /**
   * 复制 Blob 到剪贴板。
   *
   * 优先 Clipboard API；失败时对图片做一次重试（Electron 里偶发瞬时失败），
   * 再降级 execCommand 复制 <img>。图片 blob 绝不能走文本降级——blob.text()
   * 会把二进制当 UTF-8 解码，粘贴出乱码。
   */
  static async copyBlob(blob: Blob): Promise<void> {
    try {
      if (navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        return;
      }
    } catch {
      // Clipboard API 不可用或权限拒绝 → 重试 / 降级
    }
    if (blob.type.startsWith("image/")) {
      // 重试一次（剪贴板偶发瞬时失败：焦点切换 / 权限竞态）
      await new Promise((r) => setTimeout(r, 120));
      try {
        if (navigator.clipboard && navigator.clipboard.write) {
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
          return;
        }
      } catch {
        // 仍失败 → execCommand 降级
      }
      if (Exporter.fallbackCopyImage(blob)) return;
      throw new Error(t("export.copyImageFailed"));
    }
    const text = await blob.text();
    Exporter.fallbackCopyText(text);
  }

  /**
   * execCommand('copy') 复制图片的降级方案：
   * 隐藏 contenteditable 容器 + data URI <img>，选中后复制。
   * Chromium 会把选中内容以 text/html（含 data URI）写入剪贴板。
   */
  private static fallbackCopyImage(blob: Blob): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const container = document.createElement("div");
        container.contentEditable = "true";
        container.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        const img = document.createElement("img");
        img.src = String(reader.result);
        container.appendChild(img);
        document.body.appendChild(container);
        try {
          const range = document.createRange();
          range.selectNode(img);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          const ok = document.execCommand("copy");
          sel?.removeAllRanges();
          resolve(ok);
        } catch {
          resolve(false);
        } finally {
          container.remove();
        }
      };
      reader.onerror = () => resolve(false);
      reader.readAsDataURL(blob);
    });
  }

  /** execCommand('copy') 降级方案 */
  private static fallbackCopyText(text: string): void {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
}
