// Your checks. Three views, each with its own URL so the phone's back button works:
//   /dashboard                              start a check (the form is check-form.js)
//   /dashboard?check=<id>                   one hackathon: stats, then projects ranked by what to look at first
//   /dashboard?check=<id>&project=<slug>    one project: its evidence cards, strongest first, with the proof
// Works signed in or not; the server only ever returns this browser's (or this account's) checks.
document.addEventListener('DOMContentLoaded', function () {
    const $ = (id) => document.getElementById(id);
    const signedIn = document.body.dataset.signedIn === 'true';
    document.querySelectorAll('.signed-in-only').forEach((el) => { el.hidden = !signedIn; });
    document.querySelectorAll('.signed-out-only').forEach((el) => { el.hidden = signedIn; });

    const views = { new: $('new-check-view'), check: $('check-view'), project: $('project-view') };
    const nav = $('hv-nav');
    const menuButton = document.querySelector('.hv-menu-button');
    const scrim = document.querySelector('.hv-scrim');
    const checksList = document.querySelector('.hv-checks');
    const refreshButton = $('refresh-button');
    const removeButton = $('remove-check-button');
    const search = $('project-search');
    const settings = $('check-settings');

    let current = null;      // id of the open check
    let data = null;         // its report, as last loaded
    let busy = false;        // a refresh is running
    let filter = 'review';   // which projects the list shows
    let shown = PAGE;        // how many of them
    let listScroll = 0;      // where the list was, to come back to it
    let renderedProject = null; // what the project view shows, so a reload doesn't close open code

    // ---------- Menu: a drawer on phones ----------

    function setMenu(open) {
        nav.classList.toggle('open', open);
        scrim.hidden = !open;
        menuButton.setAttribute('aria-expanded', String(open));
        if (open) nav.querySelector('a')?.focus();
    }
    menuButton.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
    scrim.addEventListener('click', () => setMenu(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); menuButton.focus(); } });

    document.querySelector('.sign-out-button')?.addEventListener('click', async () => {
        await fetch('/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
        window.location.href = '/';
    });

    // ---------- Routing ----------

    const checkUrl = (id) => `/dashboard?check=${encodeURIComponent(id)}`;
    const projectUrl = (id, link) => `${checkUrl(id)}&project=${encodeURIComponent(slugOf(link))}`;

    function go(url, state = {}) {
        if (url !== location.pathname + location.search) history.pushState(state, '', url);
        route();
    }

    // Links within the dashboard change the view without reloading the page.
    document.addEventListener('click', (e) => {
        const a = e.target.closest('a[data-route]');
        if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (a.dataset.route === 'project' && !views.check.hidden) listScroll = window.scrollY;
        go(a.getAttribute('href'), { fromList: a.dataset.route === 'project' });
    });
    window.addEventListener('popstate', route);

    function show(name) {
        for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
        setMenu(false);
        if (name !== 'check' && settings.open) settings.close();
        nav.querySelectorAll('[aria-current]').forEach((el) => el.removeAttribute('aria-current'));
        const active = name === 'new' ? nav.querySelector('[data-nav="new"]') : nav.querySelector(`[data-check-id="${CSS.escape(current || '')}"]`);
        active?.setAttribute('aria-current', 'page');
    }

    async function route() {
        const params = new URLSearchParams(location.search);
        const id = params.get('check');
        const project = params.get('project');
        if (!id) {
            current = null;
            data = null;
            show('new');
            document.title = 'New check - HackVerify';
            return;
        }
        if (id !== current || !data) {
            await openCheck(id);
            return;
        }
        showFromUrl();
    }

    function showFromUrl() {
        const slug = new URLSearchParams(location.search).get('project');
        const p = slug && data ? data.projects.find((x) => slugOf(x.project_link) === slug) : null;
        if (p) {
            const fresh = views.project.hidden;
            show('project');
            renderProject(p, true);
            if (fresh) window.scrollTo(0, 0);
            document.title = `${projectName(p)} - HackVerify`;
        } else {
            const fresh = views.check.hidden;
            show('check');
            renderedProject = null;
            if (fresh) window.scrollTo(0, listScroll);
            if (data) document.title = `${data.name} - HackVerify`;
        }
    }

    $('project-back').addEventListener('click', (e) => {
        e.preventDefault();
        // Back to the list as it was, scrolled where it was.
        if (history.state && history.state.fromList) history.back();
        else go(checkUrl(current));
    });

    // ---------- Your checks ----------

    async function loadChecks() {
        try {
            const response = await fetch('/api/checks', { credentials: 'include' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const checks = await response.json();
            checksList.innerHTML = checks.length ? '' : '<li class="hv-nav-note">No checks yet.</li>';
            for (const check of checks) {
                const li = document.createElement('li');
                const a = document.createElement('a');
                a.href = checkUrl(check.id);
                a.dataset.route = 'check';
                a.dataset.checkId = check.id;
                const initial = document.createElement('span');
                initial.className = 'hv-check-initial';
                initial.setAttribute('aria-hidden', 'true');
                initial.textContent = (check.name || '?').charAt(0).toUpperCase();
                const text = document.createElement('span');
                text.className = 'hv-check-text';
                const name = document.createElement('span');
                name.className = 'hv-check-name';
                name.textContent = check.name;
                const host = document.createElement('span');
                host.className = 'hv-check-host';
                host.textContent = String(check.devpost_link || '').replace(/^https?:\/\//, '');
                text.append(name, host);
                a.append(initial, text);
                li.appendChild(a);
                checksList.appendChild(li);
            }
        } catch (error) {
            console.error('Error loading checks:', error);
            checksList.innerHTML = '<li class="hv-nav-note">Couldn’t load your checks.</li>';
        }
    }

    // ---------- One check ----------

    async function loadCheck(id) {
        const response = await fetch(`/api/checks/${encodeURIComponent(id)}`, { credentials: 'include' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || `Couldn't load this check (${response.status}).`);
        return result;
    }

    async function openCheck(id) {
        current = id;
        data = null;
        filter = 'review';
        shown = PAGE;
        listScroll = 0;
        search.value = '';
        renderedProject = null;
        resetRemoveButton();
        if (settings.open) settings.close();
        $('check-name').textContent = 'Loading...';
        $('check-period').textContent = '';
        $('project-list').innerHTML = '';
        $('list-note').textContent = '';
        setStatus('');
        show('check');

        let loaded;
        try {
            loaded = await loadCheck(id);
        } catch (error) {
            if (current !== id) return;
            $('check-name').textContent = 'Couldn’t open this check';
            setStatus(`<p class="hv-error">${DOT}<span>${escapeHtml(error.message)}</span></p>`);
            return;
        }
        if (current !== id) return;
        render(loaded);
        showFromUrl();

        // Pick up whatever is unfinished: a brand new hackathon, or a refresh someone left halfway.
        if (!loaded.last_scraped_at) {
            await refresh(id, { firstTime: true });
        } else if (loaded.pages_pending > 0 || loaded.commits_pending > 0 || loaded.team_pending > 0) {
            await finishRefresh(id, loaded);
        } else {
            watchCode(id);
        }
    }

    const setStatus = (html) => { $('live-status').innerHTML = html; };

    // ---------- Refresh: Devpost gallery, project pages, repos, teams, then the code comparison ----------

    async function refresh(id, { firstTime = false } = {}) {
        if (busy) return;
        busy = true;
        refreshButton.disabled = true;
        try {
            setStatus(`<p>${SPIN}<span>${firstTime ? 'First look at this hackathon. ' : ''}Reading the Devpost gallery...</span></p>`);
            const response = await fetch(`/api/checks/${encodeURIComponent(id)}/refresh`, { method: 'POST', credentials: 'include' });
            const result = await response.json().catch(() => ({}));
            // On cooldown someone refreshed this hackathon recently, so their results are already here.
            const cooldown = response.status === 429 && result.cooldown;
            if (!response.ok && !cooldown) throw new Error(result.error || `Reading Devpost failed (${response.status}).`);
            const loaded = await loadCheck(id);
            if (current === id) render(loaded);
            await runPending(id, loaded, cooldown ? result.error : result.message);
        } catch (error) {
            console.error('refresh error:', error);
            if (current === id) setStatus(`<p class="hv-error">${DOT}<span>${escapeHtml(error.message)}</span></p>`);
        } finally {
            busy = false;
            refreshButton.disabled = false;
        }
    }

    async function finishRefresh(id, loaded) {
        if (busy) return;
        busy = true;
        refreshButton.disabled = true;
        try {
            await runPending(id, loaded, 'Picking up where the last refresh stopped.');
        } catch (error) {
            console.error('refresh error:', error);
            if (current === id) setStatus(`<p class="hv-error">${DOT}<span>${escapeHtml(error.message)}</span></p>`);
        } finally {
            busy = false;
            refreshButton.disabled = false;
        }
    }

    // The batched steps, only as far as they still have work. The list fills in as each step finishes.
    async function runPending(id, loaded, lead) {
        const say = (text, done, total) => {
            if (current !== id) return;
            setStatus(`<p>${SPIN}<span>${lead ? escapeHtml(lead) + ' ' : ''}${text}</span>${progress(done, total)}</p>`);
        };
        const slow = ' Devpost asked us to slow down, waiting a moment...';
        if (loaded.pages_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/github`, (done, total, waiting) => {
                say(`Reading project pages: ${done} of ${total}...${waiting ? slow : ''}`, done, total);
            });
            loaded = await loadCheck(id);
            if (current === id) render(loaded);
        }
        if (loaded.commits_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/history`, (done, total) => {
                say(`Checking repos on GitHub: ${done} of ${total}...`, done, total);
            });
            loaded = await loadCheck(id);
            if (current === id) render(loaded);
        }
        if (loaded.team_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/team`, (done, total, waiting, result) => {
                const what = result?.phase === 'profiles' ? 'Reading team members’ Devpost profiles'
                    : result?.phase === 'github' ? 'Reading team members’ GitHub repos'
                    : 'Comparing with team members’ older projects';
                say(`${what}: ${done} of ${total}...${waiting ? slow : ''}`, done, total);
            });
            loaded = await loadCheck(id);
            if (current === id) render(loaded);
        }
        if (current === id) setStatus(`<p class="hv-done">${DOT}<span>${lead ? escapeHtml(lead) + ' ' : ''}Done. ${loaded.project_count} projects checked.</span></p>`);
        watchCode(id);
    }

    // The code comparison runs in a GitHub Actions job for a few minutes; people can leave and come back.
    let watching = null;
    async function watchCode(id) {
        if (watching === id) return;
        watching = id;
        try {
            const started = await fetch(`/api/checks/${encodeURIComponent(id)}/similarity`, { method: 'POST', credentials: 'include' });
            let run = (await started.json().catch(() => ({}))).run;
            while (current === id && run && (run.status === 'queued' || run.status === 'running')) {
                $('code-run-status').innerHTML = codeRunHtml(run);
                await sleep(15000);
                const response = await fetch(`/api/checks/${encodeURIComponent(id)}/similarity`, { credentials: 'include' });
                run = (await response.json().catch(() => ({}))).run;
            }
            if (current === id) render(await loadCheck(id));
        } catch (error) {
            // The next visit picks it up again.
            console.error('code comparison status', error);
        } finally {
            if (watching === id) watching = null;
        }
    }

    refreshButton.addEventListener('click', () => { if (current) refresh(current); });

    // Two taps to remove, so a stray tap can't lose a check.
    function resetRemoveButton() {
        removeButton.dataset.armed = '';
        removeButton.textContent = 'Remove this check';
    }

    removeButton.addEventListener('click', async () => {
        if (!current) return;
        if (!removeButton.dataset.armed) {
            removeButton.dataset.armed = 'yes';
            removeButton.textContent = 'Tap again to remove it from your checks';
            return;
        }
        const response = await fetch(`/api/checks/${encodeURIComponent(current)}`, { method: 'DELETE', credentials: 'include' });
        if (response.ok) {
            settings.close();
            await loadChecks();
            go('/dashboard');
        } else {
            removeButton.textContent = 'Couldn’t remove it, please try again';
        }
    });

    // ---------- Hacking start, for this check only ----------

    // Settings open as a sheet. The banner's button goes straight to the start time.
    document.querySelectorAll('[data-open-settings]').forEach((button) => button.addEventListener('click', () => {
        if (!settings.open) settings.showModal();
        if (button.dataset.openSettings !== 'settings') $('hacking-start-input').focus();
    }));
    settings.querySelector('[data-close-settings]').addEventListener('click', () => settings.close());
    // A click on the dialog itself (not its body) is a click on the backdrop.
    settings.addEventListener('click', (e) => { if (e.target === settings) settings.close(); });
    settings.addEventListener('close', resetRemoveButton);

    $('hacking-start-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = $('hacking-start-input');
        const note = $('hacking-start-note');
        const saveButton = event.target.querySelector('button');
        const id = current;
        if (!id || !input.value) return;
        saveButton.disabled = true;
        try {
            const response = await fetch(`/api/checks/${encodeURIComponent(id)}/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ hacking_start: new Date(input.value).toISOString() }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'Could not save the start time.');
            const loaded = await loadCheck(id);
            if (current === id) render(loaded);
        } catch (error) {
            note.classList.add('needs-confirm');
            note.textContent = error.message;
        } finally {
            saveButton.disabled = false;
        }
    });

    $('team-size-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = $('team-size-input');
        const note = $('team-size-note');
        const saveButton = event.target.querySelector('button');
        const id = current;
        if (!id) return;
        saveButton.disabled = true;
        try {
            const response = await fetch(`/api/checks/${encodeURIComponent(id)}/team-size`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ max_team_size: input.value.trim() === '' ? null : Number(input.value.trim()) }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'Could not save the team size.');
            const loaded = await loadCheck(id);
            if (current === id) render(loaded);
        } catch (error) {
            note.textContent = error.message;
        } finally {
            saveButton.disabled = false;
        }
    });

    // ---------- Search and filters ----------

    search.addEventListener('input', () => { shown = PAGE; renderList(); });
    document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
        filter = button.dataset.filter;
        shown = PAGE;
        if (search.value) search.value = '';
        renderList();
        if (button.classList.contains('hv-stat')) $('project-list').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));

    // ---------- "Was this disclosed?" ----------

    const reviewKey = (link, key) => `${link}\n${key}`;
    let answers = new Map();
    const answerFor = (p, f) => answers.get(reviewKey(p.project_link, f.key)) || null;

    async function saveAnswer(p, f, answer) {
        const key = reviewKey(p.project_link, f.key);
        const before = answers.get(key) || null;
        if (answer) answers.set(key, answer); else answers.delete(key);
        renderProject(p, false);
        renderList();
        try {
            const response = await fetch(`/api/checks/${encodeURIComponent(current)}/reviews`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ project_link: p.project_link, finding: f.key, answer }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } catch (error) {
            console.error('saving answer', error);
            if (before) answers.set(key, before); else answers.delete(key);
            renderProject(p, false);
            renderList();
        }
    }

    // ---------- Rendering: the hackathon ----------

    function render(loaded) {
        data = loaded;
        answers = new Map((loaded.reviews || []).map((r) => [reviewKey(r.project_link, r.finding), r.answer]));
        const projects = loaded.projects || [];

        $('check-name').textContent = loaded.name;
        const devpost = $('check-devpost');
        devpost.href = loaded.devpost_link;
        devpost.textContent = loaded.devpost_link.replace(/^https?:\/\//, '');
        $('check-period').textContent = loaded.datesandtimes
            ? `${fmtDay(loaded.hacking_start || loaded.datesandtimes[0])} to ${fmtDay(loaded.datesandtimes[1])}`
            : 'Dates not known yet';

        $('start-banner').hidden = !(loaded.hacking_start && !loaded.hacking_start_confirmed);
        $('start-banner-time').textContent = loaded.hacking_start ? fmt(loaded.hacking_start) : '';

        const checked = projects.filter((p) => p.state !== 'pending').length;
        $('stat-checked').textContent = checked;
        $('stat-checked-label').textContent = checked < projects.length ? `of ${projects.length} projects checked` : 'projects checked';
        $('stat-findings').textContent = projects.filter(isFlagged).length;
        $('stat-norepo').textContent = loaded.no_github_count ?? 0;

        $('code-run-status').innerHTML = codeRunHtml(loaded.code_run);

        // Settings
        const startInput = $('hacking-start-input');
        const startNote = $('hacking-start-note');
        startInput.value = loaded.hacking_start ? toLocalInputValue(loaded.hacking_start) : '';
        startNote.classList.toggle('needs-confirm', !loaded.hacking_start_confirmed && !!loaded.hacking_start);
        startNote.textContent = !loaded.hacking_start ? ''
            : loaded.hacking_start_confirmed ? 'Set by you. Repos created or first committed before this time are flagged.'
            : 'Please check this. It’s when Devpost submissions opened, which can be later than when hacking really began.';
        $('team-size-input').value = loaded.max_team_size ?? '';
        $('team-size-note').textContent = loaded.max_team_size
            ? `Teams of more than ${loaded.max_team_size} are listed under Eligibility.` : '';
        let read = `Devpost last read ${loaded.last_scraped_at ? fmt(loaded.last_scraped_at) : 'never'}.`;
        if (loaded.judging_end) read += ` Judging ends ${fmt(loaded.judging_end)}${loaded.judging_from_devpost ? '' : ' (assumed: 48 hours after the deadline)'}.`;
        if (loaded.refresh_available_at) read += ` It can be read again after ${new Date(loaded.refresh_available_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
        $('last-read').textContent = read;

        renderList();
        if (!views.project.hidden) showFromUrl();
    }

    // Strongest open lead first. A finding the judge marked as disclosed no longer counts toward the rank.
    function rank(p) {
        const open = leads(p).filter((f) => answerFor(p, f) !== 'yes');
        const count = (s) => open.filter((f) => f.strength === s).length;
        return {
            open,
            resolved: isFlagged(p) && open.length === 0,
            key: [isFlagged(p) ? 0 : 1, open.length ? 0 : 1, open.length ? STRENGTH_ORDER[open[0].strength] : 9, -count('strong'), -count('medium'), -open.length],
        };
    }

    function ranked(projects) {
        const withRank = projects.map((p, i) => ({ p, i, r: rank(p) }));
        withRank.sort((a, b) => {
            for (let k = 0; k < a.r.key.length; k++) if (a.r.key[k] !== b.r.key[k]) return a.r.key[k] - b.r.key[k];
            return a.i - b.i;
        });
        return withRank;
    }

    function renderList() {
        if (!data) return;
        const projects = data.projects || [];
        const query = search.value.trim().toLowerCase();
        const working = data.pages_pending || data.commits_pending || data.team_pending;
        const counts = {
            review: projects.filter(isFlagged).length,
            all: projects.length,
            norepo: projects.filter((p) => p.state === 'no_github').length,
            eligibility: projects.filter((p) => eligibilityIssues(p).length).length,
        };
        document.querySelectorAll('[data-count]').forEach((el) => { el.textContent = counts[el.dataset.count]; });
        document.querySelectorAll('.hv-chip[data-filter]').forEach((el) => el.setAttribute('aria-pressed', String(!query && el.dataset.filter === filter)));
        document.querySelector('.hv-filters').classList.toggle('searching', !!query);

        let list;
        let note;
        if (query) {
            // Searching for sponsor tech says, on each row, whether the code shows it.
            list = ranked(projects.filter((p) => searchText(p).includes(query))).map((x) => {
                const check = (x.p.built_with?.checks || []).find((c) => c.name.toLowerCase().includes(query) || c.tag.toLowerCase().includes(query));
                return check ? { ...x, why: sponsorLine(check, x.p.built_with.repo) } : x;
            });
            note = `${list.length === 1 ? '1 project matches' : `${list.length} projects match`} “${search.value.trim()}”.`;
        } else if (filter === 'norepo') {
            list = projects.filter((p) => p.state === 'no_github').map((p, i) => ({ p, i, r: rank(p) }));
            note = 'These projects have no GitHub link on their Devpost page, so their code couldn’t be checked.';
        } else if (filter === 'eligibility') {
            // Here the row says only what's wrong for eligibility, not the project's findings.
            list = projects.filter((p) => eligibilityIssues(p).length).map((p, i) => ({ p, i, r: rank(p), why: eligibilityIssues(p).join('; '), only: true }));
            note = 'Projects with no repo or one nobody can open, a demo link that doesn’t load, or a team over the size limit you set. Demo links are checked with the code comparison.';
        } else if (filter === 'all') {
            list = ranked(projects);
            note = 'Projects with findings first, then everything else in gallery order.';
        } else {
            list = ranked(projects.filter(isFlagged));
            note = list.length ? 'Strongest leads first. These are leads, not verdicts: older code is fine if the team disclosed it.' : '';
        }
        $('list-note').textContent = note;

        const el = $('project-list');
        if (list.length === 0) {
            const empty = query ? 'No project, team member or repo matches that.'
                : !data.last_scraped_at || working ? 'Nothing yet, still checking.'
                : filter === 'norepo' ? 'Every project has a GitHub link.'
                : filter === 'eligibility' ? 'No eligibility issues found.'
                : filter === 'review' ? 'Nothing found. No project has a finding worth a look.'
                : 'No projects yet.';
            el.innerHTML = `<li class="hv-empty">${escapeHtml(empty)}</li>`;
            return;
        }
        el.innerHTML = list.slice(0, shown).map(({ p, r, why, only }) => projectItem(p, r, why, only)).join('') +
            (list.length > shown ? `<li class="hv-show-more-row"><button type="button" class="hv-button hv-button-quiet hv-show-more">Show ${Math.min(PAGE, list.length - shown)} more of ${list.length - shown}</button></li>` : '');
        el.querySelector('.hv-show-more')?.addEventListener('click', () => { shown += PAGE; renderList(); });
    }

    // extra: a line to add under the usual one; only: show it instead of the findings.
    function projectItem(p, r, extra, only) {
        const top = r.open[0];
        const others = leads(p).length - (top ? 1 : 0);
        let badge;
        let why;
        let tone = '';
        let also = '';
        if (r.resolved) {
            badge = '<span class="hv-badge s-ok">Disclosed</span>';
            why = `${leads(p).length} finding${leads(p).length === 1 ? '' : 's'}, all marked as disclosed`;
            tone = 'resolved';
        } else if (top) {
            badge = `<span class="hv-badge s-${top.strength}">${STRENGTH_LABELS[top.strength]}</span>`;
            if (answerFor(p, top) === 'no') also = '<span class="hv-tag">Not disclosed</span>';
            why = headline(top, p);
            tone = `s-${top.strength}`;
        } else if (p.state === 'no_github') {
            badge = '<span class="hv-badge">No repo</span>';
            why = 'No GitHub link on the Devpost page';
        } else if (p.state === 'pending') {
            badge = '<span class="hv-badge s-pending">Checking</span>';
            why = 'Still checking';
        } else {
            badge = '<span class="hv-badge">Clear</span>';
            why = 'Nothing found';
        }
        const chevron = '<svg class="hv-chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        const href = escapeHtml(projectUrl(current, p.project_link));
        if (only) return `<li><a class="hv-project s-medium" href="${href}" data-route="project">
            <span class="hv-project-badge"><span class="hv-badge s-medium">Check</span></span>
            <span class="hv-project-main"><span class="hv-project-name">${escapeHtml(projectName(p))}</span>
            <span class="hv-project-why">${escapeHtml(extra)}</span></span>
            <span class="hv-project-side">${chevron}</span>
        </a></li>`;
        return `<li><a class="hv-project ${tone}" href="${href}" data-route="project">
            <span class="hv-project-badge">${badge}</span>
            <span class="hv-project-main">
                <span class="hv-project-name">${escapeHtml(projectName(p))}${also}</span>
                <span class="hv-project-why">${escapeHtml(why)}</span>
                ${extra ? `<span class="hv-project-why hv-project-why-extra">${escapeHtml(extra)}</span>` : ''}
            </span>
            <span class="hv-project-side">${!r.resolved && others > 0 ? `<span class="hv-project-more" title="${others} more finding${others === 1 ? '' : 's'}">+${others}<span class="hv-visually-hidden"> more finding${others === 1 ? '' : 's'}</span></span>` : ''}${chevron}</span>
        </a></li>`;
    }

    // What search looks through: the project's name and team, its repo, and the repos and projects its findings name.
    function searchText(p) {
        const parts = [p.title, slugOf(p.project_link), p.github_link && p.github_link.replace('https://github.com/', ''), ...(p.members || [])];
        for (const f of p.flags) {
            const d = f.details || {};
            parts.push(d.repo, d.repo_name, d.parent, d.older_name, d.other_project_title, ...(d.members || []));
        }
        for (const c of p.built_with?.checks || []) parts.push(c.tag, c.name);
        return parts.filter(Boolean).join('\n').toLowerCase();
    }

    // ---------- Rendering: one project ----------

    function renderProject(p, fromRoute) {
        // Reloads while someone reads (the refresh steps) only redraw when something changed, so open code stays open.
        const signature = JSON.stringify([p.project_link, p.flags, p.state, p.history, p.built_with, p.eligibility, [...answers].filter(([k]) => k.startsWith(p.project_link + '\n'))]);
        if (fromRoute && renderedProject === signature) return;
        renderedProject = signature;

        $('project-title').textContent = projectName(p);
        $('project-tagline').textContent = p.tagline || '';
        $('project-tagline').hidden = !p.tagline;
        $('project-team').innerHTML = p.members && p.members.length ? `<span class="hv-team-label">Team</span>${p.members.map(member).join('')}` : '';
        $('project-devpost').href = p.project_link;
        $('project-github').hidden = !p.github_link;
        if (p.github_link) $('project-github').href = p.github_link;
        $('project-back').href = checkUrl(current);
        $('project-back-label').textContent = data ? data.name : 'All projects';

        const box = $('project-evidence');
        // Leads first (strongest first, as the server sorts them), then context.
        const cards = [...p.flags.filter(isLead), ...p.flags.filter((f) => !isLead(f))];
        const notesFrom = p.flags.filter(isLead).length;
        let html = notesFrom ? '<h2 class="hv-section-title" id="hv-sec-evidence">Evidence, strongest first</h2>'
            : `<div class="hv-empty${p.state === 'pending' || p.state === 'no_github' ? '' : ' hv-empty-clear'}">${escapeHtml(p.state === 'pending' ? 'Still checking this project.'
                : p.state === 'no_github' ? 'No GitHub link on the Devpost page, so the code couldn’t be checked. Team members’ older projects were still compared, and nothing matched.'
                : 'Nothing found. The repo was checked, and nothing matched team members’ older work or other projects here.')}</div>`;
        cards.forEach((f, i) => {
            if (i === notesFrom) html += timeline(p.history, data) + sponsorSection(p) + eligibilitySection(p, data);
            if (i === notesFrom) html += '<h2 class="hv-section-title">Notes</h2>';
            html += card(p, f, i);
        });
        if (notesFrom === cards.length) html += timeline(p.history, data) + sponsorSection(p) + eligibilitySection(p, data);
        // Wide screens: the evidence, and beside it a summary that jumps to each part.
        box.innerHTML = `<div class="hv-project-layout"><div class="hv-project-col">${html}</div>${summary(p)}</div>`;

        wireTimeline(box);
        box.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
            const target = document.getElementById(b.dataset.jump);
            if (!target) return;
            target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
        }));
        cards.forEach((f, i) => {
            const el = box.querySelector(`[data-card="${i}"]`);
            el.querySelectorAll('[data-answer]').forEach((b) => b.addEventListener('click', () => {
                saveAnswer(p, f, answerFor(p, f) === b.dataset.answer ? null : b.dataset.answer);
            }));
            el.querySelectorAll('[data-file]').forEach((b) => b.addEventListener('click', () => toggleCode(b, f)));
        });
        // One tap from the list to the proof: the strongest card's closest code is open already.
        const first = box.querySelector('.hv-card [data-file]');
        if (first && first.closest('.hv-card') === box.querySelector('.hv-card')) toggleCode(first, cards[0]);
    }

    // The rail: how many findings of each strength, how many disclosure questions are answered, and one line each on
    // when the code was written, sponsor tech and eligibility.
    function summary(p) {
        const ls = leads(p);
        const counts = ['strong', 'medium', 'weak'].map((s) => [s, ls.filter((f) => f.strength === s).length]).filter(([, n]) => n);
        const unreadable = ls.filter((f) => f.strength === 'info').length;
        const asked = ls.filter((f) => DISCLOSABLE.includes(f.kind) && !f.details.same_size_elsewhere);
        const answered = asked.filter((f) => answerFor(p, f)).length;
        const row = (label, value, jump, extra = '') => `<button type="button" class="hv-rail-row" ${jump ? `data-jump="${jump}"` : 'disabled'}>
            <span class="hv-rail-label">${label}</span><span class="hv-rail-value">${value}</span>${extra}</button>`;
        let html = '<h2 class="hv-rail-title">Summary</h2>';
        html += '<div class="hv-rail-group">';
        html += counts.length || unreadable
            ? counts.map(([s, n]) => row(`<span class="hv-dot s-${s}"></span>${STRENGTH_LABELS[s]}`, n, 'hv-sec-evidence')).join('') +
                (unreadable ? row('<span class="hv-dot s-info"></span>Can’t be read', unreadable, 'hv-sec-evidence') : '')
            : row('<span class="hv-dot s-ok"></span>Findings', 'None', null);
        if (asked.length) {
            html += row('Disclosure answered', `${answered} of ${asked.length}`, 'hv-sec-evidence',
                `<span class="hv-rail-bar"><i style="width: ${Math.round((answered / asked.length) * 100)}%"></i></span>`);
        }
        html += '</div>';
        const h = p.history;
        if (h && h.lines) {
            const pc = (v) => Math.round((v / h.lines) * 100);
            html += `<div class="hv-rail-group">${row('Code written during', `${pc(h.during)}%`, 'hv-sec-history',
                `<span class="hv-rail-phases">${PHASES.map(([k]) => (h[k] ? `<i class="hv-${k}" style="flex: ${h[k]}"></i>` : '')).join('')}</span>`)}</div>`;
        }
        const checks = p.built_with?.checks || [];
        if (checks.length) {
            const found = checks.filter((c) => c.found.length).length;
            html += `<div class="hv-rail-group">${row('Sponsor tech in code', `${found} of ${checks.length}`, 'hv-sec-sponsor')}</div>`;
        }
        if (p.eligibility) {
            const issues = eligibilityIssues(p);
            html += `<div class="hv-rail-group">${row('Eligibility', issues.length ? `<span class="hv-rail-warn">${issues.length} to check</span>` : 'No issues', 'hv-sec-eligibility')}</div>`;
        }
        return `<aside class="hv-rail" aria-label="Summary">${html}</aside>`;
    }

    function card(p, f, index) {
        const e = evidence(f, p);
        const answer = answerFor(p, f);
        const tone = answer === 'yes' ? 'resolved' : `s-${f.strength}`;
        const badge = answer === 'yes' ? '<span class="hv-badge s-ok">Disclosed</span>'
            : `<span class="hv-badge s-${f.strength}">${STRENGTH_LABELS[f.strength]}</span>${answer === 'no' ? '<span class="hv-tag">Not disclosed</span>' : ''}`;
        const proof = e.proof.filter(([, v]) => v).map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${v}</dd></div>`).join('');
        return `<article class="hv-card ${tone}" data-card="${index}">
            <div class="hv-card-top">${badge}<span class="hv-card-kind">${escapeHtml(KIND_LABELS[f.kind] || '')}</span></div>
            <h3>${escapeHtml(headline(f, p))}</h3>
            ${e.body ? `<p>${e.body}</p>` : ''}
            ${proof ? `<dl class="hv-proof">${proof}</dl>` : ''}
            ${e.extra || ''}
            ${DISCLOSABLE.includes(f.kind) && !f.details.same_size_elsewhere ? disclosedPrompt(p, f, answer) : ''}
        </article>`;
    }

    function disclosedPrompt(p, f, answer) {
        const question = f.kind === 'code_shared_project' ? 'Did either team disclose the shared code?' : 'Was this disclosed?';
        return `<div class="hv-disclosed">
            <p><strong>${question}</strong> Read the team’s ${link(p.project_link, 'Devpost write-up')}. Building on older work is often allowed when the team says so.</p>
            <div class="hv-disclosed-buttons">
                <button type="button" data-answer="yes" aria-pressed="${answer === 'yes'}">Yes, disclosed</button>
                <button type="button" data-answer="no" aria-pressed="${answer === 'no'}">Not disclosed</button>
            </div>
        </div>`;
    }

    // ---------- Side-by-side code, loaded straight from GitHub when opened ----------

    function toggleCode(button, f) {
        const box = button.nextElementSibling;
        const open = button.getAttribute('aria-expanded') !== 'true';
        button.setAttribute('aria-expanded', String(open));
        box.hidden = !open;
        if (!open || box.dataset.ready) return;
        box.dataset.ready = 'yes';
        const d = f.details;
        const file = d.files[Number(button.dataset.file)];
        const ranges = file.ranges || [];
        box.innerHTML = (ranges.length > 1
            ? `<div class="hv-code-ranges" role="group" aria-label="Matching parts">${ranges.map((_, i) => `<button type="button" class="hv-chip" data-range="${i}" aria-pressed="${i === 0}">Part ${i + 1}</button>`).join('')}</div>`
            : '') + '<div class="hv-code-panes"></div>';
        const showRange = (i) => {
            box.querySelectorAll('[data-range]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.range) === i)));
            const theirs = f.kind === 'code_shared_project' ? 'Other project' : 'Older code';
            const panes = box.querySelector('.hv-code-panes');
            panes.innerHTML = pane('This project', d.project_repo, d.project_commit, file.file, ranges[i]) +
                pane(theirs, d.repo, d.commit, file.other_file, (file.other_ranges || [])[i]);
            panes.querySelectorAll('[data-src]').forEach(fillPane);
        };
        box.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => showRange(Number(b.dataset.range))));
        showRange(0);
    }

    function pane(label, repo, commit, path, range) {
        const [a, b] = range || [];
        const where = a ? `${path}, lines ${a}–${b}` : path;
        return `<div class="hv-pane">
            <div class="hv-pane-head">${escapeHtml(label)} · ${link(blobUrl(repo, commit, path, range), `${repo}: ${where}`)}</div>
            <pre data-src="${escapeHtml(rawUrl(repo, commit, path))}" data-from="${a || 1}" data-to="${b || 0}"><code><span class="hv-pane-error">${SPIN}Loading from GitHub...</span></code></pre>
        </div>`;
    }

    const fileCache = new Map();
    async function fillPane(pre) {
        const url = pre.dataset.src;
        if (!fileCache.has(url)) {
            fileCache.set(url, fetch(url).then((r) => (r.ok ? r.text() : null)).catch(() => null));
        }
        const text = await fileCache.get(url);
        if (text === null) {
            fileCache.delete(url);
            pre.innerHTML = '<code><span class="hv-pane-error">Couldn’t load this file from GitHub. It may have been deleted; the link above shows where it was.</span></code>';
            return;
        }
        const lines = text.split('\n');
        const from = Math.max(1, Number(pre.dataset.from));
        const to = Math.min(lines.length, Number(pre.dataset.to) || from + 40, from + MAX_CODE_LINES - 1);
        let html = '';
        for (let n = from; n <= to; n++) {
            html += `<span class="hv-line"><span class="hv-line-no">${n}</span><span class="hv-line-text">${escapeHtml(lines[n - 1] ?? '') || ' '}</span></span>`;
        }
        pre.innerHTML = `<code>${html}</code>`;
    }

    // ---------- Start ----------

    (async () => {
        await loadChecks();
        route();
    })();
});

// The server handles long lists a batch at a time (Cloudflare caps outside requests per call).
// Keep calling until it says done, reporting progress along the way.
// If the server says the source is rate limiting (503 + retry), wait longer each time and resume.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function postInBatches(url, onProgress) {
    let last = -1;
    let waits = 0;
    for (;;) {
        const response = await fetch(url, { method: 'POST', credentials: 'include' });
        const result = await response.json().catch(() => ({ error: `request failed (${response.status})` }));
        if (result.retry && waits < 6) {
            if (onProgress) onProgress(result.next ?? 0, result.total ?? 0, true, result);
            // A refused call that still got some work done isn't a stall: keep the wait short.
            if ((result.next ?? 0) > last || result.progressed) {
                last = result.next ?? last;
                waits = 0;
            }
            waits += 1;
            await sleep(5000 * waits);
            continue;
        }
        if (!response.ok || result.error) throw new Error(result.error || `request failed (${response.status})`);
        if (onProgress) onProgress(result.next ?? 0, result.total ?? 0, false, result);
        // Stop when done, or when a batch made no progress (so a stuck project can't loop forever).
        // `progressed` covers a batch that did work without finishing anything countable yet.
        if (result.done || !(result.next > last || result.progressed)) return result;
        last = result.next;
        waits = 0;
        await sleep(1000);
    }
}

const PAGE = 50;
const MAX_CODE_LINES = 120;
const SPIN = '<span class="hv-spinner" aria-hidden="true"></span>';
const DOT = '<span class="hv-status-dot" aria-hidden="true"></span>';
// A thin bar under a status line, when the step knows how far it is.
const progress = (done, total) => (total > 0
    ? `<span class="hv-progress" aria-hidden="true"><i style="width: ${Math.min(100, Math.round((done / total) * 100))}%"></i></span>` : '');
const STRENGTH_ORDER = { strong: 0, medium: 1, weak: 2, info: 3 };
const STRENGTH_LABELS = { strong: 'Strong', medium: 'Medium', weak: 'Weak', info: 'Note' };
// What kind of evidence a card is, in a word or two, beside its strength.
const KIND_LABELS = {
    code_match_older: 'Code match', code_shared_project: 'Shared code', older_devpost_project: 'Older Devpost project',
    older_github_repo: 'Older GitHub repo', repo_created_before_start: 'Repo date', first_commit_before_start: 'Commit date',
    large_early_commit: 'Big commit', forked_repo: 'Fork', judging_commits: 'During judging', repo_unavailable: 'Repo access',
    template_repo: 'Template',
};
// Findings about older work, where the judge's question is whether the team said so.
const DISCLOSABLE = ['code_match_older', 'code_shared_project', 'older_devpost_project', 'older_github_repo',
    'repo_created_before_start', 'first_commit_before_start', 'large_early_commit', 'forked_repo'];

// Anything but context (strength info) makes a project worth a look; so does a repo that can't be read.
const isLead = (f) => f.strength !== 'info' || f.kind === 'repo_unavailable';
const leads = (p) => p.flags.filter(isLead);
const isFlagged = (p) => p.flags.some(isLead);

const slugOf = (link) => link.substring(link.lastIndexOf('/') + 1);
const projectName = (p) => p.title || slugOf(p.project_link);

// ---------- What each finding says ----------
// Says what matched, never what it means about the team.

// One line, plain text: the list shows it under the project's name and the card uses it as its title.
function headline(f, p) {
    const d = f.details || {};
    const pct = Math.round((d.share || 0) * 100);
    switch (f.kind) {
        case 'code_match_older':
            if (d.source === 'older_devpost') {
                return `Matches the code of ${people(d.members)}’s ${d.event ? `${d.event} ` : 'older '}project ${d.older_name || ''}: ${pct}% of this project’s code overlaps`;
            }
            return `Matches ${people(d.members)}’s ${year(d.created_at || d.commit_date)} repo ${d.repo}: ${pct}% of this project’s code overlaps`;
        case 'code_shared_project':
            return `Shares ${num(d.lines)} lines of code with ${d.other_project_title || slugOf(d.other_project_link)}, another team’s project here`;
        case 'older_devpost_project': {
            const whose = `${people(d.members)}’s ${d.event ? `${d.event} ` : 'earlier '}project ${d.older_name || ''}`.trim();
            const what = [d.same_repo && 'same GitHub repo', d.same_video && 'same demo video', d.same_screenshot && 'same screenshot', d.same_name && 'same name'].filter(Boolean);
            return what.length ? `${capitalize(list(what))} as ${whose}` : `Tagline like that of ${whose}`;
        }
        case 'older_github_repo':
            return `${people(d.members)} made the repo ${d.repo_name} ${num(d.days_before)} days before hacking started`;
        case 'repo_created_before_start':
            return `Repo created ${span(Date.parse(d.start) - Date.parse(d.repo_created_at))} before hacking started`;
        case 'first_commit_before_start':
            return `First commit ${span(Date.parse(d.start) - Date.parse(d.first_commit_at))} before hacking started`;
        case 'large_early_commit':
            if (d.same_size_elsewhere) return `A starter-sized early commit, the same size as in ${d.same_size_elsewhere} other projects here`;
            return `${d.at_least ? 'At least ' : ''}${num(d.code_lines)} lines of code arrived in the repo’s ${ordinal(d.position)} commit`;
        case 'forked_repo':
            return `Forked from ${d.parent}`;
        case 'judging_commits':
            return 'Commits pushed after the deadline, during judging';
        case 'repo_unavailable':
            return 'The repo can’t be opened';
        case 'template_repo':
            return `Made from the template ${d.template}`;
        default:
            return f.kind;
    }
}

// The card: a sentence of context, the proof as label/value pairs (HTML), and anything bigger below.
function evidence(f, p) {
    const d = f.details || {};
    const repo = p.github_link;
    switch (f.kind) {
        case 'code_match_older':
            return {
                body: 'The code’s structure matches even where names, comments and formatting differ. Code that many people’s repos share, like framework starters, never counts.',
                proof: [
                    ['This project', link(`https://github.com/${d.project_repo}/tree/${d.project_commit}`, d.project_repo)],
                    ['Older code', `${link(`https://github.com/${d.repo}/tree/${d.commit}`, d.repo)}, as it was on ${escapeHtml(fmtDay(d.commit_date))}`],
                    d.source === 'older_devpost'
                        ? ['Older project', `${link(d.older_url, d.older_name || 'on Devpost')}${d.event ? ` (${escapeHtml(d.event)})` : ''}`]
                        : ['Repo made', d.created_at && escapeHtml(fmtDay(d.created_at))],
                    [d.members && d.members.length > 1 ? 'Team members' : 'Team member', (d.members || []).map(member).join(', ')],
                    ['Overlap', `${num(d.lines)} lines, ${Math.round((d.share || 0) * 100)}% of this project’s code`],
                ],
                extra: codeFiles(d),
            };
        case 'code_shared_project':
            return {
                body: 'One team may have copied the other, or both used the same outside code. Code that many people’s repos share never counts.',
                proof: [
                    ['Other project', d.other_project_link && `<a href="${escapeHtml(projectLinkInApp(d.other_project_link))}" data-route="project">${escapeHtml(d.other_project_title || slugOf(d.other_project_link))}</a> · ${link(d.other_project_link, 'Devpost')}`],
                    ['This repo', link(`https://github.com/${d.project_repo}/tree/${d.project_commit}`, d.project_repo)],
                    ['Their repo', link(`https://github.com/${d.repo}/tree/${d.commit}`, d.repo)],
                    ['Overlap', `${num(d.lines)} lines${d.share ? `, ${Math.round(d.share * 100)}% of this project’s code` : ''}`],
                ],
                extra: codeFiles(d),
            };
        case 'older_devpost_project':
            return {
                body: `Devpost numbers projects in the order they’re made, so ${link(d.older_url, d.older_name || 'this one')} came first.`,
                proof: [
                    ['Older project', link(d.older_url, d.older_name || d.older_url)],
                    ['Hackathon', d.event ? (d.event_url ? link(d.event_url, d.event) : escapeHtml(d.event)) : 'Not listed'],
                    ['Made by', (d.members || []).map(member).join(', ')],
                    ['What matches', list([
                        d.same_repo && (d.github_link ? `the GitHub repo (${link(d.github_link, d.github_link.replace('https://github.com/', ''))})` : 'the GitHub repo'),
                        d.same_video && 'the demo video',
                        d.same_screenshot && 'a screenshot (the very same image file)',
                        d.same_name && 'the name',
                        d.similar_tagline && 'the tagline, closely',
                    ].filter(Boolean))],
                ],
                extra: (d.screenshot ? screenshots(d.screenshot, d.older_name) : '') +
                    (d.older_tagline ? compare(['This project', p.tagline], [d.older_name || 'Older project', d.older_tagline]) : ''),
            };
        case 'older_github_repo':
            return {
                body: 'GitHub records when a repo was made itself, so this date can’t be backdated. Look at what the repo held before the event.',
                proof: [
                    ['Repo', link(d.repo_link, d.repo_name)],
                    ['Made', `${escapeHtml(fmtDay(d.created_at))}, ${num(d.days_before)} days before hacking started`],
                    ['Made by', (d.members || []).map(member).join(', ')],
                    ['What matches', [d.same_name && 'its name', d.similar_description && 'its description is like the tagline'].filter(Boolean).join(', and ')],
                ],
                extra: d.description ? compare(['This project’s tagline', p.tagline], ['The repo’s description', d.description]) : '',
            };
        case 'repo_created_before_start':
            return {
                body: 'GitHub records this itself, so it can’t be backdated. Teams sometimes make an empty repo early, so look at what was in it before hacking started.',
                proof: [
                    ['Repo created', escapeHtml(fmt(d.repo_created_at))],
                    ['Hacking started', escapeHtml(fmt(d.start))],
                    ['Repo', repo && link(`${repo.replace(/\/$/, '')}/commits`, 'Its commits')],
                ],
            };
        case 'first_commit_before_start':
            return {
                body: 'Commit dates are easy to change, and honest teams often start a little early, so this is weak on its own.',
                proof: [
                    ['First commit', escapeHtml(fmt(d.first_commit_at))],
                    ['Hacking started', escapeHtml(fmt(d.start))],
                    ['Repo', repo && link(`${repo.replace(/\/$/, '')}/commits`, 'Its commits')],
                ],
            };
        case 'large_early_commit':
            if (d.same_size_elsewhere) {
                return {
                    body: `The same number of lines and files as early commits in ${num(d.same_size_elsewhere)} other projects here, so it’s most likely a framework’s starter files.`,
                    proof: [['Commit', link(d.url, d.message || fmtDay(d.date))], ['Code added', `${num(d.code_lines)} lines in ${num(d.code_files)} files`]],
                };
            }
            return {
                body: 'Not counting lockfiles, dependencies, build output, data or generated UI kits. That much code at once is often older work pasted in.',
                proof: [
                    ['Commit', link(d.url, `“${d.message || 'no message'}”`)],
                    ['Date', escapeHtml(fmt(d.date))],
                    ['Position', `The repo’s ${ordinal(d.position)} commit`],
                    ['Code added', `${d.at_least ? 'at least ' : ''}${num(d.code_lines)} lines in ${num(d.code_files)} files`],
                ],
            };
        case 'forked_repo':
            return {
                body: 'A fork brings its parent’s code and history, so check what the team added.',
                proof: [
                    ['Parent', link(`https://github.com/${d.parent}`, d.parent)],
                    ['Parent made', d.parent_created_at && escapeHtml(fmtDay(d.parent_created_at))],
                    ['Compare', repo && link(`https://github.com/${d.parent}/compare`, 'Open GitHub’s compare view')],
                ],
            };
        case 'judging_commits':
            return {
                body: 'Teams often keep working after the deadline, which is fine. Make sure judges look at the version from the deadline.',
                proof: [
                    ['Deadline', escapeHtml(fmt(d.deadline))],
                    ['Judging ends', escapeHtml(fmt(d.judgingEnd))],
                    ['Repo', repo && link(`${repo.replace(/\/$/, '')}/commits`, 'Its commits')],
                ],
            };
        case 'repo_unavailable':
            return {
                body: 'It’s deleted, private, or the link isn’t a repo, so it couldn’t be checked. Ask the team for access.',
                proof: [['Link', repo && link(repo, repo.replace('https://github.com/', ''))]],
            };
        case 'template_repo':
            return {
                body: 'A template’s files arrive in the first commit, so a big first commit is expected.',
                proof: [['Template', link(`https://github.com/${d.template}`, d.template)]],
            };
        default:
            return { body: '', proof: [] };
    }
}

// ---------- Sponsor tech and eligibility (#57) ----------

// What's wrong for eligibility, in words, or [] if nothing.
function eligibilityIssues(p) {
    const e = p.eligibility || {};
    const out = [];
    if (e.repo === 'none') out.push('No GitHub link on the Devpost page');
    if (e.repo === 'unavailable') out.push('The repo is deleted or private');
    const down = (e.demo || []).filter((d) => d.result === 'down');
    if (down.length) out.push(`${down.length === 1 ? 'A demo link doesn’t' : `${down.length} demo links don’t`} load`);
    if (e.team_limit && e.team_size > e.team_limit) out.push(`Team of ${e.team_size}, over the limit of ${e.team_limit}`);
    return out;
}

// "Hugging Face" and "huggingface" are the same name.
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const HOW = { dependency: 'a dependency', import: 'imported', api: 'calls its API', code: 'its headers', build: 'built with its compiler', file: 'a file only it uses' };

// "Lists MongoDB: found in the code (a dependency in api/requirements.txt)"
function sponsorLine(check, repo) {
    if (!repo) return `Lists ${check.name}: no repo to look in`;
    if (!check.found.length) return `Lists ${check.name}: not found in the code`;
    const f = check.found[0];
    return `Lists ${check.name}: found in the code (${HOW[f.how] || f.how} in ${f.file})`;
}

function sponsorSection(p) {
    const bw = p.built_with;
    if (!bw || !bw.checks.length) return '';
    const where = (f) => {
        const at = bw.repo && bw.commit ? blobUrl(bw.repo, bw.commit, f.file, f.line ? [f.line, f.line] : null) : null;
        const place = `${f.file}${f.line ? `, line ${f.line}` : ''}`;
        const what = f.how === 'file' || f.how === 'build' ? '' : ` (${escapeHtml(f.what)})`;
        return `${escapeHtml(HOW[f.how] || f.how)}${what} in ${at ? link(at, place) : escapeHtml(place)}`;
    };
    const rows = bw.checks.map((c) => {
        const badge = !bw.repo ? '<span class="hv-badge">No repo to look in</span>'
            : c.found.length ? '<span class="hv-badge s-ok">Found in the code</span>'
            : '<span class="hv-badge">Not found in the code</span>';
        const detail = !bw.repo ? 'There’s no repo that could be read, so this couldn’t be checked.'
            : c.found.length ? capitalize(list(c.found.map(where))) + '.'
            : 'Listed under “Built with”, but no package, import or API address for it is in the code. It may be used outside the repo, like from a no-code tool or another repo.';
        return `<li><div class="hv-check-head">${badge}<strong>${escapeHtml(c.name)}</strong>${squash(c.tag) !== squash(c.name) ? ` <span class="hv-muted">(listed as “${escapeHtml(c.tag)}”)</span>` : ''}</div><p>${detail}</p></li>`;
    }).join('');
    return `<h2 class="hv-section-title" id="hv-sec-sponsor">Sponsor tech it lists</h2>
        <div class="hv-card"><ul class="hv-checklist">${rows}</ul>
        <p class="hv-card-note">Only “Built with” tags that name known sponsor tech are checked, by looking for its package, import or API address in the repo.</p></div>`;
}

function eligibilitySection(p, check) {
    const e = p.eligibility;
    if (!e) return '';
    const row = (ok, label, text, unknown = 'Unknown') => `<li><div class="hv-check-head">${ok === true ? '<span class="hv-badge s-ok">OK</span>' : ok === false ? '<span class="hv-badge s-medium">Check</span>' : `<span class="hv-badge">${unknown}</span>`}<strong>${label}</strong></div><p>${text}</p></li>`;
    const repo = e.repo === 'public' ? row(true, 'Repo', `Public: ${link(p.github_link, p.github_link.replace('https://github.com/', ''))}`)
        : e.repo === 'none' ? row(false, 'Repo', 'No GitHub link on the Devpost page.')
        : e.repo === 'unavailable' ? row(false, 'Repo', `${p.github_link ? link(p.github_link, p.github_link.replace('https://github.com/', '')) : 'The repo'} is deleted, private, or not a repo, so judges can’t open it.`)
        : row(null, 'Repo', 'Not checked yet.');
    const demoText = (d) => {
        const what = d.result === 'ok' ? 'loads'
            : d.result === 'refused' ? `turned away an automated visit${d.status ? ` (${d.status})` : ''}, so open it yourself`
            : `doesn’t load${d.status ? ` (${d.status})` : d.why ? ` (${escapeHtml(d.why)})` : ''}`;
        return `${link(d.url, d.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))} ${what}`;
    };
    const demo = e.demo === null ? row(null, 'Demo', 'Not checked yet. Demo links are checked when the hackathon is refreshed and its code compared.')
        : e.demo.length === 0 ? row(null, 'Demo', 'No “Try it out” link besides GitHub.', 'None')
        : row(e.demo.some((d) => d.result === 'down') ? false : e.demo.some((d) => d.result === 'ok') ? true : null, e.demo.length === 1 ? 'Demo link' : 'Demo links', capitalize(list(e.demo.map(demoText))) + '.');
    const team = !e.team_limit ? row(null, 'Team size', `${e.team_size} ${e.team_size === 1 ? 'person' : 'people'} on Devpost. Set the hackathon’s limit in Check settings to check it.`, 'No limit set')
        : e.team_size > e.team_limit ? row(false, 'Team size', `${e.team_size} people on Devpost, over the limit of ${e.team_limit}.`)
        : row(true, 'Team size', `${e.team_size} ${e.team_size === 1 ? 'person' : 'people'} on Devpost, within the limit of ${e.team_limit}.`);
    return `<h2 class="hv-section-title" id="hv-sec-eligibility">Eligibility</h2><div class="hv-card"><ul class="hv-checklist">${repo}${demo}${team}</ul></div>`;
}

// ---------- When the code was written (#57) ----------

const PHASES = [
    ['before', 'Before hacking started'],
    ['during', 'During the event'],
    ['after', 'After the deadline'],
];

// Lines of code added over time, in bins of a round size, each split by phase. The event's start and deadline are
// this check's own, so the split matches the rest of the report.
function timeline(h, check) {
    if (!h) return '';
    const head = '<h2 class="hv-section-title" id="hv-sec-history">When the code was written</h2>';
    if (!h.lines) return `${head}<div class="hv-empty">The repo’s history has no lines of code to show.</div>`;
    const hour = (iso) => (iso ? Date.parse(iso) / 3600000 : null);
    const start = hour(check.hacking_start);
    const deadline = check.datesandtimes ? hour(check.datesandtimes[1]) : null;
    const first = h.hours[0][0];
    const last = h.hours[h.hours.length - 1][0] + 1;
    let t0 = Math.min(first, start ?? first);
    let t1 = Math.max(last, deadline ?? last);
    const step = [1, 2, 3, 6, 12, 24, 48, 168, 720, 2190, 8760].find((x) => (t1 - t0) / x <= 36) || 8760;
    // Bins start on the hour, or at local midnight for a day or more.
    const local = -new Date().getTimezoneOffset() / 60;
    const align = step >= 24 ? 24 : step;
    t0 = Math.floor((t0 + local) / align) * align - local;
    const n = Math.max(1, Math.ceil((t1 - t0) / step));
    t1 = t0 + n * step;
    const bins = Array.from({ length: n }, (_, i) => ({ from: t0 + i * step, before: 0, during: 0, after: 0 }));
    for (const [at, lines] of h.hours) {
        const phase = start !== null && at < Math.floor(start) ? 'before' : deadline !== null && at >= deadline ? 'after' : 'during';
        bins[Math.min(n - 1, Math.floor((at - t0) / step))][phase] += lines;
    }
    const total = (b) => b.before + b.during + b.after;
    const max = Math.max(...bins.map(total));
    const x = (t) => ((t - t0) / (t1 - t0)) * 100;
    const pct = (v) => (v === 0 ? 'none' : v / h.lines < 0.01 ? 'under 1%' : `${Math.round((v / h.lines) * 100)}%`);

    const parts = [`${pct(h.during)} ${h.during ? 'were added ' : ''}during the event`, `${pct(h.before)} before hacking started`, `${pct(h.after)} after the deadline`];
    const summary = `Of ${num(h.lines)} lines of code added in ${num(h.commits)} commit${h.commits === 1 ? '' : 's'}, ${parts[0]}, ${parts[1]} and ${parts[2]}.`;

    const bars = bins.map((b, i) => {
        const sum = total(b);
        const segs = PHASES.filter(([k]) => b[k]).map(([k]) => `<span class="hv-seg hv-${k}" style="flex: ${b[k]}"></span>`).join('');
        return `<button type="button" class="hv-bar" data-bin="${i}" aria-label="${escapeHtml(binLabel(b.from, step))}: ${num(sum)} lines">
            ${sum ? `<span class="hv-stack" style="height: ${Math.max(2, (sum / max) * 100)}%">${segs}</span>` : ''}</button>`;
    }).join('');
    const marker = (t, label, cls) => (t === null || t < t0 || t > t1 ? ''
        : `<div class="hv-marker ${cls} ${x(t) > 70 ? 'hv-marker-left' : ''}" style="left: ${x(t)}%"><span>${label}</span></div>`);
    const rows = bins.filter((b) => total(b)).map((b) =>
        `<tr><th scope="row">${escapeHtml(binLabel(b.from, step))}</th>${PHASES.map(([k]) => `<td>${b[k] ? num(b[k]) : '–'}</td>`).join('')}</tr>`).join('');

    return `${head}<div class="hv-card hv-history" data-bins='${escapeHtml(JSON.stringify(bins.map((b) => [b.from, b.before, b.during, b.after])))}' data-step="${step}">
        <p class="hv-history-summary">${escapeHtml(summary)}</p>
        <ul class="hv-legend">${PHASES.map(([k, label]) => `<li><span class="hv-swatch hv-${k}"></span>${label}</li>`).join('')}</ul>
        <div class="hv-chart">
            <div class="hv-chart-max">${num(max)} lines</div>
            <div class="hv-plot">
                <div class="hv-bars">${bars}</div>
                ${marker(start, 'Start', 'hv-marker-start')}${marker(deadline, 'Deadline', 'hv-marker-deadline')}
            </div>
            <div class="hv-axis"><span>${escapeHtml(axisLabel(t0, step))}</span><span>${escapeHtml(axisLabel(t1, step))}</span></div>
        </div>
        <p class="hv-readout" aria-live="polite">Tap a bar to see its lines.</p>
        <details class="hv-table"><summary>As a table</summary>
            <table><thead><tr><th scope="col">${step >= 24 ? 'From' : 'Hour'}</th>${PHASES.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
        </details>
        <p class="hv-card-note">From commit dates, which teams can change, so this shows the shape of the work, not proof. It counts lines of code added (not lockfiles, dependencies or generated files), so code later deleted still counts.${check.hacking_start_confirmed ? '' : ' The start is when Devpost submissions opened until you set the real one.'}</p>
    </div>`;
}

function wireTimeline(box) {
    const chart = box.querySelector('.hv-history');
    if (!chart) return;
    const bins = JSON.parse(chart.dataset.bins);
    const step = Number(chart.dataset.step);
    const readout = chart.querySelector('.hv-readout');
    const show = (button) => {
        chart.querySelectorAll('.hv-bar[aria-pressed]').forEach((b) => b.removeAttribute('aria-pressed'));
        button.setAttribute('aria-pressed', 'true');
        const [from, ...lines] = bins[Number(button.dataset.bin)];
        const parts = PHASES.map(([, label], i) => (lines[i] ? `${num(lines[i])} line${lines[i] === 1 ? '' : 's'} ${label.toLowerCase()}` : null)).filter(Boolean);
        readout.textContent = `${binLabel(from, step)}: ${parts.length ? parts.join(', ') : 'no lines of code'}`;
    };
    chart.querySelectorAll('.hv-bar').forEach((b) => {
        b.addEventListener('pointerenter', () => show(b));
        b.addEventListener('focus', () => show(b));
        b.addEventListener('click', () => show(b));
    });
}

// A bin's time span in words: "Mar 15, 9 PM to 12 AM", "Mar 15", "Mar 15 to 21", "Mar 2025", "2024".
function binLabel(fromHour, step) {
    const a = new Date(fromHour * 3600000);
    const b = new Date((fromHour + step) * 3600000);
    const day = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const time = (d) => d.toLocaleTimeString([], { hour: 'numeric' });
    if (step < 24) return `${day(a)}, ${time(a)} to ${time(b)}`;
    if (step === 24) return day(a);
    if (step < 720) return `${day(a)} to ${day(new Date(b - 1))}`;
    if (step < 8760) return a.toLocaleDateString([], { month: 'short', year: 'numeric' });
    return String(a.getFullYear());
}

function axisLabel(hour, step) {
    const d = new Date(hour * 3600000);
    if (step < 24) return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric' });
    if (step < 720) return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    return d.toLocaleDateString([], { month: 'short', year: 'numeric' });
}

// The matching files, each opening the two copies side by side.
function codeFiles(d) {
    const files = (d.files || []).slice(0, 5);
    if (!files.length || !d.project_repo || !d.repo) return '';
    return `<h4 class="hv-section-title">Matching files</h4><ul class="hv-files">${files.map((f, i) => `
        <li>
            <button type="button" class="hv-file-button" data-file="${i}" aria-expanded="false">
                <strong>${escapeHtml(f.file)}</strong> ↔ ${escapeHtml(f.other_file)}${f.lines ? ` · ${num(f.lines)} lines` : ''}
            </button>
            <div class="hv-code" hidden></div>
        </li>`).join('')}</ul>`;
}

// The same screenshot file on both projects, side by side (Devpost's small copies, linked to the originals).
function screenshots(pair, olderName) {
    const small = (url) => String(url).replace(/\/original\.[a-z]+$/i, '/gallery.jpg');
    const shot = (label, url) => `<figure class="hv-shot"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(small(url))}" alt="${escapeHtml(label)}" loading="lazy"></a><figcaption>${escapeHtml(label)}</figcaption></figure>`;
    return `<div class="hv-shots">${shot('This project', pair.photo)}${shot(olderName || 'Older project', pair.older_photo)}</div>`;
}

function compare([leftLabel, left], [rightLabel, right]) {
    if (!left || !right) return '';
    return `<div class="hv-compare">
        <blockquote><cite>${escapeHtml(leftLabel)}</cite>${escapeHtml(left)}</blockquote>
        <blockquote><cite>${escapeHtml(rightLabel)}</cite>${escapeHtml(right)}</blockquote>
    </div>`;
}

// Another project of this check, opened in the dashboard.
function projectLinkInApp(link) {
    const params = new URLSearchParams(location.search);
    return `/dashboard?check=${encodeURIComponent(params.get('check') || '')}&project=${encodeURIComponent(slugOf(link))}`;
}

const pathPart = (path) => String(path).split('/').map(encodeURIComponent).join('/');
const repoPart = (repo) => String(repo).split('/').map(encodeURIComponent).join('/');
const rawUrl = (repo, commit, path) => `https://raw.githubusercontent.com/${repoPart(repo)}/${encodeURIComponent(commit)}/${pathPart(path)}`;
function blobUrl(repo, commit, path, range) {
    const [a, b] = range || [];
    return `https://github.com/${repoPart(repo)}/blob/${encodeURIComponent(commit)}/${pathPart(path)}${a ? `#L${a}-L${b}` : ''}`;
}

// One line on the code comparison: going, finished, or failed.
function codeRunHtml(run) {
    if (!run) return '';
    const time = (iso) => escapeHtml(new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    if (run.status === 'queued') return `<p>${SPIN}<span>Code comparison starting. It runs on GitHub and usually takes a few minutes; you can leave this page.</span></p>`;
    if (run.status === 'running') return `<p>${SPIN}<span>Comparing code with team members’ older repos and the other projects: ${run.done} of ${run.total || '?'} repos read. You can leave this page.</span>${progress(run.done, run.total)}</p>`;
    if (run.status === 'failed') return `<p class="hv-error">${DOT}<span>${escapeHtml(run.error || 'The code comparison failed.')}</span></p>`;
    const read = run.stats && run.stats.read != null ? `${num(run.stats.read)} repos` : 'the repos';
    return `<p class="hv-done">${DOT}<span>Code compared across ${read} (${time(run.finished_at)}). Older repos as they were on ${time(run.snapshot_at)}.</span></p>`;
}

const link = (url, text) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
const member = (m) => link(`https://devpost.com/${m}`, `@${m}`);
const people = (members) => list((members || []).map((m) => `@${m}`)) || 'a team member';
const num = (n) => Number(n || 0).toLocaleString();
const ordinal = (n) => ['first', 'second', 'third'][n - 1] || `#${n}`;
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const year = (iso) => (iso ? new Date(iso).getFullYear() : '');

function list(items) {
    if (items.length <= 1) return items[0] || '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// "40 minutes", "5 hours", "3 days"
function span(ms) {
    const minutes = Math.max(1, Math.round(ms / 60000));
    if (minutes < 120) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} hours`;
    return `${Math.round(hours / 24)} days`;
}

function fmt(iso) {
    return new Date(iso).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtDay(iso) {
    return new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

// ISO time -> "YYYY-MM-DDTHH:MM" in the browser's time zone, for <input type="datetime-local">
function toLocalInputValue(iso) {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
