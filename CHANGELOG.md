# Changelog

## v0.5.2 / 2026-12-30

- 修复：带**多行** `%%{init}%%` 指令的图无法可视化编辑（@visimer/core 解析器不支持多行指令 → typeInfo 为空 → 编辑引擎瘫痪、flowchart 工具按钮消失）；打开编辑器前将多行指令折叠为单行，写回/导出时还原原始排版
- 修复：路由类型识别不支持多行指令 → 此类图被误降级为只读预览；`findHeaderLine` 自实现前导噪声跳过（frontmatter/多行与单行指令/注释/空行）
- 修复：从画布导出的 SVG 残留 panZoom `transform: scale(...)`，独立打开时整图缩成 microscopic（文字 1-2px，看似"只有结构没有文字"）；导出时剥离 transform
- 修复：PNG 导出时子图标题堆叠到图左上角（foreignObject 修正误改写子图标题的绝对定位 transform）；修正仅作用于节点/边 label
- 修复：超大图导出 PNG 报"canvas 返回空图片"（超过 Chromium canvas 单边 16384px 上限导致 toBlob 返回 null）；自动降低倍率适配

- Fix: diagrams with **multi-line** `%%{init}%%` directives lost visual editing (@visimer/core parser doesn't support multi-line directives → null typeInfo → dead editing engine, missing flowchart toolbar); the directive is collapsed to a single line for the editor and restored on write-back/export
- Fix: router type detection couldn't skip multi-line directives → such diagrams wrongly degraded to read-only preview; new `findHeaderLine` skips frontmatter/multi-line & single-line directives/comments/blank lines
- Fix: SVG exported from the canvas kept the panZoom `transform: scale(...)` on the root — opened standalone the whole graph shrank to microscopic scale (text 1-2px, "structure without text"); transform is now stripped on export
- Fix: subgraph titles piled up at the PNG top-left (foreignObject fix rewrote the absolute-position transform of cluster labels); the fix now only applies to node/edge labels
- Fix: oversized diagrams failed PNG export with "canvas returned an empty image" (exceeding Chromium's 16384px canvas side limit makes toBlob return null); export scale now auto-adapts

## v0.5.1 / 2026-12-01

- 修复：节点标签文字被裁剪（Mermaid canvas.measureText 与 DOM 实际渲染宽度不一致，尤其中文场景）；新增渲染后 DOM 实测 scrollWidth 的 foreignObject 尺寸修正模块，三条路径（Visimer 画布、只读预览、PNG/SVG 导出）均已接入

- Fix: node label text clipped/truncated (Mermaid's canvas.measureText differs from actual DOM rendering width, especially for Chinese fonts); new post-render DOM scrollWidth-based foreignObject sizing fix wired into all three paths — Visimer canvas, read-only preview, and PNG/SVG export

## v0.5.0 / 2026-10-26

- 改进：导出/复制的 PNG、SVG 按图形实际边界裁剪，四周不再有大片空白
- 改进：全部界面文案统一走官方 i18n 词典，英文界面下不再出现中文提示
- 改进：发布包内附带 CHANGELOG，安装后可查看版本记录
- 修复：插件清单本地化键改为 `zh_CN`，集市中文名称/描述正确显示

---

- Improve: exported/copied PNG & SVG are cropped to the diagram bounds, removing large blank margins
- Improve: all UI strings go through official i18n dictionaries; no Chinese leftovers in the English UI
- Improve: CHANGELOG ships inside the release package
- Fix: plugin manifest locale keys use `zh_CN`, so the Chinese name/description show correctly in Bazaar

## v0.4.0 / 2026-09-22

- 新增：高清导出（下载 PNG/SVG、复制 PNG 图片）；连线工具支持锁定连续连线
- 改进：全界面国际化，随思源语言自动切换

- Add: high-res export (download PNG/SVG, copy as PNG image); connect tool with lock for multiple edges
- Improve: full UI i18n (follows SiYuan language)