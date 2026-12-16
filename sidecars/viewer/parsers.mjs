import path from 'node:path';

function cleanElement(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^([A-Za-z]{1,2})/);
  if (!m) return 'X';
  const sym = m[1];
  return sym.length === 1 ? sym.toUpperCase() : sym[0].toUpperCase() + sym.slice(1).toLowerCase();
}

function det3(m) {
  const [a, b, c] = m;
  return (
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  );
}

function fracToCart(frac, cell) {
  const [fx, fy, fz] = frac;
  return [
    fx * cell[0][0] + fy * cell[1][0] + fz * cell[2][0],
    fx * cell[0][1] + fy * cell[1][1] + fz * cell[2][1],
    fx * cell[0][2] + fy * cell[1][2] + fz * cell[2][2],
  ];
}

function cellFromParams(a, b, c, alphaDeg, betaDeg, gammaDeg) {
  const deg = Math.PI / 180;
  const al = alphaDeg * deg;
  const be = betaDeg * deg;
  const ga = gammaDeg * deg;
  const cosAl = Math.cos(al);
  const cosBe = Math.cos(be);
  const cosGa = Math.cos(ga);
  const sinGa = Math.sin(ga);
  const ax = a;
  const bx = b * cosGa;
  const by = b * sinGa;
  const cx = c * cosBe;
  const cy = (c * (cosAl - cosBe * cosGa)) / (sinGa || 1e-12);
  const czSq = Math.max(0, c * c - cx * cx - cy * cy);
  const cz = Math.sqrt(czSq);
  return [
    [ax, 0, 0],
    [bx, by, 0],
    [cx, cy, cz],
  ];
}

export function parsePoscar(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length < 8) throw new Error('POSCAR 行数不足');
  const comment = (lines[0] || '').trim();
  const rawScale = parseFloat((lines[1] || '').trim().split(/\s+/)[0]);
  if (!Number.isFinite(rawScale) || rawScale === 0) throw new Error('POSCAR 缩放因子无效');

  const rawCell = [];
  for (let i = 2; i <= 4; i++) {
    const parts = (lines[i] || '').trim().split(/\s+/).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((v) => !Number.isFinite(v))) {
      throw new Error(`POSCAR 晶格第 ${i + 1} 行无效`);
    }
    rawCell.push(parts.slice(0, 3));
  }

  let scale = rawScale;
  if (rawScale < 0) {
    const vol = Math.abs(det3(rawCell));
    scale = Math.cbrt(-rawScale / (vol || 1e-12));
  }
  const cell = rawCell.map((row) => row.map((v) => v * scale));

  let idx = 5;
  const line5 = (lines[idx] || '').trim().split(/\s+/).filter(Boolean);
  let symbols = [];
  let counts = [];
  if (line5.every((t) => /^\d+$/.test(t))) {
    counts = line5.map(Number);
    symbols = counts.map((_, k) => `El${k + 1}`);
    idx += 1;
  } else {
    symbols = line5.map(cleanElement);
    idx += 1;
    const countTokens = (lines[idx] || '').trim().split(/\s+/).filter(Boolean);
    counts = countTokens.map(Number);
    idx += 1;
  }
  if (!counts.length || counts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error('POSCAR 原子数行无效');
  }

  let modeLine = (lines[idx] || '').trim();
  if (/^[Ss]/.test(modeLine)) {
    idx += 1;
    modeLine = (lines[idx] || '').trim();
  }
  const isCart = /^[CcKk]/.test(modeLine);
  idx += 1;

  const atoms = [];
  for (let s = 0; s < symbols.length; s++) {
    const el = symbols[s];
    const cnt = counts[s];
    for (let k = 0; k < cnt; k++) {
      while (idx < lines.length && !(lines[idx] || '').trim()) idx++;
      if (idx >= lines.length) throw new Error('POSCAR 原子坐标行数不足');
      const parts = lines[idx].trim().split(/\s+/);
      idx++;
      const x = parseFloat(parts[0]);
      const y = parseFloat(parts[1]);
      const z = parseFloat(parts[2]);
      if (![x, y, z].every(Number.isFinite)) throw new Error('POSCAR 坐标解析失败');
      const pos = isCart ? [x * scale, y * scale, z * scale] : fracToCart([x, y, z], cell);
      atoms.push({ element: el, x: pos[0], y: pos[1], z: pos[2] });
    }
  }

  return {
    format: 'POSCAR',
    frames: [{ comment, cell, atoms }],
  };
}

export function parseXyz(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const frames = [];
  let i = 0;
  while (i < lines.length) {
    while (i < lines.length && !lines[i].trim()) i++;
    if (i >= lines.length) break;
    const n = parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(n) || n <= 0) break;
    i++;
    if (i >= lines.length) break;
    const comment = lines[i] || '';
    i++;

    let cell = null;
    const latMatch = comment.match(/Lattice\s*=\s*"([^"]+)"/i);
    if (latMatch) {
      const nums = latMatch[1].trim().split(/[\s,]+/).map(Number);
      if (nums.length >= 9 && nums.slice(0, 9).every(Number.isFinite)) {
        cell = [
          [nums[0], nums[1], nums[2]],
          [nums[3], nums[4], nums[5]],
          [nums[6], nums[7], nums[8]],
        ];
      }
    }

    let energy = null;
    const eMatch = comment.match(/(?:free_energy|energy)\s*=\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/i);
    if (eMatch) energy = parseFloat(eMatch[1]);

    const atoms = [];
    for (let k = 0; k < n && i < lines.length; k++, i++) {
      const parts = lines[i].trim().split(/\s+/);
      if (parts.length < 4) continue;
      const el = cleanElement(parts[0]);
      const x = parseFloat(parts[1]);
      const y = parseFloat(parts[2]);
      const z = parseFloat(parts[3]);
      if ([x, y, z].every(Number.isFinite)) {
        atoms.push({ element: el, x, y, z });
      }
    }
    if (atoms.length) frames.push({ comment, cell, energy, atoms });
  }
  if (!frames.length) throw new Error('XYZ/extXYZ 未解析到有效帧');
  return {
    format: frames.some((f) => f.cell) ? 'extXYZ' : 'XYZ',
    frames,
  };
}

function tokenizeCifRow(line) {
  const tokens = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

function stripCifNum(val) {
  if (!val || val === '.' || val === '?') return NaN;
  return parseFloat(String(val).replace(/\([^)]*\)/g, ''));
}

export function parseCif(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const params = {};
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(_cell_[a-z_]+)\s+(.+)$/i);
    if (m) {
      params[m[1].toLowerCase()] = stripCifNum(m[2].split(/\s+/)[0]);
    }
  }

  const a = params['_cell_length_a'];
  const b = params['_cell_length_b'];
  const c = params['_cell_length_c'];
  const al = params['_cell_angle_alpha'] || 90;
  const be = params['_cell_angle_beta'] || 90;
  const ga = params['_cell_angle_gamma'] || 90;
  const cell = [a, b, c].every(Number.isFinite) ? cellFromParams(a, b, c, al, be, ga) : null;

  const atoms = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().toLowerCase() !== 'loop_') continue;
    let j = i + 1;
    const headers = [];
    while (j < lines.length && lines[j].trim().startsWith('_')) {
      headers.push(lines[j].trim().toLowerCase().split(/\s+/)[0]);
      j++;
    }
    const idxFx = headers.indexOf('_atom_site_fract_x');
    const idxFy = headers.indexOf('_atom_site_fract_y');
    const idxFz = headers.indexOf('_atom_site_fract_z');
    const idxCx = headers.indexOf('_atom_site_cartn_x');
    const idxCy = headers.indexOf('_atom_site_cartn_y');
    const idxCz = headers.indexOf('_atom_site_cartn_z');
    const idxType = headers.indexOf('_atom_site_type_symbol');
    const idxLabel = headers.indexOf('_atom_site_label');

    const hasFrac = idxFx >= 0 && idxFy >= 0 && idxFz >= 0;
    const hasCart = idxCx >= 0 && idxCy >= 0 && idxCz >= 0;
    if (!hasFrac && !hasCart) continue;

    while (j < lines.length) {
      const row = lines[j].trim();
      if (!row || row.startsWith('#')) { j++; continue; }
      if (row.startsWith('_') || /^(?:loop_|data_|save_)/i.test(row)) break;
      const toks = tokenizeCifRow(row);
      if (toks.length >= headers.length) {
        const rawEl = idxType >= 0 ? toks[idxType] : idxLabel >= 0 ? toks[idxLabel] : 'X';
        const el = cleanElement(rawEl);
        let pos = null;
        if (hasCart) {
          const cx = stripCifNum(toks[idxCx]);
          const cy = stripCifNum(toks[idxCy]);
          const cz = stripCifNum(toks[idxCz]);
          if ([cx, cy, cz].every(Number.isFinite)) pos = [cx, cy, cz];
        } else if (hasFrac && cell) {
          const fx = stripCifNum(toks[idxFx]);
          const fy = stripCifNum(toks[idxFy]);
          const fz = stripCifNum(toks[idxFz]);
          if ([fx, fy, fz].every(Number.isFinite)) pos = fracToCart([fx, fy, fz], cell);
        }
        if (pos) atoms.push({ element: el, x: pos[0], y: pos[1], z: pos[2] });
      }
      j++;
    }
    if (atoms.length) break;
  }

  if (!atoms.length) throw new Error('CIF 未解析到原子坐标');
  return {
    format: 'CIF',
    frames: [{ comment: '', cell, atoms }],
  };
}

export function detectAndParse(filePath, text) {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(base);
  if (ext === '.cif') return parseCif(text);
  if (ext === '.xyz' || ext === '.extxyz') return parseXyz(text);
  if (
    ext === '.vasp' ||
    base === 'poscar' ||
    base === 'contcar' ||
    base.startsWith('poscar') ||
    base.startsWith('contcar')
  ) {
    return parsePoscar(text);
  }
  const firstLine = (text.split('\n')[0] || '').trim();
  if (/^\d+$/.test(firstLine)) return parseXyz(text);
  if (/^data_/i.test(text.trim())) return parseCif(text);
  return parsePoscar(text);
}
