// Tasks: the scripts and make targets a project defines, and the ones in .vscode/tasks.json, run in a terminal of their
// own. What a task prints is read for problems (compiler errors, lint warnings), which go to the Problems view.
import { createRunner, toDiagnostic } from './matcher.mjs';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const message = (err) => err.message.replace(/^.*?Error: /, '');

/**
 * @param {{ api: any, prompt: (title: string, items?: any[] | null) => Promise<any>,
 *   start: (open: (cols: number, rows: number) => Promise<{ id: number, name: string }>) => Promise<unknown>,
 *   report: (text: string) => void, problems: { set: Function, clearGroup: Function }, root: () => string,
 *   currentFile: () => string, open: (path: string) => unknown, exists: (path: string) => Promise<boolean> }} deps
 */
export function createTasks({ api, prompt, start, report, problems, root, currentFile, open, exists }) {
  let last = null;
  const known = new Map(); // path -> whether the file is there, so each is looked for once
  /** @type {Map<number, { task: any, owners: string[], runner: any, diags: Map<string, any[]>, count: number }>} */
  const running = new Map();

  // A line that only looks like a problem (the command being echoed, a prompt in front of a path) names no file, so only
  // problems in files that exist are kept.
  async function real(found) {
    const out = [];
    for (const p of found) {
      if (!known.has(p.path)) known.set(p.path, exists(p.path).catch(() => false));
      if (await known.get(p.path)) out.push(p);
    }
    return out;
  }

  async function take(run, items) {
    const found = await real(items);
    const touched = new Set();
    for (const p of found) {
      // The problems of a matcher replace the last ones of that matcher, whichever task printed them (as in VS Code).
      const key = `${p.owner}|${p.path}`;
      if (!run.diags.has(key)) run.diags.set(key, []);
      run.diags.get(key).push(toDiagnostic(p));
      run.count++;
      touched.add(key);
    }
    for (const key of touched) problems.set(key.slice(key.indexOf('|') + 1), run.diags.get(key), `task:${key.slice(0, key.indexOf('|'))}`);
  }

  // Everything a task terminal prints passes through here, and is read for problems when the task has a matcher.
  api.onTermData((id, data) => {
    const run = running.get(id);
    if (run?.runner) take(run, run.runner.feed(data));
  });
  api.onTermExit(async (id) => {
    const run = running.get(id);
    if (!run) return;
    running.delete(id);
    if (run.runner) await take(run, run.runner.finish());
    if (run.count) report(`${run.task.label}: ${plural(run.count, 'problem')} found (see Problems)`);
  });

  async function run(task) {
    last = task;
    try {
      await start((cols, rows) => api.runTask(task.id, cols, rows, { file: currentFile() || undefined }).then((started) => {
        const owners = [...new Set((started.matchers ?? []).map((m) => m.owner))];
        for (const owner of owners) problems.clearGroup(`task:${owner}`); // what an earlier run found is out of date
        running.set(started.id, { task, owners, count: 0, diags: new Map(), runner: started.matchers?.length ? createRunner({ specs: started.matchers, root: root(), skip: started.command }) : null });
        return started;
      }));
    } catch (err) {
      report(message(err));
    }
  }

  async function list() {
    try {
      return await api.tasks();
    } catch (err) {
      report(message(err));
      return null;
    }
  }

  const describe = (t) => ({
    label: t.label,
    detail: `${t.source}: ${t.command}${t.cwd ? ` in ${t.cwd}` : ''}${t.isDefault ? ` (default ${t.group} task)` : t.group ? ` (${t.group})` : ''}${t.dependsOn.length ? `, after ${t.dependsOn.join(', ')}` : ''}`,
    value: t,
  });

  async function pick() {
    const found = await list();
    if (!found) return;
    if (found.problems.length) report(found.problems[0]);
    if (!found.tasks.length) return report(found.problems[0] ?? 'No tasks found. Scripts, make targets and .vscode/tasks.json are listed here');
    const choice = await prompt(`Run a task (${plural(found.tasks.length, 'task')})`, found.tasks.map(describe));
    if (choice) await run(choice);
  }

  /** The default build or test task, or the only one, or a choice among them. */
  async function runGroup(kind) {
    const found = await list();
    if (!found) return;
    if (found.problems.length) report(found.problems[0]);
    const of = found.tasks.filter((t) => t.group === kind);
    const defaults = of.filter((t) => t.isDefault);
    if (defaults.length === 1) return run(defaults[0]);
    if (of.length === 1) return run(of[0]);
    if (!of.length) return report(`There is no ${kind} task. Add one with "group": "${kind}" in .vscode/tasks.json (Tasks: Configure tasks)`);
    const choice = await prompt(`Select the ${kind} task to run`, of.map(describe));
    if (choice) await run(choice);
  }

  // Ctrl+C stops what the task is running, and the terminal stays for its output to be read; a task that ignores
  // Ctrl+C has its terminal closed.
  async function kill(id) {
    await api.termWrite(id, '\u0003');
    await new Promise((r) => setTimeout(r, 1500));
    if (running.has(id) && (await api.termBusy(id))) await api.termKill(id);
  }

  // The tasks whose command is still going; a finished one leaves its terminal open, with its shell waiting.
  async function active() {
    const out = [];
    for (const entry of running) if (await api.termBusy(entry[0]).catch(() => false)) out.push(entry);
    return out;
  }

  async function terminate() {
    const live = await active();
    if (!live.length) return report('No task is running');
    if (live.length === 1) return kill(live[0][0]);
    const choice = await prompt('Terminate which task?', [{ label: 'All running tasks', detail: plural(live.length, 'task'), value: 'all' }, ...live.map(([id, r]) => ({ label: r.task.label, detail: 'running', value: id }))]);
    if (choice === 'all') for (const [id] of live) kill(id);
    else if (choice !== null && choice !== undefined) kill(choice);
  }

  async function configure() {
    try {
      await open(await api.tasksFile());
    } catch (err) {
      report(message(err));
    }
  }

  return {
    pick,
    run,
    runGroup,
    terminate,
    configure,
    rerun: () => (last ? run(last) : pick()),
    async restart() {
      if (!last) return report('No task has been run yet');
      for (const [id, r] of await active()) if (r.task.id === last.id) await kill(id);
      return run(last);
    },
    running: async () => (await active()).map(([, r]) => r.task.label),
  };
}
