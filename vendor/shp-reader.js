/* 本地 Shapefile 解析器：SHP 几何 + DBF 属性 + PRJ 投影，输出 GeoJSON。
   零依赖，所有解析在浏览器本地完成，不发起任何网络请求。 */
(function (global) {
  "use strict";

  var LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  var LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  var DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var CLORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function decode(bytes, encoding) {
    var label = encoding || "utf-8";
    try { return new TextDecoder(label).decode(bytes); }
    catch (e) {
      try { return new TextDecoder("utf-8").decode(bytes); }
      catch (e2) { return String.fromCharCode.apply(null, bytes); }
    }
  }

  function toBuffer(data) {
    if (data instanceof ArrayBuffer) { return data; }
    if (!data) { throw new Error("空数据"); }
    if (data.buffer instanceof ArrayBuffer) {
      return data.buffer.slice(data.byteOffset || 0, (data.byteOffset || 0) + data.byteLength);
    }
    throw new Error("无法识别的二进制数据");
  }

  function looksLikeZip(ab) {
    if (!ab || ab.byteLength < 4) { return false; }
    var u = new Uint8Array(ab, 0, 4);
    return u[0] === 0x50 && u[1] === 0x4b && (u[2] === 0x03 || u[2] === 0x05 || u[2] === 0x07);
  }

  function inflateRaw(input) {
    var source = input instanceof Uint8Array ? input : new Uint8Array(input);
    var bitbuf = 0, bitcnt = 0, sp = 0;
    var out = new Uint8Array(Math.max(4096, source.length * 4));
    var op = 0;
    function getBits(need) {
      while (bitcnt < need) {
        if (sp >= source.length) { throw new Error("ZIP 数据流提前结束"); }
        bitbuf |= source[sp++] << bitcnt;
        bitcnt += 8;
      }
      var val = bitbuf & ((1 << need) - 1);
      bitbuf >>>= need;
      bitcnt -= need;
      return val;
    }
    function alignByte() { bitbuf = 0; bitcnt = 0; }
    function put(byte) {
      if (op >= out.length) {
        var bigger = new Uint8Array(out.length * 2);
        bigger.set(out);
        out = bigger;
      }
      out[op++] = byte;
    }
    function buildHuff(lens) {
      var max = 1;
      for (var i = 0; i < lens.length; i++) { if (lens[i] > max) { max = lens[i]; } }
      var count = new Int32Array(max + 1);
      for (var j = 0; j < lens.length; j++) { if (lens[j]) { count[lens[j]]++; } }
      count[0] = 0;
      var offs = new Int32Array(max + 1);
      for (var k = 1; k <= max; k++) { offs[k] = offs[k - 1] + count[k - 1]; }
      var syms = new Int32Array(lens.length);
      for (var m = 0; m < lens.length; m++) { if (lens[m]) { syms[offs[lens[m]]++] = m; } }
      return { count: count, syms: syms, max: max };
    }
    function decode(h) {
      var code = 0, first = 0, index = 0;
      for (var len = 1; len <= h.max; len++) {
        code |= getBits(1);
        var cnt = h.count[len];
        if (code - cnt < first) { return h.syms[index + (code - first)]; }
        index += cnt;
        first = (first + cnt) << 1;
        code <<= 1;
      }
      throw new Error("Huffman 解码失败");
    }
    var last, type;
    do {
      last = getBits(1);
      type = getBits(2);
      if (type === 0) {
        alignByte();
        var len = getBits(16);
        getBits(16);
        for (var s = 0; s < len; s++) { put(getBits(8)); }
      } else if (type === 1 || type === 2) {
        var lit, dist;
        if (type === 1) {
          var ll = new Uint8Array(288);
          for (var a = 0; a < 144; a++) { ll[a] = 8; }
          for (var b = 144; b < 256; b++) { ll[b] = 9; }
          for (var c = 256; c < 280; c++) { ll[c] = 7; }
          for (var d = 280; d < 288; d++) { ll[d] = 8; }
          lit = buildHuff(ll);
          dist = buildHuff(fillArray(new Uint8Array(32), 5));
        } else {
          var nlen = getBits(5) + 257;
          var ndist = getBits(5) + 1;
          var ncode = getBits(4) + 4;
          var clens = new Uint8Array(19);
          for (var e = 0; e < ncode; e++) { clens[CLORDER[e]] = getBits(3); }
          var clen = buildHuff(clens);
          var lens = new Uint8Array(nlen + ndist);
          var i = 0;
          while (i < lens.length) {
            var sym = decode(clen);
            if (sym < 16) { lens[i++] = sym; }
            else if (sym === 16) {
              var r16 = 3 + getBits(2);
              var v16 = i > 0 ? lens[i - 1] : 0;
              for (var q = 0; q < r16; q++) { lens[i++] = v16; }
            } else if (sym === 17) {
              var r17 = 3 + getBits(3);
              for (var q2 = 0; q2 < r17; q2++) { lens[i++] = 0; }
            } else {
              var r18 = 11 + getBits(7);
              for (var q3 = 0; q3 < r18; q3++) { lens[i++] = 0; }
            }
          }
          lit = buildHuff(lens.subarray(0, nlen));
          dist = buildHuff(lens.subarray(nlen));
        }
        for (;;) {
          var s2 = decode(lit);
          if (s2 < 256) { put(s2); }
          else if (s2 === 256) { break; }
          else {
            var li = s2 - 257;
            if (li >= LBASE.length) { throw new Error("ZIP 长度码越界"); }
            var length = LBASE[li] + getBits(LEXT[li]);
            var ds = decode(dist);
            if (ds >= DBASE.length) { throw new Error("ZIP 距离码越界"); }
            var distance = DBASE[ds] + getBits(DEXT[ds]);
            if (distance > op) { throw new Error("ZIP 距离越界"); }
            for (var z = 0; z < length; z++) { put(out[op - distance]); }
          }
        }
      } else {
        throw new Error("不支持的 ZIP 压缩块类型 " + type);
      }
    } while (!last);
    return out.subarray(0, op);
  }

  function fillArray(arr, v) {
    for (var i = 0; i < arr.length; i++) { arr[i] = v; }
    return arr;
  }

  function unzip(data) {
    var ab = toBuffer(data);
    var dv = new DataView(ab);
    var u8 = new Uint8Array(ab);
    var eocd = -1;
    var from = Math.max(0, u8.length - 65557);
    for (var i = u8.length - 22; i >= from; i--) {
      if (i + 4 <= u8.length && dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) { throw new Error("ZIP 结构无效：找不到结束记录"); }
    var total = dv.getUint16(eocd + 10, true);
    var p = dv.getUint32(eocd + 16, true);
    var entries = [];
    for (var n = 0; n < total; n++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) { break; }
      var flags = dv.getUint16(p + 8, true);
      var method = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var commentLen = dv.getUint16(p + 32, true);
      var localOff = dv.getUint32(p + 42, true);
      var name = decode(u8.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) ? "utf-8" : "gb18030");
      name = name.replace(/\\/g, "/").replace(/^\/+/, "");
      if (dv.getUint32(localOff, true) !== 0x04034b50) { throw new Error("ZIP 本地头损坏：" + name); }
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      var comp = u8.subarray(dataStart, dataStart + compSize);
      var data;
      if (method === 0) { data = comp; }
      else if (method === 8) { data = inflateRaw(comp); }
      else { throw new Error("ZIP 压缩方式 " + method + " 暂不支持：" + name); }
      if (name && name.slice(-1) !== "/") {
        entries.push({ name: name.split("/").pop(), path: name, data: data });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function signedArea(ring) {
    var s = 0;
    for (var i = 0; i < ring.length - 1; i++) {
      s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    return s / 2;
  }

  function closeRing(ring) {
    if (ring.length > 1) {
      var a = ring[0], b = ring[ring.length - 1];
      if (a[0] !== b[0] || a[1] !== b[1]) { ring.push([a[0], a[1]]); }
    }
    return ring;
  }

  function buildPolygon(parts) {
    var polys = [];
    parts.forEach(function (raw) {
      var ring = closeRing(raw.slice());
      var clockwise = signedArea(ring) < 0;
      ring.reverse();
      if (clockwise || polys.length === 0) { polys.push([ring]); }
      else { polys[polys.length - 1].push(ring); }
    });
    if (polys.length === 1) { return { type: "Polygon", coordinates: polys[0] }; }
    return { type: "MultiPolygon", coordinates: polys };
  }

  function buildGeometry(st, parts, points, isMultiPoint) {
    if (isMultiPoint) {
      if (points.length === 1) { return { type: "Point", coordinates: points[0] }; }
      return { type: "MultiPoint", coordinates: points };
    }
    var groups = parts.map(function (start, i) {
      var end = (i + 1 < parts.length) ? parts[i + 1] : points.length;
      return points.slice(start, end);
    }).filter(function (g) { return g.length > 0; });
    if (st === 5 || st === 15 || st === 25 || st === 31) {
      return groups.length ? buildPolygon(groups) : null;
    }
    if (!groups.length) { return null; }
    if (groups.length === 1) { return { type: "LineString", coordinates: groups[0] }; }
    return { type: "MultiLineString", coordinates: groups };
  }

  function parseShp(data) {
    var ab = toBuffer(data);
    var dv = new DataView(ab);
    if (ab.byteLength < 100 || dv.getUint32(0, false) !== 9994) {
      throw new Error("不是有效的 SHP 文件（文件头校验失败）");
    }
    var features = [];
    var off = 100;
    while (off + 8 <= ab.byteLength) {
      var recNum = dv.getInt32(off, false);
      var contentLen = dv.getInt32(off + 4, false) * 2;
      var cs = off + 8;
      if (contentLen <= 0 || cs + contentLen > ab.byteLength) { break; }
      var st = dv.getInt32(cs, true);
      var geometry = null;
      if (st === 1 || st === 11 || st === 21) {
        var x = dv.getFloat64(cs + 4, true);
        var y = dv.getFloat64(cs + 12, true);
        geometry = st === 11
          ? { type: "Point", coordinates: [x, y, dv.getFloat64(cs + 20, true)] }
          : { type: "Point", coordinates: [x, y] };
      } else if (st === 3 || st === 5 || st === 8 || st === 13 || st === 15 || st === 18 || st === 23 || st === 25 || st === 28 || st === 31) {
        var base = cs;
        var isMP = (st === 8 || st === 18 || st === 28);
        var numParts = isMP ? 1 : dv.getInt32(base + 36, true);
        var numPoints = isMP ? dv.getInt32(base + 36, true) : dv.getInt32(base + 40, true);
        if (numPoints < 0 || numPoints > 5000000) { throw new Error("SHP 记录点数异常：" + numPoints); }
        var partsOffset = isMP ? null : base + 44;
        var pointsOffset = isMP ? base + 40 : base + 44 + numParts * 4;
        var parts = [];
        if (partsOffset !== null) {
          for (var pi = 0; pi < numParts; pi++) { parts.push(dv.getInt32(partsOffset + pi * 4, true)); }
        } else { parts.push(0); }
        var points = [];
        for (var qi = 0; qi < numPoints; qi++) {
          var pp = pointsOffset + qi * 16;
          points.push([dv.getFloat64(pp, true), dv.getFloat64(pp + 8, true)]);
        }
        geometry = buildGeometry(st, parts, points, isMP);
      }
      if (geometry) {
        features.push({ type: "Feature", id: "shp_" + recNum, properties: {}, geometry: geometry });
      }
      off = cs + contentLen;
    }
    return { features: features, shapeType: dv.getInt32(32, true) };
  }

  function detectEncoding(explicit, ldid, cpg) {
    if (explicit && explicit !== "auto") { return explicit; }
    if (cpg) {
      var c = cpg.trim().toLowerCase().replace(/[-_]/g, "");
      if (/65001|utf8/.test(c)) { return "utf-8"; }
      if (/gb2312|gbk|936/.test(c)) { return "gb18030"; }
      if (/big5|950/.test(c)) { return "big5"; }
    }
    if (ldid === 0xC8) { return "utf-8"; }
    if (ldid === 0x64) { return "big5"; }
    if (ldid === 0x01 || ldid === 0x00) { return "gb18030"; }
    if (ldid === 0x57) { return "gb18030"; }
    return "gb18030";
  }

  function parseDbf(data, encoding) {
    var ab = toBuffer(data);
    var dv = new DataView(ab);
    var u8 = new Uint8Array(ab);
    if (u8.length < 32) { throw new Error("DBF 文件过短"); }
    var numRecords = dv.getUint32(4, true);
    var headerLen = dv.getUint16(8, true);
    var recordLen = dv.getUint16(10, true);
    var ldid = u8[29];
    var enc = detectEncoding(encoding, ldid, null);
    var names = decode(u8.subarray(0, 11), "latin1");
    var fields = [];
    var p = 32;
    var seen = {};
    while (p + 32 <= Math.min(headerLen, u8.length) && u8[p] !== 0x0D) {
      var rawName = decode(u8.subarray(p, p + 11), enc).replace(/\0+$/, "").trim();
      var type = String.fromCharCode(u8[p + 11]);
      var length = u8[p + 16];
      var name = rawName || ("FIELD_" + fields.length);
      if (seen[name]) { seen[name]++; name = name + "_" + seen[name]; }
      else { seen[name] = 1; }
      fields.push({ name: name, type: type, length: length });
      p += 32;
    }
    var decoder = new TextDecoder(enc);
    var rows = [];
    for (var r = 0; r < numRecords; r++) {
      var rs = headerLen + r * recordLen;
      if (rs + recordLen > u8.length) { break; }
      if (u8[rs] === 0x2A) { continue; }
      var row = {};
      var q = rs + 1;
      fields.forEach(function (f) {
        var raw = u8.subarray(q, q + f.length);
        q += f.length;
        var s = decoder.decode(raw).trim();
        if (f.type === "N" || f.type === "F" || f.type === "I" || f.type === "B" || f.type === "O") {
          if (s !== "" && isFinite(Number(s))) { s = Number(s); }
        } else if (f.type === "D") {
          if (/^\d{8}$/.test(s)) { s = s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8); }
        } else if (f.type === "L") {
          if (/^[YyTt]$/.test(s)) { s = true; }
          else if (/^[NnFf]$/.test(s)) { s = false; }
        }
        row[f.name] = s;
      });
      rows.push(row);
    }
    return { rows: rows, fields: fields, encoding: enc };
  }

  function parsePrj(wkt) {
    var info = { epsg: null, datum: "", projection: "", params: {}, a: 6378137, rf: 298.257223563, unit: 1, geographic: true };
    if (!wkt) { return info; }
    var m = wkt.match(/AUTHORITY\s*\[\s*["']EPSG["']\s*,\s*["']?(\d+)/i);
    if (m) { info.epsg = parseInt(m[1], 10); }
    m = wkt.match(/DATUM\s*\[\s*["']([^"']+)/i);
    if (m) { info.datum = m[1]; }
    m = wkt.match(/SPHEROID\s*\[\s*["'][^"']*["']\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i);
    if (m) { info.a = parseFloat(m[1]); info.rf = parseFloat(m[2]); }
    m = wkt.match(/PROJECTION\s*\[\s*["']([^"']+)/i);
    if (m) {
      info.projection = m[1];
      info.geographic = false;
      var pi = wkt.search(/PROJECTION\s*\[/i);
      var tail = wkt.slice(pi);
      var re = /PARAMETER\s*\[\s*["']([^"']+)["']\s*,\s*(-?[0-9.eE+-]+)/gi;
      var mm;
      while ((mm = re.exec(tail))) { info.params[mm[1].toLowerCase()] = parseFloat(mm[2]); }
      m = tail.match(/UNIT\s*\[\s*["'][^"']*["']\s*,\s*([0-9.eE+-]+)/i);
      if (m) { info.unit = parseFloat(m[1]); }
    }
    return info;
  }

  function datumCode(prj) {
    var d = (prj.datum || "") + " " + (prj.epsg || "");
    if (/WGS[_ ]?1984|WGS84|4326|3857|900913/i.test(d)) { return "wgs84"; }
    if (/CGCS[_ ]?2000|China[_ ]?2000|4490/i.test(d)) { return "cgcs2000"; }
    if (/Beijing[_ ]?1954|Beijing54/i.test(d)) { return "beijing54"; }
    if (/Xian[_ ]?1980|Xian80/i.test(d)) { return "xian80"; }
    return "other";
  }

  function mercatorInverse(x, y) {
    var R = 6378137;
    return [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
  }

  function tmInverse(E, N, prj, opt) {
    var a = prj.a || 6378137;
    var rf = prj.rf || 298.257223563;
    var f = 1 / rf;
    var e2 = f * (2 - f), e4 = e2 * e2, e6 = e4 * e2;
    var ep2 = e2 / (1 - e2);
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var k0 = opt.scale || prj.params.scale_factor || 1;
    var E0 = prj.params.false_easting !== undefined ? prj.params.false_easting : 0;
    var N0 = prj.params.false_northing !== undefined ? prj.params.false_northing : 0;
    var lon0 = opt.centralMeridian !== null && opt.centralMeridian !== undefined
      ? opt.centralMeridian
      : (prj.params.central_meridian || 0);
    var x = E, y = N;
    if (opt.stripZone && Math.abs(x) > 10000000) {
      var band = Math.floor(x / 1000000);
      x = x - band * 1000000;
      if (!lon0 && opt.zoneWidth === 3) { lon0 = band * 3; }
      else if (!lon0) { lon0 = band * 6 - 3; }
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

  function datumTransform(lon, lat, dp) {
    if (!dp) { return [lon, lat]; }
    var dx = dp.dx || 0, dy = dp.dy || 0, dz = dp.dz || 0;
    var rx = (dp.rx || 0) * Math.PI / 648000;
    var ry = (dp.ry || 0) * Math.PI / 648000;
    var rz = (dp.rz || 0) * Math.PI / 648000;
    var s = (dp.s || 0) / 1000000;
    if (!dx && !dy && !dz && !rx && !ry && !rz && !s) { return [lon, lat]; }
    var sa = dp.sa || 6378245;
    var srf = dp.srf || 298.3;
    var sf = 1 / srf, se2 = sf * (2 - sf);
    var B = lat * Math.PI / 180, L = lon * Math.PI / 180;
    var sN = sa / Math.sqrt(1 - se2 * Math.sin(B) * Math.sin(B));
    var sX = sN * Math.cos(B) * Math.cos(L);
    var sY = sN * Math.cos(B) * Math.sin(L);
    var sZ = sN * (1 - se2) * Math.sin(B);
    var X = dx + (1 + s) * sX - rz * sY + ry * sZ;
    var Y = dy + rz * sX + (1 + s) * sY - rx * sZ;
    var Z = dz - ry * sX + rx * sY + (1 + s) * sZ;
    var a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f);
    var Bl = Math.atan2(Z, Math.sqrt(X * X + Y * Y) * (1 - e2));
    for (var i = 0; i < 6; i++) {
      var N = a / Math.sqrt(1 - e2 * Math.sin(Bl) * Math.sin(Bl));
      Bl = Math.atan2(Z + N * e2 * Math.sin(Bl), Math.sqrt(X * X + Y * Y));
    }
    return [Math.atan2(Y, X) * 180 / Math.PI, Bl * 180 / Math.PI];
  }

  function crsOptions(opt) { return opt || {}; }

  function buildConverter(prj, opt) {
    opt = crsOptions(opt);
    var mode = opt.crsMode || "auto";
    var proj = (prj.projection || "").toLowerCase();
    var datum = datumCode(prj);
    var warnings = [];
    var kind;
    if (mode === "raw" || mode === "wgs84") { kind = "raw"; }
    else if (mode === "mercator") { kind = "mercator"; }
    else if (mode === "tm") { kind = "tm"; }
    else if (prj.geographic || !proj || /longitude|latitude|geographic/.test(proj)) { kind = "raw"; }
    else if (/mercator/.test(proj)) { kind = "mercator"; }
    else if (/transverse|gauss|tm/.test(proj)) { kind = "tm"; }
    else { kind = "raw"; warnings.push("投影 " + (prj.projection || "未知") + " 无法自动反算，已按经纬度原样处理"); }
    if (kind === "raw" && mode === "auto" && datum === "other") {
      warnings.push("坐标系未识别，请确认数据实际为 WGS84 经纬度");
    }
    if (kind === "tm" && !opt.centralMeridian && !prj.params.central_meridian) {
      warnings.push("PRJ 缺少中央经线，尝试按坐标带号推断；如结果偏移请在设置中指定");
    }
    if (datum !== "wgs84" && datum !== "cgcs2000" && kind !== "raw") {
      warnings.push("基准面为 " + prj.datum + "，如需精确转换为 WGS84 请在高级设置填写三/七参数");
    }
    return {
      kind: kind,
      datum: datum,
      warnings: warnings,
      convert: function (point) {
        var out = point.slice();
        if (kind === "mercator") { out = mercatorInverse(point[0], point[1]); }
        else if (kind === "tm") { out = tmInverse(point[0], point[1], prj, opt); }
        if (kind !== "raw" && datum !== "wgs84" && datum !== "cgcs2000") {
          var d2 = datumTransform(out[0], out[1], opt.datumParams);
          out[0] = d2[0]; out[1] = d2[1];
        }
        return out;
      }
    };
  }

  function walkCoords(coords, fn) {
    if (!Array.isArray(coords) || !coords.length) { return coords; }
    if (typeof coords[0] === "number") { return fn(coords); }
    return coords.map(function (c) { return walkCoords(c, fn); });
  }

  function applyConverter(features, converter) {
    if (!converter || converter.kind === "raw") { return; }
    var conv = converter.convert;
    features.forEach(function (f) {
      if (!f.geometry) { return; }
      var g = f.geometry;
      if (g.type === "GeometryCollection") {
        g.geometries.forEach(function (sub) { sub.coordinates = walkCoords(sub.coordinates, conv); });
      } else {
        g.coordinates = walkCoords(g.coordinates, conv);
      }
    });
  }

  function collectEntries(files) {
    var result = [];
    var list = Array.prototype.slice.call(files || []);
    return Promise.resolve().then(function () {
      return list.reduce(function (chain, f) {
        return chain.then(function () {
          var ab = f.arrayBuffer ? f.arrayBuffer() : (f.data || f.buffer);
          return Promise.resolve(ab).then(function (buffer) {
            var name = f.name || f.path || "unknown";
            if (/\.zip$/i.test(name) || looksLikeZip(buffer)) {
              unzip(buffer).forEach(function (e) { result.push(e); });
            } else {
              result.push({ name: name, path: name, data: new Uint8Array(buffer) });
            }
          });
        });
      }, Promise.resolve());
    }).then(function () { return result; });
  }

  function groupShapefiles(entries) {
    var groups = {};
    entries.forEach(function (e) {
      var ext = (e.name.match(/\.([^.]+)$/) || [])[1];
      if (!ext) { return; }
      ext = ext.toLowerCase();
      if (["shp", "dbf", "prj", "cpg", "shx"].indexOf(ext) < 0) { return; }
      var base = e.name.slice(0, e.name.length - ext.length - 1).toLowerCase();
      groups[base] = groups[base] || {};
      groups[base][ext] = e.data;
    });
    return groups;
  }

  function parseGroup(files, opt) {
    var prjText = files.prj ? decode(files.prj, "utf-8") : "";
    if (files.prj) {
      var alt = decode(files.prj, "gb18030");
      if (alt.indexOf("GEOGCS") >= 0 || alt.indexOf("PROJCS") >= 0) { prjText = alt; }
    }
    var cpg = files.cpg ? decode(files.cpg, "utf-8") : null;
    var dbf = files.dbf ? parseDbf(files.dbf, opt.encoding || "auto") : null;
    var shp = parseShp(files.shp);
    var prj = parsePrj(prjText);
    var converter = buildConverter(prj, opt);
    applyConverter(shp.features, converter);
    if (dbf) {
      shp.features.forEach(function (f, i) {
        if (dbf.rows[i]) { f.properties = dbf.rows[i]; }
      });
    }
    var name = prj.projection || (prj.geographic ? "Geographic/WGS84" : "未知投影");
    return {
      type: "FeatureCollection",
      features: shp.features,
      meta: {
        count: shp.features.length,
        shapeType: shp.shapeType,
        fields: dbf ? dbf.fields.map(function (f) { return f.name; }) : [],
        encoding: dbf ? dbf.encoding : null,
        prj: prjText,
        crs: name,
        datum: converter.datum,
        transform: converter.kind,
        epsg: prj.epsg,
        warnings: converter.warnings
      }
    };
  }

  function parseFiles(files, opt) {
    return collectEntries(files).then(function (entries) {
      var groups = groupShapefiles(entries);
      var keys = Object.keys(groups).filter(function (k) { return groups[k].shp; });
      if (!keys.length) { throw new Error("没有找到 .shp 文件"); }
      var results = keys.map(function (k) { return parseGroup(groups[k], opt || {}); });
      var features = [];
      results.forEach(function (r) { features = features.concat(r.features); });
      return {
        type: "FeatureCollection",
        features: features,
        meta: results.length === 1
          ? results[0].meta
          : { count: features.length, layers: results.map(function (r) { return r.meta; }) }
      };
    });
  }

  global.ShpReader = {
    parseFiles: parseFiles,
    unzip: function (ab) { return Promise.resolve(unzip(ab)); },
    parseShp: parseShp,
    parseDbf: parseDbf,
    parsePrj: parsePrj,
    buildConverter: buildConverter
  };
})(window);
