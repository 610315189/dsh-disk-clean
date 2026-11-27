// Pure-JS, read-only-by-default scan/cleanup engine.
// No subprocess, no shell, no arbitrary paths: every path comes from targets.js.

import {
  lstat,
  readdir,
  rm,
  statfs,
} from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { TARGETS, resolveTarget, targetById } from './targets.js';

const GB = 1024 ** 3;
const round2 = (n) => Math.round(n * 100) / 100;
const toGB = (bytes) => round2(bytes / GB);

/** Coarse drive snapshot via Node's statfs (no WMI / CIM permissions needed). */
export async function snapshotDrives() {
  const drives = [];
  for (const letter of ['C', 'D', 'E', 'F', 'G', 'H']) {
    const root = `${letter}:\\`;
    try {
      const s = await statfs(root);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      drives.push({
        drive: `${letter}:`,
        totalGB: toGB(total),
        freeGB: toGB(free),
        freePct: total > 0 ? round2((free / total) * 100) : 0,
      });
    } catch {
      // drive absent or inaccessible — skip
    }
  }
  return drives;
}

/**
 * Sum bytes under a directory without following junctions/symlinks.
 * Bounded to keep scan time predictable on large profiles.
 */
async function dirSize(path, signal, budget = { files: 200000, depth: 32 }) {
  let bytes = 0;
  let files = 0;
  let skipped = 0;

  async function walk(current, depth) {
    if (signal?.aborted) throw new Error('SCAN_ABORTED');
    if (depth > budget.depth || files >= budget.files) {
      skipped += 1;
      return;
    }
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      skipped += 1;
      return;
    }
    for (const entry of entries) {
      if (signal?.aborted) throw new Error('SCAN_ABORTED');
      if (files >= budget.files) {
        skipped += 1;
        break;
      }
      const full = join(current, entry.name);
      try {
        if (entry.isSymbolicLink() || entry.isSocket() || entry.isFIFO()) {
          skipped += 1;
          continue;
        }
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
        } else if (entry.isFile()) {
          const st = await lstat(full);
          bytes += st.size;
          files += 1;
        } else {
          skipped += 1;
        }
      } catch {
        skipped += 1;
      }
    }
  }

  await walk(path, 0);
  return { bytes, files, skipped };
}

/** Resolve a child path and assert it stays under its parent (no traversal). */
function contained(parent, child) {
  const p = resolve(parent);
  const c = resolve(child);
  return c === p || c.startsWith(p + sep);
}

/**
 * Compute the size of a single catalogue target.
 * Returns null when the target does not exist.
 */
export async function measureTarget(target, signal) {
  const base = resolveTarget(target);
  let stats;
  try {
    const st = await lstat(base);
    if (st.isSymbolicLink()) {
      return { id: target.id, path: base, missing: false, skipped: true, reason: 'junction/symlink' };
    }
    if (!st.isDirectory()) {
      return { id: target.id, path: base, missing: false, bytes: st.size, files: 1 };
    }
  } catch {
    return { id: target.id, path: base, missing: true, bytes: 0, files: 0 };
  }

  if (target.mode === 'contents') {
    stats = await dirSize(base, signal);
    return {
      id: target.id,
      path: base,
      missing: false,
      bytes: stats.bytes,
      files: stats.files,
      skipped: stats.skipped,
    };
  }

  if (target.mode === 'children' || target.mode === 'per-account-children') {
    const children =
      target.mode === 'children'
        ? target.children.map((name) => join(base, name))
        : await listImmediateDirs(base, signal);
    let bytes = 0;
    let files = 0;
    let skipped = 0;
    let found = 0;
    for (const account of children) {
      if (signal?.aborted) throw new Error('SCAN_ABORTED');
      const names =
        target.mode === 'children' ? [basename(account)] : target.children;
      for (const name of names) {
        const child = join(account, name);
        if (!contained(account, child)) continue;
        let st;
        try {
          st = await lstat(child);
        } catch {
          continue;
        }
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        found += 1;
        const s = await dirSize(child, signal);
        bytes += s.bytes;
        files += s.files;
        skipped += s.skipped;
      }
    }
    return {
      id: target.id,
      path: base,
      missing: found === 0,
      bytes,
      files,
      skipped,
      found,
    };
  }

  return { id: target.id, path: base, missing: true, bytes: 0, files: 0 };
}

async function listImmediateDirs(base, signal) {
  const out = [];
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (signal?.aborted) throw new Error('SCAN_ABORTED');
    if (e.isDirectory() && !e.isSymbolicLink()) out.push(join(base, e.name));
  }
  return out;
}

/** Full read-only scan. */
export async function scanAll(signal, ids = null) {
  const drives = await snapshotDrives();
  const wanted = ids && ids.length > 0 ? ids : null;
  const targets = [];
  const byId = wanted ? wanted.map(targetById).filter(Boolean) : TARGETS;
  for (const target of byId) {
    if (signal?.aborted) throw new Error('SCAN_ABORTED');
    try {
      targets.push(await measureTarget(target, signal));
    } catch (error) {
      targets.push({
        id: target.id,
        path: resolveTarget(target),
        error: error?.message || String(error),
      });
    }
  }
  targets.sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
  const totalBytes = targets.reduce((sum, t) => sum + (t.bytes || 0), 0);
  return {
    scannedAt: new Date().toISOString(),
    drives,
    targets: targets.map((t) => ({
      ...t,
      bytes: t.bytes ?? 0,
      sizeGB: toGB(t.bytes || 0),
    })),
    totalCleanableGB: toGB(totalBytes),
  };
}

/** Remove one target, with the same path-containment rules as measurement. */
async function applyTarget(target, signal) {
  const base = resolveTarget(target);
  let removedBytes = 0;
  let removedEntries = 0;
  const errors = [];

  async function safeRm(path) {
    if (signal?.aborted) throw new Error('APPLY_ABORTED');
    if (!contained(base, path)) {
      errors.push(`拒绝越界路径: ${path}`);
      return;
    }
    let st;
    try {
      st = await lstat(path);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      errors.push(`跳过 junction/symlink: ${path}`);
      return;
    }
    try {
      const size = st.isDirectory() ? (await dirSize(path, signal)).bytes : st.size;
      await rm(path, { recursive: true, force: false });
      removedBytes += size;
      removedEntries += 1;
    } catch (error) {
      errors.push(`${basename(path)}: ${error?.message || String(error)}`);
    }
  }

  if (target.mode === 'contents') {
    let entries;
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {
      return { id: target.id, removedGB: 0, removedEntries: 0, errors: ['目录不存在或不可读'] };
    }
    for (const entry of entries) {
      if (target.exclude?.some((prefix) => entry.name.startsWith(prefix))) continue;
      await safeRm(join(base, entry.name));
    }
  } else if (target.mode === 'children') {
    for (const name of target.children) await safeRm(join(base, name));
  } else if (target.mode === 'per-account-children') {
    for (const account of await listImmediateDirs(base, signal)) {
      for (const name of target.children) await safeRm(join(account, name));
    }
  }

  return {
    id: target.id,
    removedGB: toGB(removedBytes),
    removedEntries,
    errors: errors.slice(0, 20),
  };
}

/** Apply a validated, confirmed set of target ids. */
export async function applyTargets(ids, signal) {
  const results = [];
  for (const id of ids) {
    if (signal?.aborted) throw new Error('APPLY_ABORTED');
    const target = targetById(id);
    if (!target) {
      results.push({ id, removedGB: 0, errors: ['未知清理目标'] });
      continue;
    }
    results.push(await applyTarget(target, signal));
  }
  const drivesAfter = await snapshotDrives();
  return {
    appliedAt: new Date().toISOString(),
    results,
    freedGB: toGB(results.reduce((sum, r) => sum + (r.removedGB || 0), 0)),
    drivesAfter,
  };
}

export { GB, toGB };
