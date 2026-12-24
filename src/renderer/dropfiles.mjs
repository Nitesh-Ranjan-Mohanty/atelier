// What to do with things dropped on the window from the system's file manager.

/**
 * @param {{ path: string, dir: boolean, rel: string | null }[]} items what was dropped; rel is the path inside the open folder, or null when outside
 * @param {string | null} root the folder that is open
 * @returns {{ action: 'folder', folder: string } | { action: 'files', files: string[], rest: number } | { action: 'start', folder: string, files: string[] } | { action: 'outside', names: string[] } | { action: 'none' }}
 */
export function planDrop(items, root) {
  const files = items.filter((i) => !i.dir);
  const dirs = items.filter((i) => i.dir);
  // One folder on its own is opened as the project.
  if (dirs.length === 1 && !files.length) return { action: 'folder', folder: dirs[0].path };
  if (!files.length) return { action: 'none' };
  if (!root) {
    // With nothing open, the folder of the first file is opened and the files from it are shown.
    const folder = files[0].path.slice(0, Math.max(files[0].path.lastIndexOf('/'), 1));
    const inside = files.filter((f) => f.path.startsWith(`${folder}/`)).map((f) => f.path.slice(folder.length + 1));
    return { action: 'start', folder, files: inside.slice(0, 10) };
  }
  const here = files.filter((f) => f.rel);
  if (!here.length) return { action: 'outside', names: files.map((f) => f.path.slice(f.path.lastIndexOf('/') + 1)).slice(0, 3) };
  return { action: 'files', files: here.slice(0, 10).map((f) => /** @type {string} */ (f.rel)), rest: Math.max(0, here.length - 10) };
}
