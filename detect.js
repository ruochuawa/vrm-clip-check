// 角色无关的穿模检测。读当前 VRM 的人形骨骼、弹簧骨和蒙皮权重，自动分成腿、身体、手、头、裙子、头发等，再量网格互相穿过。
(() => {
  const HUMANOID = {
    legs: ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'],
    body: ['hips', 'spine', 'chest', 'upperChest', 'neck'],
    head: ['head', 'leftEye', 'rightEye', 'jaw'],
    hands: [
      'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
      'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
      'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
      'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
      'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
      'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
      'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
      'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
      'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
      'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
      'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
      'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
    ],
  };
  const PART_LABEL = {
    legs: '腿', body: '身体', head: '头', hands: '手',
    skirt: '裙子', hair: '头发', sleeve: '袖子', ribbon: '飘带', tassel: '流苏',
    otherCloth: '未命名布料',
  };
  const CLOTH = ['skirt', 'hair', 'sleeve', 'ribbon', 'tassel', 'otherCloth'];
  const BODY = ['legs', 'body', 'head', 'hands'];
  const PAIRS = [
    ['skirt', 'legs'], ['skirt', 'body'], ['skirt', 'hands'],
    ['hair', 'head'], ['hair', 'body'], ['hair', 'hands'],
    ['sleeve', 'body'], ['sleeve', 'hands'], ['sleeve', 'legs'],
    ['ribbon', 'skirt'], ['ribbon', 'legs'], ['ribbon', 'body'], ['ribbon', 'hands'],
    ['tassel', 'skirt'], ['tassel', 'legs'], ['tassel', 'body'],
    ['otherCloth', 'legs'], ['otherCloth', 'body'], ['otherCloth', 'hands'],
  ];
  const DEPTH_MIN = 0.002;
  const HAIR_HEAD_MIN = 0.02; // 头发贴着头皮很常见，深过 2 厘米才算穿进头

  const debug = () => window.__clipHost || window.__ruochuDebug;
  const T = () => debug().THREE;

  function guessCloth(name) {
    if (!name) return null;
    if (/胸|乳|breast|bust|mune/i.test(name)) return 'body';
    if (/呆毛|アホ毛|ahoge/i.test(name)) return 'hair';
    if (/裙|スカート|裾|skirt|dress|^Q_/i.test(name)) return 'skirt';
    if (/袖|sleeve/i.test(name)) return 'sleeve';
    if (/发|髮|髪|辫|刘海|劉海|側髪|長髮|後髪|後髮|hair|mituami/i.test(name)) return 'hair';
    if (/流苏|坠|穗|耳环|耳環|tassel|earring/i.test(name)) return 'tassel';
    if (/飘|带|帯|リボン|纱|披|ribbon|veil|scarf|cape|coat/i.test(name)) return 'ribbon';
    return null;
  }

  function guessMaterial(name) {
    if (!name) return null;
    if (/睫|眉|lash|brow|白目|目|eye|口|齿|舌|face|顔|脸|颜/i.test(name)) return 'head';
    if (/身体|肌|body|skin/i.test(name)) return 'body';
    if (/鞋|靴|shoe|boot/i.test(name)) return 'legs';
    if (/裤|pants|shorts/i.test(name)) return 'legs';
    if (/^衣\d*$|^衣$/.test(name)) return 'skirt';
    return guessCloth(name);
  }

  function isOutlineMesh(mesh) {
    if (/outline/i.test(mesh.name || '')) return true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    return mats.length > 0 && mats.every((m) => m && (m.isOutline || /outline/i.test(m.name || '')));
  }

  function materialName(mesh) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const m = mats.find((x) => x && !x.isOutline) || mats[0];
    return (m?.name || mesh.name || '').replace(/ \(Instance\)$/, '');
  }

  function buildMaps(vrm) {
    const humanoidPart = new Map();
    const humanoidNames = {};
    for (const [part, names] of Object.entries(HUMANOID)) {
      humanoidNames[part] = [];
      for (const name of names) {
        const node = vrm.humanoid?.getRawBoneNode(name);
        if (!node) continue;
        humanoidPart.set(node, part);
        humanoidNames[part].push(node.name);
      }
    }
    const springPart = new Map();
    const unlabeled = [];
    const joints = vrm.springBoneManager ? Array.from(vrm.springBoneManager.joints) : [];
    const hips = vrm.humanoid?.getRawBoneNode('hips');
    const head = vrm.humanoid?.getRawBoneNode('head');
    const neck = vrm.humanoid?.getRawBoneNode('neck');
    const attachKind = (bone) => {
      let b = bone.parent;
      while (b) {
        if (b === head || b === neck) return 'head';
        if (b === hips) return 'hips';
        if (humanoidPart.has(b)) return humanoidPart.get(b);
        b = b.parent;
      }
      return null;
    };
    for (const joint of joints) {
      const bone = joint.bone;
      const attach = attachKind(bone);
      const named = guessCloth(bone.name);
      let part = null;
      if (named === 'body') part = 'body';
      else if (attach === 'head') part = named === 'tassel' || named === 'ribbon' ? named : 'hair';
      else if (attach === 'hips' || attach === 'legs') part = 'skirt';
      else if (attach === 'hands') part = 'sleeve';
      else if (attach === 'body') part = named === 'skirt' ? 'skirt' : (named === 'tassel' ? 'tassel' : 'ribbon');
      else if (named && named !== 'body') part = named;
      if (!part) {
        let p = bone.parent;
        while (p && !part) {
          part = springPart.get(p.name) || null;
          p = p.parent;
        }
      }
      if (!part) {
        part = 'otherCloth';
        unlabeled.push(bone.name);
      }
      springPart.set(bone.name, part);
      if (joint.child) springPart.set(joint.child.name, part);
    }
    return { humanoidPart, humanoidNames, springPart, unlabeled: [...new Set(unlabeled)] };
  }

  function bonePart(bone, maps) {
    let b = bone;
    while (b) {
      if (maps.humanoidPart.has(b)) return maps.humanoidPart.get(b);
      if (maps.springPart.has(b.name)) return maps.springPart.get(b.name);
      const guessed = guessCloth(b.name);
      if (guessed) return guessed;
      b = b.parent;
    }
    return null;
  }

  function dominantBone(mesh, i) {
    const g = mesh.geometry.attributes;
    let best = 0;
    for (let k = 1; k < 4; k++) {
      if (g.skinWeight.getComponent(i, k) > g.skinWeight.getComponent(i, best)) best = k;
    }
    return mesh.skeleton.bones[g.skinIndex.getComponent(i, best)];
  }

  function clothInfluence(mesh, i, maps) {
    const g = mesh.geometry.attributes;
    const acc = {};
    for (let k = 0; k < 4; k++) {
      const w = g.skinWeight.getComponent(i, k);
      if (w < 0.05) continue;
      const bone = mesh.skeleton.bones[g.skinIndex.getComponent(i, k)];
      const part = bonePart(bone, maps);
      if (part && CLOTH.includes(part)) acc[part] = (acc[part] || 0) + w;
    }
    let best = null, bestW = 0;
    for (const [part, w] of Object.entries(acc)) if (w > bestW) { bestW = w; best = part; }
    return { part: best, weight: bestW };
  }

  function classifyVert(mesh, i, mat, maps) {
    const matPart = guessMaterial(mat);
    const bone = dominantBone(mesh, i);
    const bp = bonePart(bone, maps);
    const cloth = clothInfluence(mesh, i, maps);
    if (cloth.weight >= 0.18) return cloth.part;
    if (matPart === 'hair') return 'hair';
    if (matPart === 'legs' && /裤|pants|shorts/i.test(mat)) return 'legs';
    if (matPart === 'skirt' || /dress|cloth|衣装|衣服|^衣\d*$|服/i.test(mat)) {
      if (cloth.part === 'sleeve' || bp === 'sleeve') return 'sleeve';
      return 'skirt';
    }
    if (bp) return bp;
    return matPart || 'unknown';
  }

  function mergeMesh(mesh, keepTri) {
    const pos = mesh.geometry.attributes.position;
    const key = (i) => [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => v.toFixed(5)).join();
    const map = new Map();
    const ids = [];
    const tri = [];
    const remap = (i) => {
      const q = key(i);
      if (!map.has(q)) {
        map.set(q, ids.length);
        ids.push(i);
      }
      return map.get(q);
    };
    for (let k = 0; k < keepTri.length; k += 3) tri.push(remap(keepTri[k]), remap(keepTri[k + 1]), remap(keepTri[k + 2]));
    const seen = new Set();
    const edge = [];
    for (let k = 0; k < tri.length; k += 3) {
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
        const p = tri[k + a], q = tri[k + b];
        const e = p < q ? p + '_' + q : q + '_' + p;
        if (seen.has(e)) continue;
        seen.add(e);
        edge.push(p, q);
      }
    }
    return { mesh, ids, tri, edge, P: new Float64Array(ids.length * 3) };
  }

  function skin(group) {
    const v = skin._v || (skin._v = new (T()).Vector3());
    group.mesh.skeleton.update();
    group.mesh.updateWorldMatrix(true, false);
    for (let i = 0; i < group.ids.length; i++) {
      group.mesh.getVertexPosition(group.ids[i], v);
      v.applyMatrix4(group.mesh.matrixWorld);
      group.P[i * 3] = v.x;
      group.P[i * 3 + 1] = v.y;
      group.P[i * 3 + 2] = v.z;
    }
  }

  function combinePart(groups) {
    let nv = 0, nt = 0, ne = 0;
    for (const g of groups) {
      nv += g.ids.length;
      nt += g.tri.length;
      ne += g.edge.length;
    }
    const P = new Float64Array(nv * 3);
    const tri = new Int32Array(nt);
    const edge = new Int32Array(ne);
    let vo = 0, to = 0, eo = 0;
    for (const g of groups) {
      P.set(g.P, vo * 3);
      for (let i = 0; i < g.tri.length; i++) tri[to++] = g.tri[i] + vo;
      for (let i = 0; i < g.edge.length; i++) edge[eo++] = g.edge[i] + vo;
      vo += g.ids.length;
    }
    return { P, tri, edge, bvh: null };
  }

  function triBounds(P, tri, ti, out) {
    const a = tri[ti * 3] * 3, b = tri[ti * 3 + 1] * 3, c = tri[ti * 3 + 2] * 3;
    out[0] = Math.min(P[a], P[b], P[c]);
    out[1] = Math.min(P[a + 1], P[b + 1], P[c]);
    out[2] = Math.min(P[a + 2], P[b + 2], P[c]);
    out[3] = Math.max(P[a], P[b], P[c]);
    out[4] = Math.max(P[a + 1], P[b + 1], P[c]);
    out[5] = Math.max(P[a + 2], P[b + 2], P[c]);
  }

  function buildBVH(buf) {
    const P = buf.P, tri = buf.tri, n = tri.length / 3;
    const boxes = new Float64Array(n * 6);
    const cents = new Float64Array(n * 3);
    const ids = new Int32Array(n);
    const tmp = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      ids[i] = i;
      triBounds(P, tri, i, tmp);
      boxes.set(tmp, i * 6);
      cents[i * 3] = (tmp[0] + tmp[3]) * 0.5;
      cents[i * 3 + 1] = (tmp[1] + tmp[4]) * 0.5;
      cents[i * 3 + 2] = (tmp[2] + tmp[5]) * 0.5;
    }
    const nodes = [];
    function boundsOf(start, count, out) {
      out[0] = out[1] = out[2] = 1e9;
      out[3] = out[4] = out[5] = -1e9;
      for (let i = 0; i < count; i++) {
        const b = ids[start + i] * 6;
        out[0] = Math.min(out[0], boxes[b]);
        out[1] = Math.min(out[1], boxes[b + 1]);
        out[2] = Math.min(out[2], boxes[b + 2]);
        out[3] = Math.max(out[3], boxes[b + 3]);
        out[4] = Math.max(out[4], boxes[b + 4]);
        out[5] = Math.max(out[5], boxes[b + 5]);
      }
    }
    function build(start, count) {
      const node = { start, count, left: -1, right: -1, bounds: new Float64Array(6) };
      const idx = nodes.length;
      nodes.push(node);
      boundsOf(start, count, node.bounds);
      if (count <= 8) return idx;
      const ext = [node.bounds[3] - node.bounds[0], node.bounds[4] - node.bounds[1], node.bounds[5] - node.bounds[2]];
      const axis = ext[1] > ext[0] ? (ext[2] > ext[1] ? 2 : 1) : (ext[2] > ext[0] ? 2 : 0);
      const slice = Array.from(ids.subarray(start, start + count));
      slice.sort((a, b) => cents[a * 3 + axis] - cents[b * 3 + axis]);
      ids.set(slice, start);
      const mid = count >> 1;
      node.left = build(start, mid);
      node.right = build(start + mid, count - mid);
      node.count = 0;
      return idx;
    }
    if (n) build(0, n);
    buf.bvh = { nodes, ids, boxes };
    return buf.bvh;
  }

  function hitBox(a, minx, miny, minz, maxx, maxy, maxz) {
    return !(maxx < a[0] || minx > a[3] || maxy < a[1] || miny > a[4] || maxz < a[2] || minz > a[5]);
  }

  function cross(A, B, depthMin) {
    if (!B.bvh) buildBVH(B);
    const P = A.P, Q = B.P, t = B.tri;
    const { nodes, ids, boxes } = B.bvh;
    const hit = new Set();
    let depth = 0;
    const stack = [];
    for (let e = 0; e < A.edge.length; e += 2) {
      const p = A.edge[e] * 3, q = A.edge[e + 1] * 3;
      const minx = Math.min(P[p], P[q]), miny = Math.min(P[p + 1], P[q + 1]), minz = Math.min(P[p + 2], P[q + 2]);
      const maxx = Math.max(P[p], P[q]), maxy = Math.max(P[p + 1], P[q + 1]), maxz = Math.max(P[p + 2], P[q + 2]);
      stack.length = 0;
      stack.push(0);
      while (stack.length) {
        const node = nodes[stack.pop()];
        if (!node || !hitBox(node.bounds, minx, miny, minz, maxx, maxy, maxz)) continue;
        if (node.left >= 0) {
          stack.push(node.left, node.right);
          continue;
        }
        for (let i = 0; i < node.count; i++) {
          const ti = ids[node.start + i];
          const b = ti * 6;
          if (maxx < boxes[b] || minx > boxes[b + 3] || maxy < boxes[b + 1] || miny > boxes[b + 4] || maxz < boxes[b + 2] || minz > boxes[b + 5]) continue;
          const ia = t[ti * 3] * 3, ib = t[ti * 3 + 1] * 3, ic = t[ti * 3 + 2] * 3;
          const ax = Q[ia], ay = Q[ia + 1], az = Q[ia + 2];
          const ux = Q[ib] - ax, uy = Q[ib + 1] - ay, uz = Q[ib + 2] - az;
          const wx = Q[ic] - ax, wy = Q[ic + 1] - ay, wz = Q[ic + 2] - az;
          const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
          const nn = nx * nx + ny * ny + nz * nz;
          if (nn < 1e-14) continue;
          const px = P[p] - ax, py = P[p + 1] - ay, pz = P[p + 2] - az;
          const qx = P[q] - ax, qy = P[q + 1] - ay, qz = P[q + 2] - az;
          const dp = px * nx + py * ny + pz * nz, dq = qx * nx + qy * ny + qz * nz;
          if (dp * dq >= 0) continue;
          const s = dp / (dp - dq);
          const xh = px + (qx - px) * s, yh = py + (qy - py) * s, zh = pz + (qz - pz) * s;
          const d00 = ux * ux + uy * uy + uz * uz, d01 = ux * wx + uy * wy + uz * wz, d11 = wx * wx + wy * wy + wz * wz;
          const d20 = xh * ux + yh * uy + zh * uz, d21 = xh * wx + yh * wy + zh * wz;
          const den = d00 * d11 - d01 * d01;
          if (Math.abs(den) < 1e-18) continue;
          const b1 = (d11 * d20 - d01 * d21) / den, b2 = (d00 * d21 - d01 * d20) / den;
          if (b1 < 0 || b2 < 0 || b1 + b2 > 1) continue;
          const d = Math.min(Math.abs(dp), Math.abs(dq)) / Math.sqrt(nn);
          if (d < depthMin) continue;
          hit.add(e);
          if (d > depth) depth = d;
        }
      }
    }
    return [hit.size, depth];
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const a = values.slice().sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))];
  }

  function distBox(px, py, pz, b) {
    const dx = px < b[0] ? b[0] - px : px > b[3] ? px - b[3] : 0;
    const dy = py < b[1] ? b[1] - py : py > b[4] ? py - b[4] : 0;
    const dz = pz < b[2] ? b[2] - pz : pz > b[5] ? pz - b[5] : 0;
    return Math.hypot(dx, dy, dz);
  }

  function closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out) {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz; return;
    }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz; return;
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz); return;
    }
    const den = 1 / (va + vb + vc);
    const v = vb * den, w = vc * den;
    out[0] = ax + abx * v + acx * w;
    out[1] = ay + aby * v + acy * w;
    out[2] = az + abz * v + acz * w;
  }

  function closestOnMesh(buf, px, py, pz, maxDist) {
    if (!buf.bvh) buildBVH(buf);
    const { nodes, ids, boxes } = buf.bvh;
    const Q = buf.P, tri = buf.tri;
    const hit = [0, 0, 0];
    const tmp = [0, 0, 0];
    let best = maxDist, nx = 0, ny = 1, nz = 0, found = false;
    const stack = [0];
    while (stack.length) {
      const node = nodes[stack.pop()];
      if (!node || distBox(px, py, pz, node.bounds) > best) continue;
      if (node.left >= 0) {
        stack.push(node.left, node.right);
        continue;
      }
      for (let i = 0; i < node.count; i++) {
        const ti = ids[node.start + i];
        if (distBox(px, py, pz, boxes.subarray(ti * 6, ti * 6 + 6)) > best) continue;
        const ia = tri[ti * 3] * 3, ib = tri[ti * 3 + 1] * 3, ic = tri[ti * 3 + 2] * 3;
        closestOnTri(px, py, pz, Q[ia], Q[ia + 1], Q[ia + 2], Q[ib], Q[ib + 1], Q[ib + 2], Q[ic], Q[ic + 1], Q[ic + 2], tmp);
        const d = Math.hypot(px - tmp[0], py - tmp[1], pz - tmp[2]);
        if (d >= best) continue;
        const ux = Q[ib] - Q[ia], uy = Q[ib + 1] - Q[ia + 1], uz = Q[ib + 2] - Q[ia + 2];
        const vx = Q[ic] - Q[ia], vy = Q[ic + 1] - Q[ia + 1], vz = Q[ic + 2] - Q[ia + 2];
        nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
        const nn = Math.hypot(nx, ny, nz) || 1;
        nx /= nn; ny /= nn; nz /= nn;
        best = d;
        hit[0] = tmp[0]; hit[1] = tmp[1]; hit[2] = tmp[2];
        found = true;
      }
    }
    if (!found) return null;
    const signed = (px - hit[0]) * nx + (py - hit[1]) * ny + (pz - hit[2]) * nz;
    return { dist: best, signed };
  }

  const state = { ready: false, maps: null, groups: [], byPart: {}, buffers: {}, summary: null, legs: [], clothV: null };

  function recognize() {
    const D = debug();
    const vrm = D?.['vrm'];
    if (!vrm) throw new Error('角色还没载入');
    vrm.scene.updateMatrixWorld(true);
    const maps = buildMaps(vrm);
    const buckets = new Map();
    const partInfo = {};
    const addInfo = (part, boneName, mat) => {
      const info = partInfo[part] || (partInfo[part] = { verts: 0, tris: 0, bones: new Set(), materials: new Set() });
      if (boneName) info.bones.add(boneName);
      if (mat) info.materials.add(mat);
    };

    vrm.scene.traverse((mesh) => {
      if (!mesh.isSkinnedMesh || isOutlineMesh(mesh)) return;
      const mat = materialName(mesh);
      if (/\+$/.test(mat) || /EyeThroughHair/i.test(mat)) return;
      const ix = mesh.geometry.index;
      if (!ix) return;
      const vertPart = [];
      const nVert = mesh.geometry.attributes.position.count;
      for (let i = 0; i < nVert; i++) vertPart[i] = classifyVert(mesh, i, mat, maps);
      const trisByPart = {};
      for (let k = 0; k < ix.count; k += 3) {
        const a = ix.getX(k), b = ix.getX(k + 1), c = ix.getX(k + 2);
        const votes = {};
        for (const i of [a, b, c]) votes[vertPart[i]] = (votes[vertPart[i]] || 0) + 1;
        let part = vertPart[a], best = 0;
        for (const [name, n] of Object.entries(votes)) if (n > best) { best = n; part = name; }
        if (part === 'unknown') continue;
        (trisByPart[part] || (trisByPart[part] = [])).push(a, b, c);
        addInfo(part, dominantBone(mesh, a)?.name, mat);
      }
      for (const [part, tris] of Object.entries(trisByPart)) {
        const group = mergeMesh(mesh, tris);
        group.part = part;
        group.material = mat;
        if (!buckets.has(part)) buckets.set(part, []);
        buckets.get(part).push(group);
        partInfo[part].tris += group.tri.length / 3;
        partInfo[part].verts += group.ids.length;
      }
    });

    const groups = [];
    const byPart = {};
    for (const [part, list] of buckets) {
      byPart[part] = list;
      groups.push(...list);
    }
    const summary = {
      parts: Object.fromEntries(Object.entries(partInfo).map(([part, info]) => [part, {
        label: PART_LABEL[part] || part,
        verts: info.verts,
        tris: info.tris,
        bones: [...info.bones].slice(0, 24),
        boneCount: info.bones.size,
        materials: [...info.materials],
        source: BODY.includes(part) ? '人形骨骼' : (part === 'otherCloth' ? '未命名弹簧骨' : '弹簧骨挂点和材质'),
      }])),
      unlabeledBones: maps.unlabeled,
      humanoid: maps.humanoidNames,
      pairs: PAIRS.filter(([a, b]) => byPart[a]?.length && byPart[b]?.length).map(([a, b]) => PART_LABEL[a] + '×' + PART_LABEL[b]),
    };
    state.ready = true;
    state.maps = maps;
    state.groups = groups;
    state.byPart = byPart;
    state.buffers = {};
    state.summary = summary;
    state.legs = [];
    state.clothV = null;
    return summary;
  }

  function skinParts(parts) {
    const seen = new Set();
    for (const part of parts) {
      for (const g of state.byPart[part] || []) {
        if (seen.has(g)) continue;
        seen.add(g);
        skin(g);
      }
      if (state.byPart[part]?.length) state.buffers[part] = combinePart(state.byPart[part]);
    }
  }

  const SLICES = 12;
  const ANGLES = 16;

  function isSkirtBone(bone, maps) {
    let b = bone;
    while (b) {
      const part = maps.springPart.get(b.name);
      if (part) return part === 'skirt';
      b = b.parent;
    }
    return false;
  }

  function skirtBoneWeight(mesh, i, maps) {
    const g = mesh.geometry.attributes;
    let w = 0;
    for (let k = 0; k < 4; k++) {
      const bone = mesh.skeleton.bones[g.skinIndex.getComponent(i, k)];
      if (isSkirtBone(bone, maps)) w += g.skinWeight.getComponent(i, k);
    }
    return w;
  }

  function cell(L, v) {
    const t = v.dot(L.axis) / L.len;
    if (t < 0 || t >= 1) return null;
    const x = v.dot(L.u), y = v.dot(L.w);
    return { t: Math.floor(t * SLICES), k: Math.floor(((Math.atan2(y, x) / Math.PI + 1) * 8)) % ANGLES, r: Math.hypot(x, y) };
  }

  function buildClothVerts() {
    if (state.clothV) return state.clothV;
    const vrm = debug()['vrm'];
    const maps = state.maps;
    const clothV = [];
    vrm.scene.traverse((o) => {
      if (!o.isSkinnedMesh || isOutlineMesh(o)) return;
      const mat = materialName(o);
      if (/EyeThroughHair/i.test(mat)) return;
      const ix = o.geometry.index;
      if (!ix) return;
      const list = [];
      for (const i of new Set(ix.array)) {
        if (skirtBoneWeight(o, i, maps) > 0.6) list.push(i);
      }
      if (list.length) clothV.push([o, list]);
    });
    state.clothV = clothV;
    return clothV;
  }

  function buildLegCapsules() {
    const vrm = debug()['vrm'];
    const THREE = T();
    const maps = state.maps;
    const v = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const legs = [];
    const h = vrm.humanoid;
    for (const s of ['left', 'right']) {
      for (const [a, b] of [['UpperLeg', 'LowerLeg'], ['LowerLeg', 'Foot']]) {
        const A = h.getRawBoneNode(s + a), B = h.getRawBoneNode(s + b);
        if (!A || !B) continue;
        legs.push({ name: s + a, A, B, prof: Array.from({ length: SLICES }, () => new Float32Array(ANGLES)) });
      }
    }
    const skinLike = (mat) => /肌|body|skin|身体|^足$|足肌/i.test(mat);
    let hasSkin = false;
    vrm.scene.traverse((o) => {
      if (!o.isSkinnedMesh || isOutlineMesh(o)) return;
      if (skinLike(materialName(o))) hasSkin = true;
    });
    const clothMesh = (mesh, mat) => {
      const n = mesh.geometry.attributes.position.count;
      const step = Math.max(1, Math.floor(n / 300));
      let cloth = 0, seen = 0;
      for (let i = 0; i < n; i += step) {
        seen++;
        if (CLOTH.includes(classifyVert(mesh, i, mat, maps))) cloth++;
      }
      return seen > 0 && cloth / seen >= 0.45;
    };
    vrm.scene.traverse((o) => {
      if (!o.isSkinnedMesh || isOutlineMesh(o)) return;
      const mat = materialName(o);
      if (/\+$/.test(mat) || /EyeThroughHair/i.test(mat)) return;
      if (/裤|pants|shorts/i.test(mat)) return;
      if (hasSkin && !skinLike(mat)) return;
      if (clothMesh(o, mat)) return;
      const { position: P, skinIndex: I, skinWeight: W } = o.geometry.attributes;
      if (!P || !I || !W) return;
      for (const L of legs) {
        const bi = o.skeleton.bones.indexOf(L.A);
        if (bi < 0) continue;
        L.axis = L.B.position.clone();
        L.len = L.axis.length() || 1;
        L.axis.normalize();
        L.u = new THREE.Vector3(1, 0, 0).cross(L.axis);
        if (L.u.lengthSq() < 1e-8) L.u = new THREE.Vector3(0, 0, 1).cross(L.axis);
        L.u.normalize();
        L.w = L.axis.clone().cross(L.u);
        m.copy(o.skeleton.boneInverses[bi]).multiply(o.bindMatrix);
        const seen = o.geometry.index ? new Set(o.geometry.index.array) : null;
        const count = seen ? seen.size : P.count;
        const ids = seen || Array.from({ length: count }, (_, i) => i);
        for (const i of ids) {
          let w = 0;
          for (let k = 0; k < 4; k++) if (I.getComponent(i, k) === bi) w += W.getComponent(i, k);
          if (w < 0.5) continue;
          if (clothInfluence(o, i, maps).weight >= 0.18) continue;
          if (classifyVert(o, i, mat, maps) !== 'legs') continue;
          v.fromBufferAttribute(P, i).applyMatrix4(m);
          const c = cell(L, v);
          if (!c) continue;
          L.prof[c.t][c.k] = Math.max(L.prof[c.t][c.k], c.r);
        }
      }
    });
    for (const L of legs) {
      for (const row of L.prof) {
        for (let k = 0; k < ANGLES; k++) {
          if (!row[k]) row[k] = Math.min(row[(k + 1) % ANGLES] || 9, row[(k + ANGLES - 1) % ANGLES] || 9) % 9;
        }
      }
    }
    for (const L of legs) {
      for (let t = 0; t < SLICES; t++) {
        if (Math.max(...L.prof[t]) < 0.02) L.prof[t] = (L.prof[t - 1] || L.prof[t + 1]).slice();
      }
    }
    state.legs = legs;
    buildClothVerts();
    return legs.map((s) => {
      const flat = [...s.prof].flatMap((row) => [...row]).filter((x) => x > 0);
      return { name: s.name, radiusCm: +(Math.max(...flat, 0) * 100).toFixed(1) };
    });
  }

  function sinkSkirt() {
    if (!state.legs.length) buildLegCapsules();
    const clothV = buildClothVerts();
    if (!clothV.length || !state.legs.length) return { 陷进比例: 0, 最深厘米: 0, 点数: 0 };
    const THREE = T();
    const vrm = debug()['vrm'];
    const v = new THREE.Vector3(), q = new THREE.Vector3();
    vrm.scene.updateMatrixWorld(true);
    const invs = state.legs.map((L) => L.A.matrixWorld.clone().invert());
    const scale = state.legs[0].A.getWorldScale(new THREE.Vector3()).x;
    let total = 0, inn = 0, max = 0;
    for (const [o, list] of clothV) {
      o.skeleton.update();
      o.updateWorldMatrix(true, false);
      for (const i of list) {
        o.getVertexPosition(i, v);
        v.applyMatrix4(o.matrixWorld);
        total++;
        let deep = 0;
        state.legs.forEach((L, li) => {
          q.copy(v).applyMatrix4(invs[li]);
          const c = cell(L, q);
          if (c && !(li % 2 === 0 && c.t === 0)) deep = Math.max(deep, L.prof[c.t][c.k] - c.r);
        });
        deep *= scale;
        if (deep > 0.003) {
          inn++;
          max = Math.max(max, deep);
        }
      }
    }
    return { 陷进比例: total ? +(inn / total * 100).toFixed(2) : 0, 最深厘米: +(max * 100).toFixed(1), 点数: inn };
  }

  function measure() {
    if (!state.ready) recognize();
    debug()['vrm'].scene.updateMatrixWorld(true);
    const pairs = PAIRS.filter(([a, b]) => state.byPart[a]?.length && state.byPart[b]?.length);
    const needed = new Set();
    for (const [a, b] of pairs) { needed.add(a); needed.add(b); }
    skinParts([...needed]);
    const out = {};
    const timing = {};
    let worst = { pair: '', edges: 0, depth: 0 };
    for (const [a, b] of pairs) {
      const t0 = performance.now();
      const min = (a === 'hair' && b === 'head') ? HAIR_HEAD_MIN : DEPTH_MIN;
      const A = state.buffers[a], B = state.buffers[b];
      const x = cross(A, B, min), y = cross(B, A, min);
      const edges = x[0] + y[0];
      const depth = Math.max(x[1], y[1]);
      const key = PART_LABEL[a] + '×' + PART_LABEL[b];
      out[key] = { 穿过边数: edges, 最深厘米: +(depth * 100).toFixed(1) };
      timing[key] = Math.round(performance.now() - t0);
      if (a === 'hair' && b === 'head') continue;
      if (a === 'skirt' && b === 'legs') continue;
      if (depth > worst.depth || (depth === worst.depth && edges > worst.edges)) worst = { pair: key, edges, depth };
    }
    const sink = sinkSkirt();
    if (sink.最深厘米 > 0) worst = { pair: '裙子陷腿', edges: sink.点数, depth: sink.最深厘米 / 100 };
    return { pairs: out, sink, timing, worst: { pair: worst.pair, edges: worst.edges, 最深厘米: +(worst.depth * 100).toFixed(1) } };
  }

  async function sample(n, gap = 3) {
    const acc = {};
    let sinkAcc = 0, sinkMax = 0, sinkWorst = 0;
    let worstFrame = null;
    for (let i = 0; i < n; i++) {
      for (let g = 0; g < gap; g++) await new Promise((r) => requestAnimationFrame(r));
      const r = measure();
      sinkAcc += r.sink.陷进比例;
      sinkMax = Math.max(sinkMax, r.sink.最深厘米);
      sinkWorst = Math.max(sinkWorst, r.sink.陷进比例);
      if (r.sink.最深厘米 > 0) {
        if (!worstFrame || worstFrame.pair !== '裙子陷腿' || r.sink.最深厘米 > worstFrame.最深厘米) {
          worstFrame = { pair: '裙子陷腿', edges: r.sink.点数, 最深厘米: r.sink.最深厘米, sink: r.sink };
        }
      } else if (!worstFrame || worstFrame.pair !== '裙子陷腿') {
        if (!worstFrame || r.worst.最深厘米 > worstFrame.最深厘米 || (r.worst.最深厘米 === worstFrame.最深厘米 && r.worst.edges > worstFrame.edges)) {
          worstFrame = { ...r.worst, sink: r.sink };
        }
      }
      for (const [k, v] of Object.entries(r.pairs)) {
        const a = acc[k] || (acc[k] = { 边合计: 0, 最深厘米: 0, 有穿帧: 0 });
        a.边合计 += v.穿过边数;
        a.最深厘米 = Math.max(a.最深厘米, v.最深厘米);
        if (v.穿过边数 > 0) a.有穿帧++;
      }
    }
    const pairs = {};
    for (const [k, a] of Object.entries(acc)) {
      pairs[k] = { 平均边数: +(a.边合计 / n).toFixed(1), 最深厘米: a.最深厘米, 出现比例: Math.round(a.有穿帧 / n * 100) };
    }
    return {
      帧数: n,
      pairs,
      裙子陷腿: { 平均比例: +(sinkAcc / n).toFixed(2), 最坏比例: sinkWorst, 最深厘米: sinkMax },
      worst: worstFrame,
    };
  }

  function shot() {
    const cv = document.getElementById('scene');
    const c = document.createElement('canvas');
    c.width = cv.width;
    c.height = cv.height;
    c.getContext('2d').drawImage(cv, 0, 0);
    return c.toDataURL('image/jpeg', 0.82);
  }

  window.__clip = { recognize, measure, sample, shot, buildLegCapsules, state, PART_LABEL };
  return 'clip-ready';
})();
