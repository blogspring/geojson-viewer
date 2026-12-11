# 本地空间数据浏览器

一个纯前端、零后端的空间数据查看器：把 GeoJSON / Shapefile / DXF 文件拖进浏览器，即可在高德影像底图上浏览、检索、筛选和分析要素。

**所有文件解析与数据处理都在浏览器本地完成，不会上传到任何服务器。** 项目不依赖 CDN，Leaflet 与解析模块均已本地化，断网也能打开（底图瓦片除外）。

![DXF 加载效果](docs/dxf_preview.png)

## 功能特性

- **多格式**：GeoJSON、Shapefile（`.shp/.dbf/.prj` 多文件或 `.zip`）、DXF（ASCII）。
- **中文友好**：SHP 自动识别 GBK / GB18030 / UTF-8 / Big5 编码；DXF 图层名、文字均为中文。
- **坐标处理**：
  - 高德底图默认做 WGS84 → GCJ-02 转换，可一键关闭；
  - SHP 自动读取 `.prj` 反算投影（高斯克吕格 / UTM / 墨卡托 / 地理坐标），支持三、七参数基准转换；
  - DXF 默认按 CGCS2000 / 中央经线 117°E 高斯投影反算，也可切换两点控制点配准或原值 + 偏移。
- **交互分析**：
  - 图例分类字段可任意切换，5 套调色板，数值字段自动分级；
  - 动态过滤——低基数字段显示为按钮、高基数为下拉、数值为区间；
  - 全属性搜索、排序、分批加载（每批 120 条）；
  - 左侧紧凑列表 + 当前对象详情，详情原生滚动、显示字段可勾选并记忆。
- **底图**：高德影像图（默认）、高德街道图、无底图。
- **离线可用**：无需构建、无需服务器，直接双击 `index.html`。

## 快速开始

直接用浏览器打开 `index.html`，点击右上角「加载数据」，或将文件拖入页面。支持一次选中 `.shp + .dbf + .prj` 等多个文件，也支持直接拖入一个 `.zip`。

若浏览器对 `file://` 下的本地文件读取有限制，可在项目目录启动任意静态服务器：

```bash
python -m http.server 8080
# 浏览器访问 http://localhost:8080
```

加载后建议先确认「WGS84 → GCJ-02」勾选状态：高德底图使用 GCJ-02，源数据通常是 WGS84，默认勾选即可对齐；若源数据已是 GCJ-02（如已转换过的 SHP / DXF），请取消勾选。

## 支持的格式与导入设置

### GeoJSON

支持 `FeatureCollection` / `Feature` / 几何对象，点、线、面均可，自动提取全部属性字段。文件编码为 UTF-8。

### Shapefile

- 拖入 `.shp` + `.dbf` + `.prj`（+ 可选 `.shx/.cpg`），或直接拖入包含这些文件的 `.zip`。
- 几何类型：点、线、面、多点，含带 Z / M 的变体；面环按 Esri 内外环规则转换。
- 属性字段：数值、日期、逻辑、字符按 DBF 类型还原，中文字段名与字段值按编码正确解码。
- 「SHP 设置」面板可调整：
  - **属性编码**：自动识别 / GB18030 / UTF-8 / Big5 / CP437；
  - **坐标处理**：自动读取 `.prj` / 源数据已是 WGS84 / Web 墨卡托 / 高斯克吕格或 UTM / 不转换；
  - **带号前缀**：自动剥离 3°/6° 带号（如 `39501787 → 501787`）；
  - **中央经线**：`.prj` 缺失时手动指定；
  - **高级**：北京 54 / 西安 80 等基准的三参数、七参数与椭球参数。

### DXF

- 解析 ASCII DXF，自动识别 GBK / UTF-8 编码。
- 实体：直线、轻量多段线（含 bulge 圆弧，正确区分优弧 / 劣弧）、旧式多段线 + VERTEX、圆、圆弧、椭圆、点、单行与多行文字、块参照（含展开与变换）、实心面、样条、简化 HATCH。
- 图层、实体类型、ACI 颜色、句柄、线型、高程、文字、半径等转为属性字段，可直接用于图例和过滤。
- 「DXF 设置」面板可调整：
  - **坐标处理**（四种模式）：
    1. `CGCS2000 · 117°E 高斯投影（缺省）`——按 Redfearn 公式反算，参数：中央经线 117°E、假东移 500000 m、假北移 0、比例因子 1，自动识别 3° 带号前缀。可修改中央经线、假东移、假北移、比例因子与带号开关。
    2. `两点控制点配准`——在 CAD 中量取两个已知点的局部坐标及其经纬度，自动计算平移、旋转与缩放（在局部切平面计算，避免经纬度非线性误差）。
    3. `原生坐标`——源坐标已是经纬度。
    4. `原值 + 偏移量`。
  - **图层过滤**：逗号分隔的图层名，留空为全部。
  - **高级**：实体类型勾选，圆 / 弧的采样分段数（默认 64 / 48）。

## 目录结构

```
geojson-viewer/
├── index.html              # 页面入口与全部 UI 结构
├── app.css                 # 样式
├── app.js                  # 主逻辑：渲染、图例、过滤、详情、坐标转换
├── vendor/
│   ├── leaflet.css         # 本地 Leaflet 1.9.4
│   ├── leaflet.js
│   ├── shp-reader.js       # 纯前端 Shapefile / ZIP / 投影解析（零依赖）
│   └── dxf-reader.js       # 纯前端 DXF / 配准解析（零依赖）
└── docs/                   # 文档截图
```

## 浏览器脚本接口

`app.js` 暴露 `window.GeoJSONViewer`，便于自动化或嵌入测试：

```js
GeoJSONViewer.load(featureCollection, "name.geojson"); // 加载 GeoJSON 数据
GeoJSONViewer.loadFiles(fileList);                     // 走完整导入流程（自动识别格式）
GeoJSONViewer.getState();                              // 当前状态（features / fields / filtered …）
GeoJSONViewer.setBasemap("imagery" | "street" | "none");
GeoJSONViewer.applyAll();                              // 重新应用过滤与渲染
GeoJSONViewer.shpOptions();                            // 读取 SHP 设置面板当前值
GeoJSONViewer.dxfOptions();                            // 读取 DXF 设置面板当前值
```

解析模块也可单独使用：

```js
ShpReader.parseFiles(files, options) // → Promise<FeatureCollection>
DxfReader.parseFiles(files, options) // → Promise<FeatureCollection>
DxfReader.parseText(text, options)   // → FeatureCollection
```

## 隐私与数据

- 文件解析全部在浏览器内存中完成，**不上传、不外发**。唯一的外部请求是所选高德底图的瓦片图片（选择「无底图」可完全离线）。
- 详情显示字段的选择保存在浏览器 `localStorage`，仅用于记住个人偏好。
- 仓库内不含任何真实项目数据；文档示例图为合成样本。

## 已知限制

- 仅支持 **ASCII DXF**；二进制 DXF 与 `.dwg` 需先用 CAD 软件另存为 ASCII DXF。
- GDB / LPK 尚未支持；FileGDB 为二进制目录，建议先用 GDAL / QGIS 转成 GeoJSON 或 GPKG 再加载。
- 超大文件（数十万要素）受浏览器内存限制，建议先按图层或区域裁切。
- 空间关系筛选（相交、包含等）未实现，当前为属性过滤与全字段文本搜索。
- 北京 54 / 西安 80 需要用户提供正确的三 / 七参数，程序不内置区域参数。

## 许可

[MIT](LICENSE) © yxt
