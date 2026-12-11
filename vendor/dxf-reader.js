/* 本地 DXF 解析器：ASCII DXF 分组码 -> GeoJSON。
   支持 LINE / LWPOLYLINE(含 bulge) / POLYLINE+VERTEX / CIRCLE / ARC / ELLIPSE /
   POINT / TEXT / MTEXT / INSERT(块展开) / SOLID / 3DFACE / SPLINE / HATCH(简化)。
   零依赖，所有解析在浏览器本地完成，不发起任何网络请求。 */
(function (global) {
  "use strict";

  var ACI = {
    1: "#ff0000", 2: "#ffff00", 3: "#00ff00", 4: "#00ffff", 5: "#0000ff",
    6: "#ff00ff", 7: "#ffffff", 8: "#808080", 9: "#c0c0c0", 10: "#ff0000",
    20: "#ff6450", 30: "#ffb400", 40: "#ffff73", 50: "#b4ff73", 60: "#73ffc0",
    70: "#73ffff", 80: "#73b4ff", 90: "#b473ff", 100: "#ff73ff"
  };

  function toBuffer(data) {
    if (data instanceof ArrayBuffer) { return data; }
    if (!data) { throw new Error("空数据"); }
    if (data.buffer instanceof ArrayBuffer) {
      return data.buffer.slice(data.byteOffset || 0, (data.byteOffset || 0) + data.byteLength);
    }
    throw new Error("无法识别的二进制数据");
  }

  function decodeDxf(u8) {
    var head = "";
    var hn = Math.min(u8.length, 262144);
    for (var i = 0; i < hn; i++) { head += String.fromCharCode(u8[i]); }
    var m = head.match(/\$DWGCODEPAGE\s*\r?\n[^\r\n]*\r?\n\s*([A-Za-z0-9_]+)/i);
    var cp = m ? m[1].toUpperCase() : "";
    var label = "utf-8";
    if (/936|GBK|GB2312/i.test(cp)) { label = "gb18030"; }
    else if (/1252|ANSI_1252/i.test(cp)) { label = "windows-1252"; }
    else if (/932|SHIFT/i.test(cp)) { label = "shift_jis"; }
    else if (/949|KSC/i.test(cp)) { label = "euc-kr"; }
    if (!m) {
      var sample = u8.subarray(0, Math.min(u8.length, 4096));
      var bad = 0;
      try {
        var s = new TextDecoder("utf-8", { fatal: false }).decode(sample);
        for (var j = 0; j < s.length; j++) { if (s.charCodeAt(j) === 0xFFFD) { bad++; } }
      } catch (e) { bad = 1; }
      if (bad > 0) { label = "gb18030"; }
    }
    try { return new TextDecoder(label).decode(u8); }
    catch (e) { return new TextDecoder("utf-8").decode(u8); }
  }

  function splitLines(text) {
    return text.split(/\r\n|\n|\r/);
  }

  function parsePairs(text) {
    var lines = splitLines(text);
    var pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) {
      var code = parseInt(lines[i].trim(), 10);
      if (!isFinite(code)) { continue; }
      pairs.push([code, lines[i + 1].replace(/\s+$/, "")]);
    }
    return pairs;
  }

  function num(pairs, code, fallback) {
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === code) {
        var v = parseFloat(pairs[i][1]);
        return isFinite(v) ? v : fallback;
      }
    }
    return fallback;
  }

  function str(pairs, code, fallback) {
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === code) { return pairs[i][1]; }
    }
    return fallback;
  }

  function allOf(pairs, code) {
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === code) { out.push(pairs[i][1]); }
    }
    return out;
  }

  function enumerate(pairs, code) {
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === code) {
        var v = parseFloat(pairs[i][1]);
        if (isFinite(v)) { out.push(v); }
      }
    }
    return out;
  }

  function findSection(pairs, name) {
    var i = 0;
    while (i < pairs.length - 1) {
      if (pairs[i][0] === 0 && pairs[i][1] === "SECTION") {
        var sectionName = "";
        if (pairs[i + 1][0] === 2) { sectionName = pairs[i + 1][1]; }
        var j = i + 2;
        while (j < pairs.length) {
          if (pairs[j][0] === 0 && pairs[j][1] === "ENDSEC") { break; }
          j++;
        }
        if (sectionName === name) { return { start: i + 2, end: j }; }
        i = j + 1;
      } else { i++; }
    }
    return null;
  }

  function splitRecords(pairs, start, end) {
    var records = [];
    var cur = null;
    for (var i = start; i < end; i++) {
      if (pairs[i][0] === 0) {
        if (cur) { records.push(cur); }
        cur = { type: pairs[i][1].toUpperCase(), pairs: [] };
      } else if (cur) {
        cur.pairs.push(pairs[i]);
      }
    }
    if (cur) { records.push(cur); }
    return records;
  }

  function parseHeader(pairs) {
    var s = findSection(pairs, "HEADER");
    var out = {};
    if (!s) { return out; }
    var rec = splitRecords(pairs, s.start, s.end);
    var cur = null;
    for (var i = 0; i < rec.length; i++) {
      var r = rec[i];
      if (r.type === "DWGCODEPAGE" || /^\$/.test(r.type)) { cur = r; }
      if (cur && r === cur) {
        var v = str(r.pairs, 1, "");
        if (v) { out[r.type] = v; }
        var n = num(r.pairs, 70, NaN);
        if (isFinite(n)) { out[r.type] = n; }
      }
    }
    return out;
  }

  function parseLayerTable(pairs) {
    var s = findSection(pairs, "TABLES");
    var layers = {};
    if (!s) { return layers; }
    var rec = splitRecords(pairs, s.start, s.end);
    for (var i = 0; i < rec.length; i++) {
      if (rec[i].type !== "LAYER") { continue; }
      var name = str(rec[i].pairs, 2, "");
      if (!name) { continue; }
      var color = num(rec[i].pairs, 62, 7);
      layers[name] = { name: name, color: String(color), hex: ACI[Math.abs(color) % 360] || null };
    }
    return layers;
  }

  function parseBlocks(pairs) {
    var s = findSection(pairs, "BLOCKS");
    var blocks = {};
    if (!s) { return blocks; }
    var rec = splitRecords(pairs, s.start, s.end);
    var curName = null;
    var cur = [];
    var depth = 0;
    for (var i = 0; i < rec.length; i++) {
      var t = rec[i].type;
      if (t === "BLOCK") {
        depth++;
        if (depth === 1) {
          curName = str(rec[i].pairs, 2, "");
          cur = [];
        }
      } else if (t === "ENDBLK") {
        if (depth === 1 && curName) { blocks[curName] = cur; }
        depth = Math.max(0, depth - 1);
      } else if (curName && depth >= 1) {
        cur.push(rec[i]);
      }
    }
    return blocks;
  }

  function parseEntities(pairs) {
    var s = findSection(pairs, "ENTITIES");
    if (!s) { return []; }
    return splitRecords(pairs, s.start, s.end);
  }

  function baseProps(rec, layers, meta) {
    var layer = str(rec.pairs, 8, "0");
    var colorIdx = num(rec.pairs, 62, NaN);
    var lr = layers[layer];
    var colorHex = isFinite(colorIdx) ? (ACI[Math.abs(Math.round(colorIdx)) % 360] || null) : (lr && lr.hex);
    var p = {
      "图层": layer,
      "实体类型": rec.type,
      "颜色": isFinite(colorIdx) ? String(Math.round(colorIdx)) : (lr ? lr.color : ""),
      "颜色值": colorHex || ""
    };
    var handle = str(rec.pairs, 5, "");
    if (handle) { p["句柄"] = handle; }
    var lt = str(rec.pairs, 6, "");
    if (lt) { p["线型"] = lt; }
    var z = num(rec.pairs, 30, NaN);
    if (isFinite(z) && z !== 0) { p["高程"] = z; }
    if (lr && !p["颜色"]) { p["颜色"] = lr.color; }
    return p;
  }

  function closePath(pts) {
    if (pts.length > 1) {
      var a = pts[0], b = pts[pts.length - 1];
      if (a[0] !== b[0] || a[1] !== b[1]) { pts.push([a[0], a[1]]); }
    }
    return pts;
  }

  // bulge = tan(θ/4)，θ 为有符号圆心角（逆时针为正，范围 -2π..2π）。
  // 圆心相对弦中点的有向偏移 d = (chord/2)/tan(θ/2)，沿左法向 (-uy, ux)。
  // 关键：d 必须带符号——|bulge|>1（优弧）时 cos(θ/2)<0，圆心会翻到另一侧；
  // 只取 |h| 再按 bulge 正负定边会把优弧画成劣弧，且弧终点对不上顶点。
  function bulgePoints(p1, p2, bulge, segs) {
    if (!bulge || !isFinite(bulge)) { return []; }
    var theta = 4 * Math.atan(bulge);
    var dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    var chord = Math.sqrt(dx * dx + dy * dy);
    if (chord < 1e-12 || Math.abs(theta) < 1e-9) { return []; }
    var ux = dx / chord, uy = dy / chord;
    var r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    var d = (chord / 2) / Math.tan(theta / 2);
    var mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    var cx = mid[0] - d * uy;
    var cy = mid[1] + d * ux;
    var a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
    var n = Math.max(4, Math.min(180, Math.ceil(Math.abs(theta) / (Math.PI / (segs || 48)))));
    var out = [];
    for (var k = 1; k < n; k++) {
      var a = a1 + theta * k / n;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return out;
  }

  // 按组码顺序解析顶点：code 10/20 开始新顶点，code 42 是"该顶点到下一顶点"的 bulge。
  // bulge 可省略，不能按出现顺序直接当下标，否则会错位；闭合段用最后一个顶点的 bulge。
  function lwpolyPoints(rec, arcSegs, closed) {
    var verts = [];
    var cur = null;
    rec.pairs.forEach(function (q) {
      if (q[0] === 10) {
        if (cur) { verts.push(cur); }
        cur = { x: parseFloat(q[1]), y: NaN, b: 0 };
      } else if (q[0] === 20 && cur) {
        cur.y = parseFloat(q[1]);
      } else if (q[0] === 42 && cur) {
        var b = parseFloat(q[1]);
        cur.b = isFinite(b) ? b : 0;
      }
    });
    if (cur) { verts.push(cur); }
    var pts = [];
    for (var i = 0; i < verts.length; i++) {
      var v = verts[i];
      if (!isFinite(v.x) || !isFinite(v.y)) { continue; }
      pts.push([v.x, v.y]);
      var next = verts[i + 1];
      if (!next && closed) { next = verts[0]; }
      if (next && isFinite(next.x) && isFinite(next.y)) {
        pts = pts.concat(bulgePoints([v.x, v.y], [next.x, next.y], v.b, arcSegs));
      }
    }
    return pts;
  }

  function polylinePoints(rec, ctx, closed) {
    var verts = (rec.vertices || []).map(function (v) {
      return { x: num(v.pairs, 10, 0), y: num(v.pairs, 20, 0), b: num(v.pairs, 42, 0) };
    });
    var pts = [];
    for (var i = 0; i < verts.length; i++) {
      var v = verts[i];
      pts.push([v.x, v.y]);
      var next = verts[i + 1];
      if (!next && closed) { next = verts[0]; }
      if (next) { pts = pts.concat(bulgePoints([v.x, v.y], [next.x, next.y], v.b, ctx.arcSegs)); }
    }
    return pts;
  }

  function circlePts(cx, cy, r, segs) {
    var pts = [];
    var n = Math.max(8, Math.min(180, segs || 64));
    for (var i = 0; i <= n; i++) {
      var a = 2 * Math.PI * i / n;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  function arcPts(cx, cy, r, a0, a1, segs) {
    var pts = [];
    var d = a1 - a0;
    while (d < 0) { d += 2 * Math.PI; }
    while (d >= 2 * Math.PI) { d -= 2 * Math.PI; }
    var n = Math.max(4, Math.min(180, Math.ceil(d / (Math.PI / (segs || 48)))));
    for (var i = 0; i <= n; i++) {
      var a = a0 + d * i / n;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  function ellipsePts(rec, segs) {
    var cx = num(rec.pairs, 10, 0), cy = num(rec.pairs, 20, 0);
    var mx = num(rec.pairs, 11, 0), my = num(rec.pairs, 21, 0);
    var ratio = num(rec.pairs, 40, 1);
    var a0 = num(rec.pairs, 41, 0), a1 = num(rec.pairs, 42, 2 * Math.PI);
    var len = Math.sqrt(mx * mx + my * my);
    if (!len) { return []; }
    var nx = -my / len * len * ratio, ny = mx / len * len * ratio;
    var d = a1 - a0;
    while (d < 0) { d += 2 * Math.PI; }
    var n = Math.max(8, Math.min(180, Math.ceil(Math.abs(d) / (Math.PI / (segs || 48)))));
    var pts = [];
    for (var i = 0; i <= n; i++) {
      var t = a0 + d * i / n;
      pts.push([cx + mx * Math.cos(t) + nx * Math.sin(t), cy + my * Math.cos(t) + ny * Math.sin(t)]);
    }
    return pts;
  }

  function transformXY(pts, xf) {
    if (!xf) { return pts; }
    return pts.map(function (p) { return xf(p[0], p[1]); });
  }

  function makeFeature(geometry, props) {
    return { type: "Feature", properties: props, geometry: geometry };
  }

  function convertRecord(rec, ctx, depth) {
    if (depth > 4) { return []; }
    var t = rec.type;
    var props = baseProps(rec, ctx.layers, ctx.meta);
    var out = [];
    var pts, coords, closed;

    if (t === "INSERT") {
      var name = str(rec.pairs, 2, "");
      var block = ctx.blocks[name];
      if (!block || !block.length) { ctx.warn("块 " + name + " 未定义，已跳过"); return []; }
      var tx = num(rec.pairs, 10, 0), ty = num(rec.pairs, 20, 0);
      var sx = num(rec.pairs, 41, 1), sy = num(rec.pairs, 42, sx || 1);
      var rot = num(rec.pairs, 50, 0) * Math.PI / 180;
      var cos = Math.cos(rot), sin = Math.sin(rot);
      block.forEach(function (sub) {
        var subProps = baseProps(sub, ctx.layers, ctx.meta);
        subProps["块名"] = name;
        out = out.concat(convertRecord({ type: sub.type, pairs: sub.pairs.map(function (q) { return q.slice(); }) }, ctx, depth + 1)
          .map(function (f) {
            f.properties = Object.assign({}, subProps, f.properties);
            if (f.geometry && f.geometry.coordinates) {
              f.geometry.coordinates = transformCoordinates(f.geometry.coordinates, function (x, y) {
                var px = x * sx, py = y * sy;
                return [tx + px * cos - py * sin, ty + px * sin + py * cos];
              });
            }
            return f;
          }));
      });
      return out;
    }

    if (t === "LINE") {
      coords = [[num(rec.pairs, 10, 0), num(rec.pairs, 20, 0)], [num(rec.pairs, 11, 0), num(rec.pairs, 21, 0)]];
      out.push(makeFeature({ type: "LineString", coordinates: coords }, props));
    } else if (t === "LWPOLYLINE" || t === "POLYLINE") {
      closed = (num(rec.pairs, 70, 0) & 1) === 1;
      if (t === "LWPOLYLINE") {
        pts = lwpolyPoints(rec, ctx.arcSegs, closed);
      } else {
        pts = polylinePoints(rec, ctx, closed);
      }
      if (pts.length < 2) { return []; }
      if (closed) { closePath(pts); }
      out.push(makeFeature({
        type: closed ? "Polygon" : "LineString",
        coordinates: closed ? [pts] : pts
      }, props));
    } else if (t === "CIRCLE") {
      pts = circlePts(num(rec.pairs, 10, 0), num(rec.pairs, 20, 0), num(rec.pairs, 40, 0), ctx.circleSegs);
      props["半径"] = num(rec.pairs, 40, 0);
      out.push(makeFeature({ type: "Polygon", coordinates: [pts] }, props));
    } else if (t === "ARC") {
      pts = arcPts(num(rec.pairs, 10, 0), num(rec.pairs, 20, 0), num(rec.pairs, 40, 0),
        num(rec.pairs, 50, 0) * Math.PI / 180, num(rec.pairs, 51, 0) * Math.PI / 180, ctx.arcSegs);
      props["半径"] = num(rec.pairs, 40, 0);
      if (pts.length > 1) { out.push(makeFeature({ type: "LineString", coordinates: pts }, props)); }
    } else if (t === "ELLIPSE") {
      pts = ellipsePts(rec, ctx.arcSegs);
      var flag = num(rec.pairs, 70, 0);
      var ellClosed = (flag & 1) === 1 || Math.abs(num(rec.pairs, 42, 0) - num(rec.pairs, 41, 0)) >= Math.PI * 1.99;
      if (ellClosed) { closePath(pts); }
      out.push(makeFeature({ type: ellClosed ? "Polygon" : "LineString", coordinates: ellClosed ? [pts] : pts }, props));
    } else if (t === "POINT") {
      out.push(makeFeature({ type: "Point", coordinates: [num(rec.pairs, 10, 0), num(rec.pairs, 20, 0)] }, props));
    } else if (t === "TEXT" || t === "MTEXT" || t === "ATTDEF") {
      var txt = str(rec.pairs, 1, "");
      var extra = allOf(rec.pairs, 3).join("");
      props["文字"] = (txt + extra).trim();
      props["字高"] = num(rec.pairs, 40, 0);
      props["旋转"] = num(rec.pairs, 50, 0);
      out.push(makeFeature({ type: "Point", coordinates: [num(rec.pairs, 10, 0), num(rec.pairs, 20, 0)] }, props));
    } else if (t === "SOLID" || t === "3DFACE" || t === "TRACE") {
      pts = [];
      [10, 11, 12, 13].forEach(function (c) {
        var x = num(rec.pairs, c, NaN), y = num(rec.pairs, c + 10, NaN);
        if (isFinite(x) && isFinite(y)) { pts.push([x, y]); }
      });
      if (pts.length >= 3) { closePath(pts); out.push(makeFeature({ type: "Polygon", coordinates: [pts] }, props)); }
    } else if (t === "SPLINE") {
      var fitX = enumerate(rec.pairs, 11), fitY = enumerate(rec.pairs, 21);
      var ctlX = enumerate(rec.pairs, 10), ctlY = enumerate(rec.pairs, 20);
      var fx = fitX.length >= 2 ? fitX : ctlX;
      var fy = fitY.length >= 2 ? fitY : ctlY;
      pts = fx.map(function (x, i) { return [x, fy[i]]; }).filter(function (p) { return isFinite(p[1]); });
      if (pts.length >= 2) { out.push(makeFeature({ type: "LineString", coordinates: pts }, props)); }
    } else if (t === "HATCH") {
      var boundaries = enumerate(rec.pairs, 93);
      var xs = enumerate(rec.pairs, 10), ys = enumerate(rec.pairs, 20);
      var n = Math.min(xs.length, ys.length);
      if (n >= 3) {
        var bp = [];
        for (var i = 0; i < n; i++) { bp.push([xs[i], ys[i]]); }
        closePath(bp);
        props["边界数"] = boundaries.length;
        out.push(makeFeature({ type: "Polygon", coordinates: [bp] }, props));
      } else {
        ctx.warn("HATCH 边界无法解析，已跳过");
      }
    } else {
      ctx.meta.skipped[t] = (ctx.meta.skipped[t] || 0) + 1;
    }
    return out;
  }

  function transformCoordinates(coords, fn) {
    if (!Array.isArray(coords) || !coords.length) { return coords; }
    if (typeof coords[0] === "number") { return fn(coords[0], coords[1]); }
    return coords.map(function (c) { return transformCoordinates(c, fn); });
  }

  // CGCS2000 高斯-克吕格 / UTM 投影反算（WGS84 椭球近似一致）
  function tmInverse(E, N, cfg) {
    var a = cfg.a || 6378137;
    var rf = cfg.rf || 298.257223563;
    var f = 1 / rf;
    var e2 = f * (2 - f), e4 = e2 * e2, e6 = e4 * e2;
    var ep2 = e2 / (1 - e2);
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var k0 = cfg.scale || 1;
    var E0 = cfg.falseEasting !== undefined && cfg.falseEasting !== null ? cfg.falseEasting : 500000;
    var N0 = cfg.falseNorthing || 0;
    var lon0 = cfg.centralMeridian !== undefined && cfg.centralMeridian !== null ? cfg.centralMeridian : 117;
    var x = E, y = N;
    if (cfg.stripZone && Math.abs(x) > 10000000) {
      var band = Math.floor(Math.abs(x) / 1000000);
      x = x - (x < 0 ? -band : band) * 1000000;
      if (cfg.centralMeridian === undefined || cfg.centralMeridian === null) { lon0 = band * 3; }
    }
    var M = (y - N0) / k0;
    var mu = M / (a * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256));
    var phi1 = mu
      + (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu)
      + (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu)
      + (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu)
      + (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);
    var s1 = Math.sin(phi1), c1 = Math.cos(phi1), t1 = Math.tan(phi1);
    var C1 = ep2 * c1 * c1, T1 = t1 * t1;
    var N1 = a / Math.sqrt(1 - e2 * s1 * s1);
    var R1 = a * (1 - e2) / Math.pow(1 - e2 * s1 * s1, 1.5);
    var D = (x - E0) / (N1 * k0);
    var D2 = D * D, D4 = D2 * D2, D6 = D4 * D2;
    var phi = phi1 - (N1 * t1 / R1) * (
      D2 / 2
      - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D4 / 24
      + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D6 / 720
    );
    var lon = lon0 * Math.PI / 180 + (
      D
      - (1 + 2 * T1 + C1) * D2 * D / 6
      + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D4 * D / 120
    ) / c1;
    return [lon * 180 / Math.PI, phi * 180 / Math.PI];
  }

  function buildTransform(opts, meta) {
    opts = opts || {};
    var mode = opts.registration || "cgcs2000";
    if (mode === "cgcs2000" || mode === "gk" || mode === "tm") {
      var cfg = {
        centralMeridian: opts.centralMeridian,
        falseEasting: opts.falseEasting,
        falseNorthing: opts.falseNorthing,
        scale: opts.scale,
        stripZone: opts.stripZone !== false
      };
      var lon0 = cfg.centralMeridian === undefined || cfg.centralMeridian === null ? 117 : cfg.centralMeridian;
      meta.transform = "CGCS2000 高斯投影反算（中央经线 " + lon0 + "°E）";
      meta.crs = "CGCS2000 / CM " + lon0 + "E";
      return function (x, y) { return tmInverse(x, y, cfg); };
    }
    if (mode === "native") {
      meta.transform = "原生坐标（按经纬度显示）";
      return null;
    }
    var src = (opts && opts.source) || [];
    var dst = (opts && opts.target) || [];
    if (mode === "affine") {
      if (src.length < 2 || dst.length < 2) {
        throw new Error("两点配准需要填写两个源点和两个目标经纬度");
      }
      var lat0 = (Number(dst[0][1]) + Number(dst[1][1])) / 2;
      var kx = 111320 * Math.cos(lat0 * Math.PI / 180);
      var ky = 110540;
      var lon0 = Number(dst[0][0]);
      var s1x = Number(src[0][0]), s1y = Number(src[0][1]);
      var s2x = Number(src[1][0]), s2y = Number(src[1][1]);
      var t1x = (Number(dst[0][0]) - lon0) * kx;
      var t1y = (Number(dst[0][1]) - lat0) * ky;
      var t2x = (Number(dst[1][0]) - lon0) * kx;
      var t2y = (Number(dst[1][1]) - lat0) * ky;
      var dsx = s2x - s1x, dsy = s2y - s1y;
      var dtx = t2x - t1x, dty = t2y - t1y;
      var den = dsx * dsx + dsy * dsy;
      if (Math.abs(den) < 1e-12) { throw new Error("两个源点不能重合"); }
      var ar = (dtx * dsx + dty * dsy) / den;
      var ai = (dty * dsx - dtx * dsy) / den;
      meta.transform = "两点相似配准（平移+旋转+缩放）";
      meta.scale = Math.sqrt(ar * ar + ai * ai);
      meta.rotation = Math.atan2(ai, ar) * 180 / Math.PI;
      return function (x, y) {
        var dx = x - s1x, dy = y - s1y;
        var ex = ar * dx - ai * dy + t1x;
        var ey = ai * dx + ar * dy + t1y;
        return [lon0 + ex / kx, lat0 + ey / ky];
      };
    }
    if (mode === "offset") {
      var dx0 = (opts && opts.offsetX) || 0;
      var dy0 = (opts && opts.offsetY) || 0;
      meta.transform = "原值 + 偏移 (" + dx0 + ", " + dy0 + ")";
      return function (x, y) { return [x + dx0, y + dy0]; };
    }
    meta.transform = "原生坐标";
    return null;
  }

  function applyTransform(features, xf, layersOut) {
    if (!xf) { return; }
    features.forEach(function (f) {
      if (!f.geometry || !f.geometry.coordinates) { return; }
      f.geometry.coordinates = transformCoordinates(f.geometry.coordinates, xf);
    });
  }

  function parseText(text, opts) {
    opts = opts || {};
    var pairs = parsePairs(text);
    if (!pairs.length) { throw new Error("DXF 文件为空或格式不正确"); }
    var header = parseHeader(pairs);
    var layers = parseLayerTable(pairs);
    var blocks = parseBlocks(pairs);
    var records = parseEntities(pairs);
    var meta = {
      entityCounts: {},
      skipped: {},
      warnings: [],
      layers: Object.keys(layers),
      codepage: header.$DWGCODEPAGE || "",
      circleSegs: opts.circleSegments || 64,
      arcSegs: opts.arcSegments || 48
    };
    var ctx = {
      layers: layers, blocks: blocks, meta: meta,
      circleSegs: opts.circleSegments || 64,
      arcSegs: opts.arcSegments || 48,
      warn: function (m) { if (meta.warnings.indexOf(m) < 0) { meta.warnings.push(m); } }
    };

    var allowedTypes = opts.entityTypes;
    var layerFilter = opts.layerFilter;
    var features = [];
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (allowedTypes && allowedTypes.length && allowedTypes.indexOf(r.type) < 0) { continue; }
      var layerName = str(r.pairs, 8, "0");
      if (layerFilter && layerFilter.length && layerFilter.indexOf(layerName) < 0) { continue; }
      if (r.type === "VERTEX" || r.type === "SEQEND" || r.type === "ATTRIB") { continue; }
      if (r.type === "POLYLINE") {
        var verts = [];
        var j = i + 1;
        while (j < records.length && records[j].type === "VERTEX") {
          verts.push(records[j]);
          j++;
        }
        r.vertices = verts;
      }
      var before = features.length;
      convertRecord(r, ctx, 0).forEach(function (f) { features.push(f); });
      if (features.length > before) {
        meta.entityCounts[r.type] = (meta.entityCounts[r.type] || 0) + (features.length - before);
      }
    }

    var layerSet = {};
    features.forEach(function (f) { layerSet[f.properties["图层"]] = 1; });
    meta.layersUsed = Object.keys(layerSet);
    if (!features.length) { meta.warnings.push("没有解析出可显示的实体"); }
    var xf = buildTransform(opts, meta);
    applyTransform(features, xf, layers);
    return { type: "FeatureCollection", features: features, meta: meta };
  }

  function parseFile(file, opts) {
    var ab = file.arrayBuffer ? file.arrayBuffer() : (file.data || file.buffer);
    return Promise.resolve(ab).then(function (buffer) {
      var u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(toBuffer(buffer));
      var magic = "";
      for (var i = 0; i < Math.min(16, u8.length); i++) { magic += String.fromCharCode(u8[i]); }
      if (/AutoCAD Binary DXF/.test(magic)) {
        throw new Error("暂不支持二进制 DXF，请在 AutoCAD 中另存为 ASCII DXF (R12/R2000)");
      }
      return parseText(decodeDxf(u8), opts);
    });
  }

  function parseFiles(files, opts) {
    var list = Array.prototype.slice.call(files || []).filter(function (f) {
      return /\.dxf$/i.test(f.name || "");
    });
    if (!list.length) { return Promise.reject(new Error("没有找到 .dxf 文件")); }
    return parseFile(list[0], opts);
  }

  global.DxfReader = {
    parseFiles: parseFiles,
    parseFile: parseFile,
    parseText: parseText,
    buildTransform: buildTransform
  };
})(window);
