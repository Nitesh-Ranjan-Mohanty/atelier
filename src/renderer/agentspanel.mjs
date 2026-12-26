import { codicon } from './icons.mjs';

function el(tag, className='', text='') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const TEMPLATES = [
  ['Assign', 'Please take this task:\n\nScope:\nDone when:\nReply with the result or the blocker.'],
  ['Ask review', 'Please review this work:\n\nRevision:\nPreview:\nReply with pass or the exact defects. Do not merge.'],
  ['Blocker', 'Blocked:\n\nNeed:\nWho can unblock:'],
  ['Done', 'Done:\n\nEvidence:\nNext step:'],
];

export function createAgentsPanel({body, api, status, openUrl, openFile, start, ask}) {
  let selected = '', target = '@all', draft = '', filter = 'all', timer, version = 0;
  let board = { jobs: [] }, rosterKey = '';
  const report = err => status(err.message);
  function button(label, action, cls='text') {
    const node = el('button',cls,label);
    const icon=({'Start session':'terminal',Reply:'reply','Hand off':'arrow-swap',Start:'play',Message:'comment','Open session':'link-external','Open roster':'json','Add agent':'person-add',Retry:'refresh',Recheck:'debug-restart','Attach checks':'attach'})[label];
    if(typeof icon==='string'){
      node.title=node.ariaLabel=label;
      node.classList.add('ag-icon');
      node.replaceChildren(codicon(icon));
    }
    node.type = 'button';
    node.onclick = () => Promise.resolve().then(action).catch(report);
    return node;
  }

  function jobFor(id) {
    return (board.jobs || []).filter(job => job.agent === id);
  }

  function jobLabel(id) {
    const jobs = jobFor(id);
    if (!jobs.length) return '';
    const order = ['running','failed','waiting','queued'];
    const state = order.find(name => jobs.some(job => job.state === name)) || jobs[0].state;
    const n = jobs.filter(job => job.state === state).length;
    return n > 1 ? `${state} ${n}` : state;
  }

  const isActivity=m=>m.recipient==='@activity'||/^ACF-\d+ · /.test(m.body);
  function matches(message) {
    if (filter === 'all') return true;
    if (filter === 'you') return message.sender === '@you' || message.recipient === '@you' || message.recipient === '@all';
    if (filter === 'activity') return isActivity(message);
    if (filter === 'auto') return !!message.runtime;
    return message.sender === filter || message.recipient === filter || (message.recipient === '@all' && message.sender !== filter);
  }

  function chat(agents) {
    const names = new Map(agents.map(a => [a.id,a.name]));
    names.set('@you','You');
    names.set('@all','Everyone');
    names.set('@activity','Team activity');
    const box = el('section','ag-chat');
    const note = el('small','','Shared history on this computer. Automatic replies are untrusted CLI notes, not task results or approvals.');
    note.role = 'status';
    const filters = el('div','ag-filters');
    filters.setAttribute('role','toolbar');
    filters.ariaLabel = 'Message filters';
    const filterButtons = [
      ['all','Everyone'],
      ['you','To me'],
      ['auto','Auto-replies'],['activity','Activity'],
    ].map(([id,label]) => {
      const node = button(label, () => { filter = id; selected = id === 'all' || id === 'you' || id === 'auto' || id === 'activity' ? selected : id; paint(); }, 'ag-filter');
      node.dataset.filter = id;
      return node;
    });
    const wiki=button('',async()=>{
      const result=await api.agents('journal',true);
      if(result.path)openFile(result.path);
      updateJournal(result);
    },'ag-link');
    wiki.append(codicon('book'));
    const pause=button('',async()=>updateJournal(await api.agents('journal',false)),'ag-link');
    pause.append(codicon('debug-pause'));
    pause.title=pause.ariaLabel='Pause wiki documentation';
    function updateJournal(result){
      pause.hidden=!result.enabled;
      wiki.title=wiki.ariaLabel=result.enabled?'Open team wiki':'Document shared chat and tickets in the project wiki';
      wiki.classList.toggle('ag-writing',result.enabled);
      box.dataset.journal=result.enabled?'on':'off';
    }
    pause.hidden=true;
    api.agents('journal').then(updateJournal).catch(()=>{wiki.hidden=true});
    filters.append(...filterButtons,wiki,pause);
    const log = el('div','ag-log');
    log.role = 'log';
    log.ariaLabel = 'Project messages';
    const address = el('label','ag-address','To');
    const to = el('select');
    to.ariaLabel = 'Recipient';
    to.add(new Option('Choose recipient',''));
    for (const agent of agents) to.add(new Option(`${agent.name} · ${agent.kind}`, agent.id));
    to.add(new Option('Everyone','@all'));
    to.value = target;
    address.append(to);
    const input = el('textarea');
    input.ariaLabel = 'Message';
    input.placeholder = 'Write a project message';
    input.rows = 2;
    input.maxLength = 4000;
    input.value = draft;
    const launch = button('Start session',async () => {
      const agent = agents.find(a => a.id === to.value);
      if (!agent?.start) return;
      const cmd = await api.agents('start',agent.id);
      await start(cmd.command,cmd.title);
    });
    launch.title = 'Open the selected agent in a terminal without sending the draft';
    address.append(launch);
    const templates = el('div','ag-templates');
    for (const [label, text] of TEMPLATES) {
      templates.append(button(label, () => {
        input.value = [input.value, text].filter(Boolean).join('\n\n');
        update();
        input.focus();
      }, 'ag-filter'));
    }
    const bar = el('div','ag-submit');
    const count = el('small');
    const send = button('Send', async () => {
      if (!to.value || !input.value.trim() || input.disabled) return;
      input.disabled = to.disabled = send.disabled = true;
      try {
        await api.agents('send',to.value,input.value);
        input.value = draft = '';
        note.textContent = 'Sent to ' + names.get(to.value) + ' · shared history';
        await poll();
      } catch (err) { note.textContent = err.message; }
      finally { input.disabled = to.disabled = false; update(); input.focus(); }
    },'text primary');
    send.title = 'Send (Ctrl+Enter or Command+Enter)';
    function update() {
      draft = input.value;
      target = to.value;
      launch.hidden = !agents.find(a => a.id === target)?.start;
      count.textContent = draft.length + ' / 4000';
      send.disabled = input.disabled || !draft.trim() || !target;
      send.ariaLabel = target === '@all' ? 'Send to all' : 'Send'; send.replaceChildren(codicon('send'),document.createTextNode(send.ariaLabel));
    }
    input.oninput = to.onchange = update;
    input.onkeydown = e => {
      if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        send.click();
      }
    };
    update();
    bar.append(count,send);
    const wake = el('div','ag-wake');
    const info = el('small');
    let enabled = false;
    const toggle = button('Automatic replies',async () => {
      await api.agents('wake',!enabled);
      await poll();
    }, 'text');
    toggle.title = 'New messages go to the assigned AI CLI in a fresh session. Usage may count against your plan.';
    const retry = button('Retry',async () => { await api.agents('retry'); await poll(); }, 'text');
    retry.hidden = true;
    wake.append(toggle,retry,info);
    const jobs = el('div','ag-jobs');
    jobs.ariaLabel = 'Reply queue';
    const heading = el('div');
    heading.append(el('h2','','Team chat'),wake,jobs);
    box.append(heading,note,filters,log,address,templates,input,bar);
    let after = 0, loading = false, history = [];

    function paintFilters() {
      for (const node of filterButtons) node.classList.toggle('on', node.dataset.filter === filter);
      if (!['all','you','auto','activity'].includes(filter)) {
        for (const node of filterButtons) node.classList.remove('on');
      }
    }

    function paintJobs() {
      jobs.replaceChildren();
      const open = board.jobs || [];
      if (!open.length) return;
      jobs.append(el('strong','','Reply queue'));
      for (const job of open) {
        const row = el('button','ag-job','');
        row.type = 'button';
        row.dataset.state = job.state;
        row.textContent = `${names.get(job.agent) || job.agent} · ${job.state} · message ${job.message}`;
        row.onclick = () => { filter = job.agent; selected = job.agent; paint(); };
        jobs.append(row);
      }
    }

    function paintTeam() {
      for (const item of body.querySelectorAll('.ag-item')) {
        const id = item.dataset.id;
        const chip = item.querySelector('.queue');
        if (!chip) continue;
        const label = jobLabel(id);
        chip.textContent = label;
        chip.hidden = !label;
        chip.dataset.state = label.split(' ')[0] || '';
        item.classList.toggle('current', selected === id || filter === id);
      }
    }

    function rowFor(m) {
      const row = el('article', [m.sender === '@you' ? 'mine' : '', m.runtime ? 'auto' : ''].filter(Boolean).join(' '));
      if(isActivity(m)){
        row.classList.add('ag-activity');
        row.append(codicon('pulse'));
      }
      const stamp = new Date(m.sent).toLocaleString() + (m.runtime ? ' · Untrusted auto-reply via '+m.runtime : '');
      row.append(el('strong','',(names.get(m.sender)||m.sender)+' → '+(names.get(m.recipient)||m.recipient)),
        el('small','',stamp),el('div','',m.body));
      if (m.sender !== '@you' && names.has(m.sender)) {
        row.append(button('Reply',() => { to.value = m.sender; update(); input.focus(); },'ag-link'));
      }
      row.append(button('Hand off',async () => {
        const id = m.body.match(/\b[a-f0-9]{7,40}\b/i)?.[0];
        const report = id ? await api.agents('review',id.toLowerCase()) : '';
        const forwarding = 'From ' + (names.get(m.sender) || m.sender) + ' · message ' + m.id +
          '\n' + m.body + (report ? '\n\n' + report : '');
        if (input.value.length + forwarding.length + 2 > input.maxLength) return status('Draft too long. Shorten it before forwarding.');
        input.value = [input.value,forwarding].filter(Boolean).join('\n\n');
        const mentioned = agents.find(agent => agent.id !== m.sender && new RegExp('\\b'+agent.id+'\\b|\\b'+agent.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','i').test(m.body));
        to.value = mentioned?.id || (/\bui[ -]?qa\b/i.test(m.body) && names.has('uiqa') ? 'uiqa' : '');
        update();
        note.textContent = 'Review the draft and choose a recipient before sending.';
        to.focus();
      },'ag-link'));
      return row;
    }

    function paint() {
      paintFilters();
      paintJobs();
      paintTeam();
      const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
      const shown=history.filter(matches);
      const stamp=filter+'-'+shown.length+'-'+(shown.at(-1)?.id||0);
      if(log.dataset.stamp===stamp)return;
      log.dataset.stamp=stamp;
      log.replaceChildren(...shown.map(rowFor));
      if (follow) log.scrollTop = log.scrollHeight;
    }

    async function poll() {
      if (loading || !box.isConnected || !box.getClientRects().length) return;
      loading = true;
      try {
        const page = await api.agents('read',after);
        const w = page.wake || {};
        board = w;
        enabled = !!w.enabled;
        toggle.textContent = enabled ? 'Pause auto-replies' : 'Enable auto-replies';
        retry.hidden = !(w.waiting || w.failed);
        info.textContent = [enabled ? 'On' : 'Off',w.running && w.running+' responding',w.queued && w.queued+' queued',
          w.waiting && w.waiting+' waiting for CLI sign-in',w.failed && w.failed+' failed'].filter(Boolean).join(' · ');
        history.push(...page.messages);
        after = page.after;
        note.textContent = (box.dataset.journal==='on'?'Shared chat and ticket activity are recorded in the project wiki. ':'Local team history. ')+'Automatic replies do not confirm completion.';
        paint();
        if (page.more) setTimeout(poll,0);
        const latest = await api.agents('list');
        const key = JSON.stringify(latest.agents.map(a => [a.id,a.name,a.role,a.persona,a.kind,a.installed]));
        if (rosterKey && key !== rosterKey) refresh();
        rosterKey = key;
      } catch (err) { note.textContent = err.message; }
      finally { loading = false; }
    }
    timer = setInterval(poll,2500);
    setTimeout(poll,0);
    paintFilters();
    return box;
  }

  function draw(state) {
    clearInterval(timer);
    const {agents,tools,missing,trusted,problem} = state;
    rosterKey = JSON.stringify(agents.map(a => [a.id,a.name,a.role,a.persona,a.kind,a.installed]));
    const parts = [];
    if (problem) parts.push(el('p','ag-warn',problem));
    if (agents.length) parts.push(trusted ? chat(agents) : el('p','ag-empty','Trust this folder to use project messages.'));
    const list = el('ul','ag-list');
    list.ariaLabel = 'Agents';
    for (const a of agents) {
      const persona = state.personas.find(p => p.id === a.persona);
      const summary = [persona?.name===a.name?'':persona?.name,a.role].filter(Boolean).join(' · ') || a.kind;
      const li = el('li');
      const active = selected === a.id || filter === a.id;
      const row = button('',() => {
        selected = selected === a.id && filter === a.id ? '' : a.id;
        filter = selected || 'all';
        draw(state);
        body.querySelector('.ag-chat textarea')?.focus();
      },'ag-item'+(active?' current':''));
      row.dataset.id = a.id;
      row.ariaExpanded = String(selected === a.id);
      row.title = a.name + ' · ' + summary;
      const queue = el('span','queue', jobLabel(a.id));
      queue.hidden = !queue.textContent;
      queue.dataset.state = (queue.textContent.split(' ')[0] || '');
      row.append(codicon(({claude:'comment',cursor:'sparkle',codex:'code'})[a.kind] || 'person'),
        el('span','name',a.name),queue,el('span','role',summary));
      const line=el('div','ag-provider-row');
      const cli=el('select','ag-provider');
      cli.ariaLabel='CLI for '+a.name;
      const names={codex:'Codex',claude:'Claude Code',cursor:'Cursor'};
      const choices=[...tools].sort((x,y)=>Number(y.found)-Number(x.found));
      for(const t of choices){
        const supported=!persona || Object.hasOwn(names,t.id);
        const option=new Option((names[t.id]||t.command)+(!t.found?' · missing':!supported?' · unavailable':''),t.id);
        option.disabled=!supported||!t.found;
        cli.add(option);
      }
      if(!tools.some(t=>t.id===a.kind))cli.add(new Option(a.kind,a.kind));
      cli.value=a.kind;
      cli.disabled=!trusted||!!a.command;
      cli.title=a.command?'Custom command set in roster':'Change agent for '+a.name+' · applies to the next session';
      cli.onchange=async()=>{
        const chosen=cli.value;
        cli.disabled=true;
        const scroll=body.querySelector('.ag-team')?.scrollTop||0;
        try{
          await api.agents('provider',a.id,chosen);
          await refresh();
          const team=body.querySelector('.ag-team');
          if(team){
            team.scrollTop=scroll;
            team.querySelector('[data-id="'+a.id+'"] + select')?.focus({preventScroll:true});
          }
          status(a.name+' will use '+(names[chosen]||chosen)+' next session');
        }catch(err){cli.value=a.kind;cli.disabled=false;report(err)}
      };
      line.append(row,cli);
      li.append(line);
      if (selected === a.id) {
        const details = el('div','ag-detail');
        const actions = el('div','ag-row');
        if (trusted) actions.append(button('Message',() => {
          target = a.id;
          draw(state);
          body.querySelector('textarea')?.focus();
        },'text primary'));
        if (a.start) actions.append(button('Start',async () => {
          const cmd = await api.agents('start',a.id);
          await start(cmd.command,cmd.title);
        }, 'text'));
        if (a.url) actions.append(button('Open session',() => openUrl(a.url), 'text'));
        details.append(el('p','ag-meta',a.id+' · '+a.kind+' · '+(a.installed?'tool found':'tool missing')),actions);
        const label = el('label','ag-persona','Persona');
        const picker = el('select');
        picker.ariaLabel = 'Persona for ' + a.name;
        picker.disabled = !trusted;
        picker.add(new Option('Use assignment only',''));
        for (const p of state.personas) picker.add(new Option(p.name,p.id));
        picker.value = a.persona;
        picker.onchange = async () => {
          picker.disabled = true;
          try {
            const latest = await api.agents('list');
            if (latest.problem || !latest.agents.some(item => item.id === a.id)) throw Error('Roster changed. Refresh the team.');
            await api.agents('save',{...latest,agents:latest.agents.map(item => item.id === a.id ? {...item,persona:picker.value} : item)});
            await refresh();
          } catch (err) { picker.value = a.persona; picker.disabled = false; report(err); }
        };
        label.append(picker);
        details.prepend(label);
        if (persona) {
          const brief = el('details','ag-brief');
          brief.append(el('summary','',persona.role),el('p','',persona.charter));
          label.after(brief);
        }
        li.append(details);
      }
      list.append(li);
    }
    parts.push(el('h2','ag-sub','Team · '+agents.length),list);
    const actions = el('div','ag-actions');
    if (!problem) actions.append(button(missing?'Create roster':'Add agent',async () => {
      const name = await ask('Name of the agent');
      if (!name) return;
      const kind = await ask('Agent CLI ('+tools.map(t=>t.id).join(', ')+')',tools.find(t=>t.found)?.id||'other');
      if (!kind) return;
      await api.agents('save',{title:state.title,circus:state.circus,agents:[...agents,{name,kind}]});
      await refresh();
    }, 'text'));
    if (!missing) actions.append(button('Open roster',() => openFile('.atelier/agents.json'),'ag-link'));
    const badges = el('div','ag-tools');
    for (const tool of tools) {
      const badge = el('span','ag-tool'+(tool.found?' on':''),tool.command);
      badge.title = tool.found ? 'Installed' : 'Missing';
      badges.append(badge);
    }
    parts.push(actions,el('h2','ag-sub','Local tools'),badges);
    const team = el('div','ag-team');
    const first = parts[0]?.classList.contains('ag-chat') ? parts.shift() : null;
    team.append(...parts);
    if (trusted) {
      const checks = el('section','ag-checks');
      team.append(checks);
      api.agents('reviews').then(entries => {
        if (!entries.length) return;
        checks.append(el('h2','ag-sub','Saved checks'));
        const rows = [...entries].sort((a,b) => String(b.at).localeCompare(String(a.at)));
        for (const row of rows) {
          const item = el('article', row.current ? 'current' : 'stale');
          const result = el('p','',row.result);
          const folder = String(row.cwd || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
          const stamp = el('small','',new Date(row.at).toLocaleString() + (row.current ? ' · current checkout' : ' · historical') + (folder ? ' · '+folder : ''));
          const rerun = button('Recheck',async () => {
            rerun.disabled = true;
            result.textContent = 'Running tests, build and browser checks…';
            try {
              result.textContent = await api.agents('recheck',row.id);
              stamp.textContent = new Date().toLocaleString();
            } catch (err) { result.textContent = err.message; }
            finally { rerun.disabled = false; }
          }, 'text');
          const attach = button('Attach checks',async () => {
            const summary = await api.agents('review',row.id);
            const field = body.querySelector('.ag-chat textarea');
            if (!field || !summary) return;
            if (field.value.length + summary.length + 2 > field.maxLength) return status('Shorten the draft before attaching checks.');
            field.value = [field.value,summary].filter(Boolean).join('\n\n');
            field.dispatchEvent(new Event('input'));
            field.focus();
          }, 'text');
          item.append(attach);
          item.append(el('strong','',row.page+' · '+row.id.slice(0,7)),stamp,result,rerun);
          checks.append(item);
        }
      }).catch(report);
    }
    body.replaceChildren(...(first ? [team,first] : [team]));
  }

  async function refresh() {
    const current = ++version;
    try {
      const state = await api.agents('list');
      if (current === version) draw(state);
      return state;
    } catch (err) {
      if (current === version) body.replaceChildren(el('p','ag-warn',err.message));
    }
  }
  return {refresh,chat:()=>{
    filter='all';
    body.querySelector('[data-filter="all"]')?.click();
    body.querySelector('.ag-chat textarea')?.focus();
  },dispose:()=>{ ++version; clearInterval(timer); },focus:()=>body.querySelector('.ag-item, .text')?.focus()};
}
