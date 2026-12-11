/* GeoJSON 本地浏览器：所有文件解析与数据处理都在浏览器本地完成 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var PAGE_SIZE = 120;
  var PI = Math.PI;
  var A = 6378245.0;
  var EE = 0.00669342162296594323;

  var PALETTES = [
    ["#2E86AB", "#E07B39", "#4CAF7D", "#9B6BB2", "#D1495B", "#3D5A80", "#C9A227"],
    ["#3B82A5", "#6FB1C9", "#A8D0DB", "#E2A976", "#CF6D45", "#8C5E7E", "#6B8E6B"],
    ["#2166AC", "#4393C3", "#92C5DE", "#D1E5F0", "#F7F7F7", "#FDDBC7", "#D6604D", "#B2182B"],
    ["#7F3C8D", "#11A579", "#39265C", "#E3B505", "#DB5E45", "#5B8FF9", "#61DDAA", "#65789B"],
    ["#4E79A7", "#F28E2B", "#E15759", "#76B7B2", "#59A14F", "#EDC948", "#B07AA1", "#FF9DA7"]
  ];

  var BASEMAPS = {
    imagery: {
      url: "https://webst01.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
      attribution: "© 高德地图",
      maxZoom: 18
    },
    street: {
      url: "https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}",
      attribution: "© 高德地图",
      maxZoom: 18
    },
    none: null
  };

  var state = {
    fileName: "",
    features: [],
    fields: [],
    fieldMap: {},
    labelField: null,
    categoryField: null,
    categoryValues: [],
    graduated: false,
    breaks: [],
    paletteIndex: 0,
    visibleFields: null,
    selectedId: null,
    searchText: "",
    sortField: "",
    filtered: [],
    rendered: 0,
    filters: [],
    map: null,
    basemapLayer: null,
    geoLayer: null,
    layerById: {}
  };

  /* ------------------------- 坐标转换（本地） ------------------------- */
  function outOfChina(lng, lat) {
    return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
  }

  function transformLat(x, y) {
    var ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * PI) + 320.0 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
    return ret;
  }

  function transformLng(x, y) {
    var ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
    return ret;
  }

  function wgs84ToGcj02(lng, lat) {
    if (outOfChina(lng, lat)) { return [lng, lat]; }
    var dlat = transformLat(lng - 105.0, lat - 35.0);
    var dlng = transformLng(lng - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * PI;
    var magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dlat = (dlat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
    dlng = (dlng * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);
    return [lng + dlng, lat + dlat];
  }

  function convertCoords(coords) {
    if (!Array.isArray(coords) || !coords.length) { return coords; }
    if (typeof coords[0] === "number" || typeof coords[0] === "string") {
      var p = wgs84ToGcj02(Number(coords[0]), Number(coords[1]));
      return coords.length > 2 ? [p[0], p[1], coords[2]] : p;
    }
    return coords.map(convertCoords);
  }

  function convertGeometry(geometry) {
    if (!geometry) { return geometry; }
    if (geometry.type === "GeometryCollection") {
      return Object.assign({}, geometry, {
        geometries: (geometry.geometries || []).map(convertGeometry)
      });
    }
    return Object.assign({}, geometry, { coordinates: convertCoords(geometry.coordinates) });
  }

  /* ------------------------- 数据规范化 ------------------------- */
  function normalize(input) {
    var raw;
    if (input && input.type === "FeatureCollection" && Array.isArray(input.features)) {
      raw = input.features;
    } else if (input && input.type === "Feature") {
      raw = [input];
    } else if (input && input.type === "GeometryCollection" && Array.isArray(input.geometries)) {
      raw = input.geometries.map(function (g) {
        return { type: "Feature", properties: {}, geometry: g };
      });
    } else if (input && input.geometry) {
      raw = [{ type: "Feature", properties: input.properties || {}, geometry: input.geometry }];
    } else if (input && typeof input.type === "string" && /Point|LineString|Polygon/.test(input.type)) {
      raw = [{ type: "Feature", properties: {}, geometry: input }];
    } else {
      throw new Error("无法识别的 GeoJSON 结构");
    }
    return raw.filter(function (f) { return f && f.geometry; }).map(function (f, i) {
      return {
        id: f.id !== undefined && f.id !== null ? String(f.id) : "fid_" + i,
        geometry: JSON.parse(JSON.stringify(f.geometry)),
        properties: f.properties || {},
        index: i
      };
    });
  }

  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }

  function analyzeFields(features) {
    var keys = [];
    features.forEach(function (f) {
      Object.keys(f.properties || {}).forEach(function (k) {
        if (keys.indexOf(k) < 0) { keys.push(k); }
      });
    });
    return keys.map(function (key) {
      var values = [];
      features.forEach(function (f) {
        var v = (f.properties || {})[key];
        if (v === null || v === undefined || String(v).trim() === "") { return; }
        values.push(v);
      });
      var uniq = [];
      var seen = {};
      values.forEach(function (v) {
        var s = String(v);
        if (!seen[s]) { seen[s] = 1; uniq.push(s); }
      });
      uniq.sort(naturalCompare);
      var numeric = values.length > 0 && values.every(function (v) { return isFinite(Number(v)); });
      return { key: key, label: key, type: numeric ? "number" : "text", values: uniq, cardinality: uniq.length };
    });
  }

  function formatValue(value) {
    if (value === null || value === undefined || String(value).trim() === "") { return "—"; }
    if (typeof value === "object") {
      try { return JSON.stringify(value); } catch (e) { return String(value); }
    }
    return String(value);
  }

  function fieldMeta(key) { return state.fieldMap[key] || { key: key, label: key, type: "text", values: [], cardinality: 0 }; }

  function chooseLabelField(fields) {
    var preferred = fields.filter(function (m) {
      return m.type === "text" && /名称|名字|标题|项目|name|title|xmmc|zh|mc/i.test(m.key);
    });
    if (preferred.length) { return preferred[0].key; }
    var text = fields.filter(function (m) { return m.type === "text" && m.cardinality > 1; });
    if (text.length) { return text[0].key; }
    return fields.length ? fields[0].key : null;
  }

  function chooseCategoryField(fields) {
    var low = fields.filter(function (m) { return m.cardinality >= 2 && m.cardinality <= 12; });
    if (low.length) {
      low.sort(function (a, b) { return a.cardinality - b.cardinality; });
      return low[0].key;
    }
    var any = fields.filter(function (m) { return m.cardinality > 1; });
    return any.length ? any[0].key : (fields.length ? fields[0].key : null);
  }

  /* ------------------------- 配色 / 图例 ------------------------- */
  function colors() { return PALETTES[state.paletteIndex]; }

  function buildScale() {
    var meta = fieldMeta(state.categoryField);
    state.graduated = meta.type === "number" && meta.cardinality > 8;
    state.categoryValues = [];
    state.breaks = [];
    if (!state.categoryField) { return; }
    if (state.graduated) {
      var nums = meta.values.map(Number).sort(function (a, b) { return a - b; });
      var n = Math.min(5, nums.length);
      for (var i = 0; i < n; i++) {
        state.breaks.push(nums[Math.round(i * (nums.length - 1) / Math.max(1, n - 1))]);
      }
      state.breaks = state.breaks.filter(function (v, i, arr) { return arr.indexOf(v) === i; });
    } else {
      state.categoryValues = meta.values.slice(0, 30);
    }
  }

  function bucketIndex(value) {
    if (state.graduated && state.breaks.length) {
      var num = Number(value);
      if (!isFinite(num)) { return -1; }
      for (var i = 0; i < state.breaks.length; i++) {
        if (num <= state.breaks[i]) { return i; }
      }
      return state.breaks.length - 1;
    }
    var idx = state.categoryValues.indexOf(String(value));
    return idx < 0 ? -1 : idx;
  }

  function featureColor(feature) {
    var value = (feature.properties || {})[state.categoryField];
    var idx = bucketIndex(value);
    if (idx < 0) { return "#b9c4c6"; }
    var cs = colors();
    return cs[idx % cs.length];
  }

  function renderLegend() {
    var select = $("gv-category-field");
    select.innerHTML = "";
    state.fields.forEach(function (m) {
      var o = document.createElement("option");
      o.value = m.key;
      o.textContent = m.key + "（" + (m.type === "number" ? "数值" : "类别") + "·" + m.cardinality + "）";
      select.appendChild(o);
    });
    select.value = state.categoryField || "";

    var palHost = $("gv-palettes");
    palHost.innerHTML = "";
    PALETTES.forEach(function (palette, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "gv-pal" + (i === state.paletteIndex ? " is-on" : "");
      b.title = "调色板 " + (i + 1);
      b.style.background = "linear-gradient(90deg," + palette.join(",") + ")";
      b.addEventListener("click", function () {
        state.paletteIndex = i;
        renderLegend();
        applyStyles();
        renderList(true);
      });
      palHost.appendChild(b);
    });

    var host = $("gv-legend-items");
    host.innerHTML = "";
    var entries = [];
    if (state.graduated) {
      state.breaks.forEach(function (b, i) {
        var label = i === 0 ? "≤ " + b : (i === state.breaks.length - 1 ? "> " + state.breaks[i - 1] : state.breaks[i - 1] + " – " + b);
        entries.push({ label: label, color: colors()[i % colors().length] });
      });
    } else {
      state.categoryValues.forEach(function (v, i) {
        entries.push({ label: v, color: colors()[i % colors().length] });
      });
    }
    if (!entries.length) {
      host.textContent = "暂无可分类字段";
      return;
    }
    entries.forEach(function (e) {
      var row = document.createElement("div");
      row.className = "gv-legend-item";
      var sw = document.createElement("span");
      sw.className = "gv-swatch";
      sw.style.background = e.color;
      var lab = document.createElement("span");
      lab.className = "gv-legend-label";
      lab.textContent = e.label;
      lab.title = e.label;
      row.appendChild(sw);
      row.appendChild(lab);
      host.appendChild(row);
    });
    $("gv-legend-title").textContent = "图例 · " + (state.categoryField || "无");
  }

  /* ------------------------- 地图 ------------------------- */
  function initMap() {
    if (state.map) { return; }
    state.map = L.map("gv-map", { preferCanvas: true }).setView([35.5, 116.5], 5);
    setBasemap($("gv-basemap").value);
    window.addEventListener("resize", function () {
      if (state.map) { state.map.invalidateSize(); }
    });
  }

  function setBasemap(key) {
    if (!state.map) { return; }
    if (state.basemapLayer) {
      state.map.removeLayer(state.basemapLayer);
      state.basemapLayer = null;
    }
    var cfg = BASEMAPS[key];
    if (cfg) {
      state.basemapLayer = L.tileLayer(cfg.url, {
        maxZoom: cfg.maxZoom,
        attribution: cfg.attribution,
        crossOrigin: false
      }).addTo(state.map);
      state.basemapLayer.on("tileerror", function () {
        var msg = $("gv-map-message");
        msg.textContent = "底图瓦片加载失败，可切换底图或选择“无底图”；业务数据仍可正常使用。";
        msg.classList.add("is-visible");
      });
    }
    $("gv-map-message").classList.remove("is-visible");
  }

  function isSelectedFeature(feature) {
    return state.selectedId != null && feature != null && String(feature.__id) === String(state.selectedId);
  }

  function styleFeature(feature) {
    var pass = passesFilters(feature);
    var color = featureColor(feature);
    if (!pass) {
      return { color: "rgba(0,0,0,0)", weight: 0, opacity: 0, fillColor: color, fillOpacity: 0 };
    }
    if (isSelectedFeature(feature)) {
      return { color: "#0b2545", weight: 3.2, opacity: 1, fillColor: color, fillOpacity: 0.72 };
    }
    return { color: "#334d52", weight: 1.05, opacity: 0.9, fillColor: color, fillOpacity: 0.58 };
  }

  function renderFeatures() {
    if (state.geoLayer) {
      state.map.removeLayer(state.geoLayer);
      state.geoLayer = null;
    }
    state.layerById = {};
    var fc = {
      type: "FeatureCollection",
      features: state.features.map(function (f) {
        return { type: "Feature", properties: f.properties, geometry: f.geometry, __id: f.id };
      })
    };
    state.geoLayer = L.geoJSON(fc, {
      preferCanvas: true,
      style: function (f) { return styleFeature(f); },
      pointToLayer: function (f, latlng) {
        return L.circleMarker(latlng, Object.assign({ radius: 5 }, styleFeature(f)));
      },
      onEachFeature: function (f, layer) {
        state.layerById[f.__id] = layer;
        layer.on("click", function () { selectFeature(f.__id); });
      }
    }).addTo(state.map);
    fitAll();
  }

  function applyStyles() {
    if (!state.geoLayer) { return; }
    state.geoLayer.eachLayer(function (layer) {
      if (!layer.feature) { return; }
      layer.setStyle(styleFeature(layer.feature));
      // 点要素选中时放大半径
      if (layer.setRadius && typeof layer.getRadius === "function") {
        layer.setRadius(isSelectedFeature(layer.feature) ? 8 : 5);
      }
      // 选中要素置顶，避免加粗边框被相邻要素盖住
      if (isSelectedFeature(layer.feature) && layer.bringToFront) { layer.bringToFront(); }
    });
  }

  function fitAll() {
    if (!state.geoLayer) { return; }
    var bounds = state.geoLayer.getBounds();
    if (bounds && bounds.isValid()) { state.map.fitBounds(bounds, { padding: [26, 26] }); }
  }

  /* ------------------------- 过滤 / 搜索 ------------------------- */
  function passesFilters(feature) {
    var props = feature.properties || {};
    if (state.searchText) {
      var hay = state.fields.map(function (m) { return formatValue(props[m.key]); }).join(" ").toLowerCase();
      if (hay.indexOf(state.searchText.toLowerCase()) < 0) { return false; }
    }
    for (var i = 0; i < state.filters.length; i++) {
      var m = state.filters[i];
      var v = props[m.field];
      if (m.type === "chips") {
        if (m.selected.size && m.selected.size < m.values.length && !m.selected.has(String(v))) { return false; }
      } else if (m.type === "select") {
        if (m.value && String(v) !== m.value) { return false; }
      } else if (m.type === "range") {
        var num = Number(v);
        if (isFinite(num)) {
          if (m.low !== null && num < m.low) { return false; }
          if (m.high !== null && num > m.high) { return false; }
        }
      }
    }
    return true;
  }

  function addFilterField(field, skipApply) {
    if (!field || state.filters.some(function (m) { return m.field === field; })) { return; }
    var meta = fieldMeta(field);
    if (!meta.cardinality) { return; }
    var m = { field: field, label: meta.label, type: null, values: meta.values };

    var wrap = document.createElement("div");
    wrap.className = "gv-filter-item";
    var lab = document.createElement("div");
    lab.className = "gv-filter-label";
    lab.textContent = meta.label + (meta.type === "number" ? "（数值）" : "");
    wrap.appendChild(lab);

    if (meta.type === "number" && meta.cardinality > 8) {
      m.type = "range";
      var nums = meta.values.map(Number);
      m.min = Math.min.apply(null, nums);
      m.max = Math.max.apply(null, nums);
      m.low = null;
      m.high = null;
      var range = document.createElement("div");
      range.className = "gv-range";
      var lo = document.createElement("input");
      lo.type = "number";
      lo.placeholder = "最小 " + m.min;
      var sep = document.createElement("span");
      sep.textContent = "—";
      var hi = document.createElement("input");
      hi.type = "number";
      hi.placeholder = "最大 " + m.max;
      [lo, hi].forEach(function (input) {
        input.addEventListener("input", function () {
          m.low = lo.value === "" ? null : Number(lo.value);
          m.high = hi.value === "" ? null : Number(hi.value);
          applyAll();
        });
      });
      range.appendChild(lo); range.appendChild(sep); range.appendChild(hi);
      wrap.appendChild(range);
    } else if (meta.cardinality <= 8) {
      m.type = "chips";
      m.selected = new Set();
      var chipBox = document.createElement("div");
      chipBox.className = "gv-filter-chips-inline";
      m.values.forEach(function (v) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "gv-chip";
        b.textContent = v;
        b.addEventListener("click", function () {
          if (m.selected.has(v)) { m.selected.delete(v); } else { m.selected.add(v); }
          b.classList.toggle("is-on", m.selected.has(v));
          applyAll();
        });
        chipBox.appendChild(b);
      });
      wrap.appendChild(chipBox);
    } else {
      m.type = "select";
      m.value = "";
      var sel = document.createElement("select");
      var ph = document.createElement("option");
      ph.value = "";
      ph.textContent = "全部";
      sel.appendChild(ph);
      m.values.forEach(function (v) {
        var o = document.createElement("option");
        o.value = v;
        o.textContent = v;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function () {
        m.value = sel.value;
        applyAll();
      });
      wrap.appendChild(sel);
    }

    m.node = wrap;
    $("gv-filter-dyn").appendChild(wrap);
    state.filters.push(m);
    refreshFilterOptions();
    refreshFilterChips();
    if (!skipApply) { applyAll(); }
  }

  function removeFilterField(field) {
    var idx = -1;
    state.filters.forEach(function (m, i) { if (m.field === field) { idx = i; } });
    if (idx < 0) { return; }
    var m = state.filters[idx];
    if (m.node && m.node.parentNode) { m.node.parentNode.removeChild(m.node); }
    state.filters.splice(idx, 1);
    refreshFilterOptions();
    refreshFilterChips();
    applyAll();
  }

  function refreshFilterOptions() {
    var sel = $("gv-add-field");
    sel.innerHTML = "";
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "＋ 添加字段…";
    sel.appendChild(ph);
    state.fields.forEach(function (meta) {
      if (state.filters.some(function (m) { return m.field === meta.key; })) { return; }
      var o = document.createElement("option");
      o.value = meta.key;
      o.textContent = meta.key + "（" + meta.cardinality + "）";
      sel.appendChild(o);
    });
  }

  function refreshFilterChips() {
    var host = $("gv-filter-chips");
    host.innerHTML = "";
    state.filters.forEach(function (m) {
      var chip = document.createElement("span");
      chip.className = "gv-filter-chip";
      chip.appendChild(document.createTextNode(m.label));
      var x = document.createElement("i");
      x.textContent = "×";
      x.title = "移除筛选";
      x.addEventListener("click", function () { removeFilterField(m.field); });
      chip.appendChild(x);
      host.appendChild(chip);
    });
    var count = state.filters.filter(function (m) {
      if (m.type === "chips") { return m.selected.size > 0 && m.selected.size < m.values.length; }
      if (m.type === "select") { return Boolean(m.value); }
      return m.low !== null || m.high !== null;
    }).length + (state.searchText ? 1 : 0);
    var badge = $("gv-filter-count");
    badge.hidden = count === 0;
    badge.textContent = count + " 项筛选";
  }

  function applyAll() {
    refreshFilterChips();
    renderList(true);
    applyStyles();
  }

  /* ------------------------- 列表 / 详情 ------------------------- */
  function createCard(feature) {
    var card = document.createElement("button");
    card.type = "button";
    card.className = "gv-card";
    card.dataset.id = feature.id;
    if (String(feature.id) === String(state.selectedId)) { card.classList.add("is-active"); }
    card.style.setProperty("--gv-card-color", featureColor(feature));

    var top = document.createElement("div");
    top.className = "gv-card-top";
    var title = document.createElement("span");
    title.className = "gv-card-title";
    title.textContent = formatValue(feature.properties[state.labelField]) || feature.id;
    title.title = title.textContent;
    var badge = document.createElement("span");
    badge.className = "gv-card-badge";
    var bv = formatValue(feature.properties[state.categoryField]);
    badge.textContent = bv === "—" ? "" : bv;
    top.appendChild(title);
    top.appendChild(badge);
    card.appendChild(top);
    card.addEventListener("click", function () { selectFeature(feature.id); });
    return card;
  }

  function renderList(reset) {
    var arr = state.features.filter(passesFilters);
    if (state.sortField) {
      var meta = fieldMeta(state.sortField);
      arr = arr.slice().sort(function (a, b) {
        var av = (a.properties || {})[state.sortField];
        var bv = (b.properties || {})[state.sortField];
        if (meta.type === "number") { return Number(av || 0) - Number(bv || 0); }
        return naturalCompare(formatValue(av), formatValue(bv));
      });
    }
    state.filtered = arr;
    if (reset) { state.rendered = Math.min(PAGE_SIZE, arr.length); }
    var frag = document.createDocumentFragment();
    arr.slice(0, state.rendered).forEach(function (f) { frag.appendChild(createCard(f)); });
    $("gv-list").replaceChildren(frag);
    $("gv-load-more").hidden = state.rendered >= arr.length;
    $("gv-result-count").textContent = arr.length + " 个对象";
    $("gv-render-count").textContent = "已显示 " + Math.min(state.rendered, arr.length);
  }

  function selectFeature(id) {
    state.selectedId = id;
    applyStyles();
    Array.prototype.forEach.call($("gv-list").querySelectorAll(".gv-card"), function (c) {
      c.classList.toggle("is-active", c.dataset.id === String(id));
    });
    var feature = null;
    state.features.forEach(function (f) { if (String(f.id) === String(id)) { feature = f; } });
    if (!feature) { return; }
    showDetail(feature);
    var layer = state.layerById[id];
    if (!layer) { return; }
    if (layer.getBounds) {
      state.map.fitBounds(layer.getBounds(), { maxZoom: 17, padding: [50, 50] });
    } else if (layer.getLatLng) {
      state.map.setView(layer.getLatLng(), Math.max(state.map.getZoom(), 15));
    }
  }

  function visibleFieldKeys() {
    return state.fields.map(function (m) { return m.key; }).filter(function (k) {
      return !state.visibleFields || state.visibleFields.has(k);
    });
  }

  function showDetail(feature) {
    $("gv-detail-title").textContent = formatValue(feature.properties[state.labelField]) || feature.id;
    var body = $("gv-detail-body");
    body.replaceChildren();
    var dl = document.createElement("dl");
    dl.className = "gv-detail-grid";
    visibleFieldKeys().forEach(function (key) {
      var dt = document.createElement("dt");
      dt.textContent = fieldMeta(key).label;
      var dd = document.createElement("dd");
      dd.textContent = formatValue(feature.properties[key]);
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    body.appendChild(dl);
    body.scrollTop = 0;
    $("gv-detail").hidden = false;
    renderFieldChooser();
  }

  function fieldStoreKey() {
    var sig = state.fields.map(function (m) { return m.key; }).join("|");
    return "gvDetailFields:v1:" + sig.length + ":" + sig.slice(0, 120);
  }

  function loadFieldSelection() {
    state.visibleFields = null;
    try {
      var raw = localStorage.getItem(fieldStoreKey());
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) { state.visibleFields = new Set(arr); }
      }
    } catch (e) {}
  }

  function saveFieldSelection() {
    try {
      var keys = visibleFieldKeys();
      if (keys.length === state.fields.length) { localStorage.removeItem(fieldStoreKey()); }
      else { localStorage.setItem(fieldStoreKey(), JSON.stringify(keys)); }
    } catch (e) {}
  }

  function renderFieldChooser() {
    var host = $("gv-fields-list");
    host.innerHTML = "";
    state.fields.forEach(function (meta) {
      var label = document.createElement("label");
      label.title = meta.key;
      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !state.visibleFields || state.visibleFields.has(meta.key);
      box.addEventListener("change", function () {
        if (!state.visibleFields) {
          state.visibleFields = new Set(state.fields.map(function (m) { return m.key; }));
        }
        if (box.checked) { state.visibleFields.add(meta.key); }
        else { state.visibleFields.delete(meta.key); }
        if (state.visibleFields.size === state.fields.length) { state.visibleFields = null; }
        saveFieldSelection();
        updateFieldsBadge();
        var feature = null;
        var self = state;
        self.features.forEach(function (f) { if (String(f.id) === String(self.selectedId)) { feature = f; } });
        if (feature) { showDetail(feature); }
      });
      var span = document.createElement("span");
      span.textContent = meta.label;
      label.appendChild(box);
      label.appendChild(span);
      host.appendChild(label);
    });
    updateFieldsBadge();
  }

  function updateFieldsBadge() {
    $("gv-fields-btn").textContent = "字段 " + visibleFieldKeys().length + "/" + state.fields.length;
  }

  /* ------------------------- 加载入口 ------------------------- */
  function loadGeoJSON(data, name, meta) {
    var features;
    try {
      features = normalize(data);
    } catch (e) {
      window.alert("加载失败：" + e.message);
      return false;
    }
    if (!features.length) {
      window.alert("文件中没有可显示的空间要素。");
      return false;
    }

    if ($("gv-convert").checked) {
      features.forEach(function (f) { f.geometry = convertGeometry(f.geometry); });
    }

    state.fileName = name || "GeoJSON";
    state.features = features;
    state.fields = analyzeFields(features);
    state.fieldMap = {};
    state.fields.forEach(function (m) { state.fieldMap[m.key] = m; });
    state.labelField = chooseLabelField(state.fields);
    state.categoryField = chooseCategoryField(state.fields);
    state.selectedId = null;
    state.searchText = "";
    state.sortField = "";
    state.filters = [];
    $("gv-search").value = "";
    $("gv-filter-dyn").innerHTML = "";
    $("gv-filter-chips").innerHTML = "";
    $("gv-detail").hidden = true;
    $("gv-fields-panel").hidden = true;
    loadFieldSelection();

    buildScale();
    initMap();
    renderFeatures();
    renderLegend();
    buildSortOptions();
    renderList(true);
    refreshFilterOptions();
    refreshFilterChips();
    updateFieldsBadge();

    // 低基数字段自动加入筛选，便于直接使用
    var quick = fieldMeta(state.categoryField);
    if (quick && quick.cardinality >= 2 && quick.cardinality <= 8) { addFilterField(quick.key, true); }
    applyAll();

    $("gv-drop-hint").hidden = true;
    $("gv-workspace").hidden = false;
    $("gv-filter-panel").hidden = false;
    var suffix = "";
    if (meta) {
      var parts = [];
      if (meta.crs) { parts.push(meta.crs); }
      if (meta.encoding) { parts.push(meta.encoding.toUpperCase()); }
      if (parts.length) { suffix = " · " + parts.join(" / "); }
    }
    $("gv-summary").textContent = state.fileName + " · " + features.length + " 个对象 · " + state.fields.length + " 个字段" + suffix;
    state.map.invalidateSize();
    if (meta && meta.warnings && meta.warnings.length) {
      var msg = $("gv-map-message");
      msg.textContent = "SHP 提示：" + meta.warnings.join("；");
      msg.classList.add("is-visible");
    }
    return true;
  }

  function buildSortOptions() {
    var sel = $("gv-sort");
    sel.innerHTML = "";
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "默认顺序";
    sel.appendChild(ph);
    state.fields.forEach(function (m) {
      var o = document.createElement("option");
      o.value = m.key;
      o.textContent = m.key;
      sel.appendChild(o);
    });
  }

  var lastFiles = [];

  function shpOptions() {
    var lon0 = $("gv-shp-lon0").value.trim();
    return {
      encoding: $("gv-shp-encoding").value,
      crsMode: $("gv-shp-crs").value,
      stripZone: $("gv-shp-stripzone").checked,
      centralMeridian: lon0 === "" ? null : Number(lon0),
      datumParams: {
        dx: Number($("gv-dp-dx").value) || 0,
        dy: Number($("gv-dp-dy").value) || 0,
        dz: Number($("gv-dp-dz").value) || 0,
        rx: Number($("gv-dp-rx").value) || 0,
        ry: Number($("gv-dp-ry").value) || 0,
        rz: Number($("gv-dp-rz").value) || 0,
        s: Number($("gv-dp-s").value) || 0,
        sa: Number($("gv-dp-sa").value) || 6378245,
        srf: Number($("gv-dp-srf").value) || 298.3
      }
    };
  }

  function isDxfSet(files) {
    return files.some(function (f) { return /\.dxf$/i.test(f.name); });
  }

  function isShpSet(files) {
    return files.some(function (f) {
      return /\.(shp|dbf|prj|shx|cpg|zip)$/i.test(f.name);
    });
  }

  function dxfOptions() {
    var reg = $("gv-dxf-reg").value;
    var numVal = function (id) {
      var v = $(id).value.trim();
      return v === "" ? NaN : Number(v);
    };
    var layerStr = $("gv-dxf-layers").value.trim();
    var types = [];
    Array.prototype.forEach.call($("gv-dxf-types").querySelectorAll("input:checked"), function (box) {
      types.push(box.value);
    });
    return {
      registration: reg,
      centralMeridian: numVal("gv-dxf-lon0"),
      falseEasting: numVal("gv-dxf-fe"),
      falseNorthing: numVal("gv-dxf-fn"),
      scale: numVal("gv-dxf-k0"),
      stripZone: $("gv-dxf-strip").checked,
      source: [[numVal("gv-dxf-s1x"), numVal("gv-dxf-s1y")], [numVal("gv-dxf-s2x"), numVal("gv-dxf-s2y")]],
      target: [[numVal("gv-dxf-t1x"), numVal("gv-dxf-t1y")], [numVal("gv-dxf-t2x"), numVal("gv-dxf-t2y")]],
      offsetX: numVal("gv-dxf-ox") || 0,
      offsetY: numVal("gv-dxf-oy") || 0,
      layerFilter: layerStr ? layerStr.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean) : [],
      entityTypes: types.length ? types : [],
      circleSegments: Number($("gv-dxf-cseg").value) || 64,
      arcSegments: Number($("gv-dxf-aseg").value) || 48
    };
  }

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) { return; }
    lastFiles = files;
    if (isDxfSet(files)) {
      if (!window.DxfReader) { window.alert("DXF 解析模块未加载。"); return; }
      $("gv-summary").textContent = "正在本地解析 DXF…";
      window.DxfReader.parseFiles(files, dxfOptions()).then(function (fc) {
        if (!fc.features.length) { window.alert("DXF 中没有可显示的实体。请检查图层过滤或配准设置。"); return; }
        var label = files.filter(function (f) { return /\.dxf$/i.test(f.name); })
          .map(function (f) { return f.name; }).join(", ") || files[0].name;
        var meta = {
          crs: fc.meta.transform || "DXF",
          warnings: fc.meta.warnings || []
        };
        if (fc.meta.scale) { meta.crs += " · 比例 " + Number(fc.meta.scale).toFixed(4); }
        loadGeoJSON(fc, label, meta);
      }).catch(function (err) {
        $("gv-summary").textContent = "尚未加载数据";
        window.alert("DXF 解析失败：" + err.message);
      });
      return;
    }
    if (isShpSet(files)) {
      if (!window.ShpReader) { window.alert("SHP 解析模块未加载。"); return; }
      $("gv-summary").textContent = "正在本地解析 SHP…";
      window.ShpReader.parseFiles(files, shpOptions()).then(function (fc) {
        if (!fc.features.length) { window.alert("SHP 中没有可显示的几何要素。"); return; }
        var label = files.filter(function (f) { return /\.shp$/i.test(f.name); })
          .map(function (f) { return f.name; }).join(", ") || files[0].name;
        loadGeoJSON(fc, label, fc.meta);
      }).catch(function (err) {
        $("gv-summary").textContent = "尚未加载数据";
        window.alert("SHP 解析失败：" + err.message);
      });
      return;
    }
    var file = files[0];
    var reader = new FileReader();
    reader.onload = function (e) {
      var data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { window.alert("JSON 解析失败：" + err.message); return; }
      loadGeoJSON(data, file.name);
    };
    reader.onerror = function () { window.alert("文件读取失败。"); };
    reader.readAsText(file, "utf-8");
  }

  /* ------------------------- 事件绑定 ------------------------- */
  $("gv-file").addEventListener("change", function (e) {
    handleFiles(e.target.files);
    e.target.value = "";
  });

  document.addEventListener("dragover", function (e) {
    e.preventDefault();
    $("gv-app").classList.add("is-dragging");
  });
  document.addEventListener("dragleave", function (e) {
    if (e.target === document || e.target === document.body) {
      $("gv-app").classList.remove("is-dragging");
    }
  });
  document.addEventListener("drop", function (e) {
    e.preventDefault();
    $("gv-app").classList.remove("is-dragging");
    handleFiles(e.dataTransfer.files);
  });

  $("gv-basemap").addEventListener("change", function (e) { setBasemap(e.target.value); });
  $("gv-reset").addEventListener("click", fitAll);
  $("gv-search").addEventListener("input", function (e) {
    state.searchText = e.target.value.trim();
    applyAll();
  });
  $("gv-sort").addEventListener("change", function (e) {
    state.sortField = e.target.value;
    renderList(true);
  });

  $("gv-category-field").addEventListener("change", function (e) {
    state.categoryField = e.target.value;
    buildScale();
    renderLegend();
    applyStyles();
    renderList(true);
  });

  $("gv-legend-toggle").addEventListener("click", function () {
    var legend = $("gv-legend");
    legend.classList.toggle("is-collapsed");
    $("gv-legend-toggle").setAttribute("aria-expanded", legend.classList.contains("is-collapsed") ? "false" : "true");
  });

  $("gv-add-field").addEventListener("change", function (e) {
    var f = e.target.value;
    if (f) { addFilterField(f); }
    e.target.value = "";
  });

  $("gv-load-more").addEventListener("click", function () {
    state.rendered = Math.min(state.rendered + PAGE_SIZE, state.filtered.length);
    renderList(false);
  });

  $("gv-detail-close").addEventListener("click", function () {
    $("gv-detail").hidden = true;
    state.selectedId = null;
    applyStyles();
    renderList(false);
  });

  $("gv-fields-btn").addEventListener("click", function () {
    var panel = $("gv-fields-panel");
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { renderFieldChooser(); }
  });
  $("gv-fields-close").addEventListener("click", function () { $("gv-fields-panel").hidden = true; });
  $("gv-fields-panel").querySelector(".gv-fields-actions").addEventListener("click", function (e) {
    var act = e.target && e.target.dataset && e.target.dataset.act;
    if (!act) { return; }
    if (act === "all") { state.visibleFields = null; }
    else if (act === "none") { state.visibleFields = new Set(); }
    else if (act === "default") { state.visibleFields = null; }
    saveFieldSelection();
    renderFieldChooser();
    var feature = null;
    state.features.forEach(function (f) { if (String(f.id) === String(state.selectedId)) { feature = f; } });
    if (feature) { showDetail(feature); }
  });

  $("gv-shp-settings-btn").addEventListener("click", function () {
    var p = $("gv-shp-panel");
    p.hidden = !p.hidden;
  });
  $("gv-shp-close").addEventListener("click", function () { $("gv-shp-panel").hidden = true; });
  $("gv-shp-reload").addEventListener("click", function () {
    if (lastFiles.length && isShpSet(lastFiles)) {
      $("gv-shp-panel").hidden = true;
      handleFiles(lastFiles);
    } else {
      $("gv-shp-hint").textContent = "请先加载一次 SHP，再按此设置重新加载";
    }
  });

  /* DXF 设置面板 */
  var DXF_TYPES = [
    ["LWPOLYLINE", "轻量多段线"], ["POLYLINE", "多段线"], ["LINE", "直线"],
    ["CIRCLE", "圆"], ["ARC", "圆弧"], ["ELLIPSE", "椭圆"],
    ["POINT", "点"], ["TEXT", "文字"], ["MTEXT", "多行文字"],
    ["INSERT", "块参照"], ["SOLID", "实心面"], ["SPLINE", "样条"]
  ];
  (function initDxfTypes() {
    var host = $("gv-dxf-types");
    DXF_TYPES.forEach(function (item) {
      var label = document.createElement("label");
      var box = document.createElement("input");
      box.type = "checkbox";
      box.value = item[0];
      box.checked = true;
      label.appendChild(box);
      label.appendChild(document.createTextNode(item[1]));
      host.appendChild(label);
    });
  })();

  function syncDxfMode() {
    var reg = $("gv-dxf-reg").value;
    $("gv-dxf-tm").hidden = reg !== "cgcs2000";
    $("gv-dxf-affine").hidden = reg !== "affine";
    $("gv-dxf-offset").hidden = reg !== "offset";
  }
  $("gv-dxf-reg").addEventListener("change", syncDxfMode);
  syncDxfMode();

  $("gv-dxf-settings-btn").addEventListener("click", function () {
    var p = $("gv-dxf-panel");
    p.hidden = !p.hidden;
    if (!p.hidden) {
      $("gv-shp-panel").hidden = true;
      p.style.right = "18px";
      p.style.bottom = "18px";
    }
  });
  $("gv-dxf-close").addEventListener("click", function () { $("gv-dxf-panel").hidden = true; });
  $("gv-dxf-reload").addEventListener("click", function () {
    if (lastFiles.length && isDxfSet(lastFiles)) {
      $("gv-dxf-panel").hidden = true;
      handleFiles(lastFiles);
    } else {
      $("gv-dxf-hint").textContent = "请先加载一次 DXF，再按此设置重新加载";
    }
  });

  // 供测试或脚本调用：window.GeoJSONViewer.load(data, 'name.geojson')
  window.GeoJSONViewer = {
    load: loadGeoJSON,
    getState: function () { return state; },
    setBasemap: setBasemap,
    applyAll: applyAll,
    loadFiles: handleFiles,
    shpOptions: shpOptions,
    dxfOptions: dxfOptions
  };
})();
