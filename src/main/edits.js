'use strict';
// Changing several files at once, all or nothing. Used by rename, quick fixes and replace in files.
const project = require('./project');
const { applyEdits, checkFiles } = require('./textedit');

/**
 * Writes the new text of each item. A file that changed on disk since it was read stops the whole
 * thing, and whatever was already written is put back.
 * @param {string} root
 * @param {{ path: string, before: string, after: string, mtime: number }[]} plan
 * @returns {Promise<{ path: string, before: string, mtime: number }[]>} what was written, to undo it
 */
async function writePlan(root, plan) {
  const done = [];
  try {
    for (const item of plan) {
      if (item.after === item.before) continue;
      const result = await project.write(root, item.path, item.after, item.mtime);
      if (result.conflict) throw new Error(`${item.path} changed on disk meanwhile`);
      done.push({ path: item.path, before: item.before, mtime: result.mtime });
    }
  } catch (err) {
    let restored = true;
    for (const d of done.reverse()) {
      try {
        await project.write(root, d.path, d.before, null);
      } catch {
        restored = false;
      }
    }
    throw new Error(`${err.message.split('\n')[0]}. ${restored ? 'Nothing was changed.' : 'Some files could not be put back; check git.'}`);
  }
  return done;
}

/** Applies a language server's edits to files that are not open in an editor. */
async function editFiles(root, files) {
  const plan = [];
  for (const { path, edits } of checkFiles(files)) {
    let file;
    try {
      file = await project.read(root, path);
    } catch (err) {
      throw new Error(`${path}: ${err.message}. Nothing was changed.`);
    }
    plan.push({ path, before: file.text, after: applyEdits(file.text, edits), mtime: file.mtime });
  }
  return writePlan(root, plan);
}

/**
 * Puts files back as they were before a change, but only those nobody has touched since.
 * @param {string} root
 * @param {{ path: string, before: string, mtime: number }[]} done
 */
async function undo(root, done) {
  const restored = [];
  const skipped = [];
  for (const d of done) {
    try {
      const result = await project.write(root, d.path, d.before, d.mtime);
      (result.conflict ? skipped : restored).push(d.path);
    } catch {
      skipped.push(d.path);
    }
  }
  return { restored, skipped };
}

module.exports = { writePlan, editFiles, undo };
