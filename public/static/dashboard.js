// Your checks: a list in the sidebar, a report for the one that's open, and the "New check" form
// (handled by check-form.js). Works signed in or not; the server only ever returns this browser's
// (or this account's) checks.
document.addEventListener('DOMContentLoaded', function () {
    const signedIn = document.body.dataset.signedIn === 'true';
    document.querySelectorAll('.signed-in-only').forEach((el) => { el.hidden = !signedIn; });
    document.querySelectorAll('.signed-out-only').forEach((el) => { el.hidden = signedIn; });

    const newCheckView = document.getElementById('new-check-view');
    const detailView = document.getElementById('hackathon-detail-view-container');
    const checksList = document.querySelector('.hackathons-list');
    const newCheckTab = document.getElementById('new-check-tab');
    const fetchButton = document.getElementById('fetch-data-button');
    const removeButton = document.getElementById('remove-check-button');
    const statusBox = document.getElementById('fetch-process-status');

    let current = null; // id of the open check
    let busy = false;   // a refresh is running

    const setStatus = (html) => { statusBox.innerHTML = html; };

    function showView(view) {
        newCheckView.style.display = view === newCheckView ? 'block' : 'none';
        detailView.style.display = view === detailView ? 'block' : 'none';
    }

    function setActiveTab(tab) {
        document.querySelectorAll('.sidebar .sidebar-tab.active').forEach((t) => t.classList.remove('active'));
        if (tab) tab.classList.add('active');
    }

    function showNewCheck() {
        current = null;
        setActiveTab(newCheckTab);
        showView(newCheckView);
        history.replaceState(null, '', '/dashboard');
    }

    newCheckTab.addEventListener('click', showNewCheck);
    newCheckTab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') showNewCheck(); });

    document.querySelector('.sign-out-button')?.addEventListener('click', async () => {
        await fetch('/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
        window.location.href = '/';
    });

    // ---------- Sidebar ----------

    async function loadChecks() {
        try {
            const response = await fetch('/api/checks', { credentials: 'include' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const checks = await response.json();
            checksList.innerHTML = '';
            if (checks.length === 0) {
                checksList.innerHTML = `<div class="no-hackathons"><i class="fa-solid fa-folder-open"></i> No checks yet.</div>`;
            }
            checks.forEach((check) => {
                const tab = document.createElement('div');
                tab.className = 'sidebar-tab hackathon-item';
                tab.setAttribute('role', 'button');
                tab.tabIndex = 0;
                tab.dataset.checkId = check.id;
                tab.innerHTML = `<i class="fa-solid fa-trophy"></i> <span class="hackathon-name"></span>`;
                tab.querySelector('.hackathon-name').textContent = check.name;
                const open = () => openCheck(check.id);
                tab.addEventListener('click', open);
                tab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(); });
                checksList.appendChild(tab);
            });
            return checks;
        } catch (error) {
            console.error('Error loading checks:', error);
            checksList.innerHTML = `<div class="no-hackathons error-message"><i class="fa-solid fa-triangle-exclamation"></i> Couldn't load your checks.</div>`;
            return [];
        }
    }

    // ---------- One check ----------

    async function loadCheck(id) {
        const response = await fetch(`/api/checks/${encodeURIComponent(id)}`, { credentials: 'include' });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Couldn't load this check (${response.status}).`);
        return data;
    }

    async function openCheck(id) {
        current = id;
        setActiveTab(checksList.querySelector(`[data-check-id="${CSS.escape(id)}"]`));
        showView(detailView);
        history.replaceState(null, '', `/dashboard?check=${encodeURIComponent(id)}`);
        resetRemoveButton();
        setLoading();
        setStatus('');

        let data;
        try {
            data = await loadCheck(id);
        } catch (error) {
            showError(error.message);
            return;
        }
        if (current !== id) return;
        render(data);

        // Pick up whatever is unfinished: a brand new hackathon, or a refresh someone left halfway.
        if (!data.last_scraped_at) {
            await refresh(id, { firstTime: true });
        } else if (data.pages_pending > 0 || data.commits_pending > 0 || data.team_pending > 0) {
            await finishRefresh(id, data);
        } else {
            setStatus(`<p class="status-info">Up to date. You can refresh to pick up new projects or commits.</p>`);
            watchCode(id);
        }
    }

    function setLoading() {
        const loading = `<div class="loading-details"><i class="fa-solid fa-spinner fa-spin"></i> Loading...</div>`;
        document.getElementById('missing-github-projects-container').innerHTML = loading;
        document.getElementById('flagged-projects-container').innerHTML = loading;
        document.getElementById('data-status-container').innerHTML = loading;
    }

    function showError(message) {
        const html = `<div class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(message)}</div>`;
        document.getElementById('missing-github-projects-container').innerHTML = html;
        document.getElementById('flagged-projects-container').innerHTML = html;
        document.getElementById('data-status-container').innerHTML = html;
    }

    // ---------- Refresh: Devpost gallery, then GitHub links, then repo signals ----------

    async function refresh(id, { firstTime = false } = {}) {
        if (busy) return;
        busy = true;
        fetchButton.disabled = true;
        fetchButton.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Working...`;
        try {
            setStatus(`<p class="status-info"><i class="fa-solid fa-gears fa-spin"></i> ${firstTime ? 'First look at this hackathon. ' : ''}Reading the Devpost gallery...</p>`);
            const response = await fetch(`/api/checks/${encodeURIComponent(id)}/refresh`, { method: 'POST', credentials: 'include' });
            const result = await response.json().catch(() => ({}));
            // On cooldown someone refreshed this hackathon recently, so their results are already here.
            const cooldown = response.status === 429 && result.cooldown;
            if (!response.ok && !cooldown) throw new Error(result.error || `Reading Devpost failed (${response.status}).`);
            const data = await loadCheck(id);
            if (current === id) render(data);
            await runPending(id, data, cooldown ? result.error : result.message);
        } catch (error) {
            console.error('refresh error:', error);
            if (current === id) setStatus(`<p class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(error.message)}</p>`);
        } finally {
            busy = false;
            fetchButton.disabled = false;
            fetchButton.innerHTML = '<i class="fa-solid fa-cloud-download"></i> Refresh hackathon data';
        }
    }

    async function finishRefresh(id, data) {
        if (busy) return;
        busy = true;
        fetchButton.disabled = true;
        try {
            await runPending(id, data, 'Picking up where the last refresh stopped.');
        } catch (error) {
            console.error('refresh error:', error);
            if (current === id) setStatus(`<p class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(error.message)}</p>`);
        } finally {
            busy = false;
            fetchButton.disabled = false;
        }
    }

    // Steps 2 and 3, only as far as they still have work.
    async function runPending(id, data, lead) {
        const say = (text, spin = true) => {
            if (current !== id) return;
            setStatus(`<p class="status-info">${spin ? '<i class="fa-solid fa-gears fa-spin"></i> ' : ''}${lead ? escapeHtml(lead) + '<br>' : ''}${text}</p>`);
        };
        if (data.pages_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/github`, (done, total, waiting) => {
                say(`Finding GitHub repos: ${done} of ${total} projects${waiting ? '. Devpost asked us to slow down, waiting a moment...' : '...'}`);
            });
            data = await loadCheck(id);
            if (current === id) render(data);
        }
        if (data.commits_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/history`, (done, total) => {
                say(`Checking repos on GitHub: ${done} of ${total}...`);
            });
            data = await loadCheck(id);
            if (current === id) render(data);
        }
        if (data.team_pending > 0) {
            await postInBatches(`/api/checks/${encodeURIComponent(id)}/team`, (done, total, waiting, result) => {
                const what = result?.phase === 'profiles' ? 'Reading team members’ Devpost profiles'
                    : result?.phase === 'github' ? 'Reading team members’ GitHub repos'
                    : 'Comparing with team members’ older projects';
                say(`${what}: ${done} of ${total}${waiting ? '. Devpost asked us to slow down, waiting a moment...' : '...'}`);
            });
            data = await loadCheck(id);
            if (current === id) render(data);
        }
        if (current === id) setStatus(`<p class="status-success"><i class="fa-solid fa-check-circle"></i> ${lead ? escapeHtml(lead) + '<br>' : ''}Done. ${data.project_count} projects checked.</p>`);
        watchCode(id);
    }

    // ---------- Step 5: code comparison, run by a GitHub Actions job for many minutes ----------

    let watching = null;
    async function watchCode(id) {
        if (watching === id) return;
        watching = id;
        try {
            const started = await fetch(`/api/checks/${encodeURIComponent(id)}/similarity`, { method: 'POST', credentials: 'include' });
            let run = (await started.json().catch(() => ({}))).run;
            while (current === id && run && (run.status === 'queued' || run.status === 'running')) {
                const el = document.getElementById('code-run-status');
                if (el) el.innerHTML = codeRunHtml(run);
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

    fetchButton.addEventListener('click', () => { if (current) refresh(current); });

    // Two clicks to remove, so a stray tap can't lose a check.
    function resetRemoveButton() {
        removeButton.dataset.armed = '';
        removeButton.textContent = 'Remove this check';
    }

    removeButton.addEventListener('click', async () => {
        if (!current) return;
        if (!removeButton.dataset.armed) {
            removeButton.dataset.armed = 'yes';
            removeButton.textContent = 'Click again to remove it from your checks';
            return;
        }
        const response = await fetch(`/api/checks/${encodeURIComponent(current)}`, { method: 'DELETE', credentials: 'include' });
        if (response.ok) {
            showNewCheck();
            loadChecks();
        } else {
            removeButton.textContent = 'Couldn’t remove it, please try again';
        }
    });

    // ---------- Hacking start, for this check only ----------

    document.getElementById('hacking-start-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = document.getElementById('hacking-start-input');
        const note = document.getElementById('hacking-start-note');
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
            const data = await loadCheck(id);
            if (current === id) render(data);
        } catch (error) {
            note.classList.add('needs-confirm');
            note.textContent = error.message;
        } finally {
            saveButton.disabled = false;
        }
    });

    // ---------- Rendering ----------

    function render(data) {
        document.getElementById('hackathon-detail-name').textContent = data.name;
        const devpost = document.getElementById('hackathon-detail-devpost-link');
        devpost.href = data.devpost_link;
        devpost.textContent = data.devpost_link.replace(/^https?:\/\//, '');
        document.getElementById('last-fetched-time').textContent =
            data.last_scraped_at ? new Date(data.last_scraped_at).toLocaleString() : 'Not yet';

        if (data.datesandtimes) {
            let period = `${fmt(data.datesandtimes[0])} - ${fmt(data.datesandtimes[1])}`;
            if (data.judging_end) {
                period += `, judging until ${fmt(data.judging_end)}` + (data.judging_from_devpost ? '' : ' (assumed: 48 hours after the deadline)');
            }
            document.getElementById('hackathon-period').textContent = period;
        } else {
            document.getElementById('hackathon-period').textContent = 'Not known yet';
        }

        // Hacking start: Devpost's submissions-open time until this person sets their own.
        const startInput = document.getElementById('hacking-start-input');
        const startNote = document.getElementById('hacking-start-note');
        startInput.value = data.hacking_start ? toLocalInputValue(data.hacking_start) : '';
        startNote.classList.toggle('needs-confirm', !data.hacking_start_confirmed && !!data.hacking_start);
        startNote.textContent = !data.hacking_start
            ? ''
            : data.hacking_start_confirmed
                ? 'Set by you. Repos created or first committed before this time are flagged.'
                : 'Please check this. It’s when Devpost submissions opened, which can be later than when hacking really began, so some projects may be wrongly flagged as started early.';

        const projects = data.projects || [];
        const name = (link) => link.substring(link.lastIndexOf('/') + 1);
        const projectLink = (p) => `<a href="${escapeHtml(p.project_link)}" target="_blank" rel="noopener noreferrer" class="project-name">${escapeHtml(name(p.project_link))}</a>`;

        document.getElementById('total-projects-count').textContent = projects.length;
        document.getElementById('flagged-projects-count').textContent = data.flagged_count ?? 0;
        document.getElementById('missing-github-count').textContent = data.no_github_count ?? 0;

        const missing = projects.filter((p) => p.state === 'no_github');
        document.getElementById('missing-github-projects-container').innerHTML = missing.length
            ? dropdown('missing-github-dropdown', 'fa-exclamation-triangle', `${missing.length} project(s) without a GitHub link`,
                missing.map((p) => `
                    <li class="project-item missing-link">
                        ${projectLink(p)}
                        <div class="project-status">No GitHub link on the Devpost page</div>
                    </li>`))
            : projects.length ? `<div class="status-success"><i class="fas fa-check-circle"></i> Every project read so far has a GitHub link</div>` : emptyNote();

        // Strongest leads first.
        const flagged = projects.filter(isFlagged)
            .sort((a, b) => STRENGTH_ORDER[a.flags[0].strength] - STRENGTH_ORDER[b.flags[0].strength] || b.flags.length - a.flags.length);
        document.getElementById('flagged-projects-container').innerHTML = flagged.length
            ? `<p class="flags-note">These are leads, not verdicts. Older code is fine if the team disclosed it, so check the project's Devpost write-up before acting.</p>` +
              dropdown('flagged-projects-dropdown', 'fa-clock', `${flagged.length} flagged project(s)`,
                flagged.map((p) => `
                    <li class="project-item flagged-project">
                        ${projectLink(p)}
                        ${p.github_link ? `<a href="${escapeHtml(p.github_link)}" target="_blank" rel="noopener noreferrer" class="repo-link">View GitHub</a>` : ''}
                        <ul class="flag-list">${p.flags.map((f) => `
                            <li class="flag flag-${escapeHtml(f.strength)}">
                                <span class="flag-strength">${escapeHtml(STRENGTH_LABELS[f.strength] || f.strength)}</span>
                                <span class="flag-text">${describeFlag(f)}</span>
                            </li>`).join('')}
                        </ul>
                    </li>`))
            : projects.length && !data.pages_pending && !data.commits_pending && !data.team_pending ? `<div class="status-success"><i class="fas fa-check-circle"></i> No flagged projects</div>` : emptyNote();

        let status = `<div class="status-info"><i class="fas fa-info-circle"></i> Devpost last read: ${data.last_scraped_at ? escapeHtml(new Date(data.last_scraped_at).toLocaleString()) : 'not yet'}</div>`;
        if (data.pages_pending > 0) status += `<div class="status-info"><i class="fas fa-hourglass-half"></i> ${data.pages_pending} project page(s) still to read</div>`;
        if (data.commits_pending > 0) status += `<div class="status-info"><i class="fas fa-hourglass-half"></i> ${data.commits_pending} repo(s) still to check</div>`;
        if (data.team_pending > 0) status += `<div class="status-info"><i class="fas fa-hourglass-half"></i> ${data.team_pending} team(s) still to compare with their older projects</div>`;
        if (projects.length && !data.pages_pending && !data.commits_pending && !data.team_pending) status += `<div class="status-success"><i class="fas fa-check-circle"></i> All ${projects.length} projects checked</div>`;
        status += `<div id="code-run-status">${codeRunHtml(data.code_run)}</div>`;
        if (data.refresh_available_at) status += `<div class="status-info"><i class="fas fa-clock"></i> Can be refreshed again after ${escapeHtml(new Date(data.refresh_available_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>`;
        document.getElementById('data-status-container').innerHTML = status;
    }

    function dropdown(cls, icon, summary, items) {
        return `
            <details class="projects-dropdown ${cls}" open>
                <summary><i class="fas ${icon}"></i> ${summary}<span class="dropdown-arrow"></span></summary>
                <ul class="project-list">${items.join('')}</ul>
            </details>`;
    }

    const emptyNote = () => `<div class="status-info"><i class="fas fa-hourglass-half"></i> Nothing yet, still checking.</div>`;

    // ---------- Start ----------

    (async () => {
        await loadChecks();
        const wanted = new URLSearchParams(window.location.search).get('check');
        if (wanted) openCheck(wanted);
        else showNewCheck();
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

const STRENGTH_ORDER = { strong: 0, medium: 1, weak: 2, info: 3 };
const STRENGTH_LABELS = { strong: 'Strong', medium: 'Medium', weak: 'Weak', info: 'Note' };

// Anything but context (strength info) makes a project worth a look; so does a repo that can't be read.
function isFlagged(project) {
    return project.flags.some((f) => f.strength !== 'info' || f.kind === 'repo_unavailable');
}

// One finding in plain words, with its proof. Says what matched, never what it means about the team.
function describeFlag(f) {
    const d = f.details || {};
    const link = (url, text) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
    const ordinal = (n) => ['first', 'second', 'third'][n - 1] || `#${n}`;
    switch (f.kind) {
        case 'repo_created_before_start':
            return `GitHub says the repo was created ${escapeHtml(fmt(d.repo_created_at))}, before hacking started (${escapeHtml(fmt(d.start))}). GitHub records this itself, so it can't be backdated. Teams sometimes make an empty repo early, so look at what's in it.`;
        case 'first_commit_before_start':
            return `First commit is from ${escapeHtml(fmt(d.first_commit_at))}, before hacking started. Commit dates are easy to change, so this is weak on its own.`;
        case 'large_early_commit':
            if (d.same_size_elsewhere) {
                return `The repo's ${ordinal(d.position)} commit (${link(d.url, fmt(d.date))}) added ${Number(d.code_lines).toLocaleString()} lines of code, exactly like the early commits of ${d.same_size_elsewhere} other projects here, so it's most likely a framework's starter files.`;
            }
            return `The repo's ${ordinal(d.position)} commit (${escapeHtml(fmt(d.date))}, ${link(d.url, `"${d.message || 'no message'}"`)}) added ${d.at_least ? 'at least ' : ''}${Number(d.code_lines).toLocaleString()} lines of code in ${Number(d.code_files).toLocaleString()} files, not counting lockfiles, dependencies, build output or data. That much code at once is often older work pasted in.`;
        case 'forked_repo':
            return `Forked from ${link(`https://github.com/${d.parent}`, d.parent)}, created ${escapeHtml(fmt(d.parent_created_at))}. A fork brings the parent's code and history, so check what the team added.`;
        case 'judging_commits':
            return `Commits between the submission deadline (${escapeHtml(fmt(d.deadline))}) and the end of judging (${escapeHtml(fmt(d.judgingEnd))}).`;
        case 'code_match_older': {
            const share = Math.round((d.share || 0) * 100);
            const repo = link(`https://github.com/${d.repo}/tree/${d.commit}`, d.repo);
            const whose = d.source === 'older_devpost'
                ? `the repo of ${link(d.older_url, d.older_name || 'an older Devpost project')}${d.event ? ` (${escapeHtml(d.event)})` : ''}`
                : `a repo of ${teamMembers(d.members).replace(/^Team member/, 'team member')}`;
            return `${Number(d.lines).toLocaleString()} lines of this project's code (${share}% of it) match ${repo}, ${whose}, as it was on ${escapeHtml(fmt(d.commit_date))}. Names and comments may differ; the code's structure matches. Closest files: ${codeFiles(d)}. Check whether the team disclosed building on it.`;
        }
        case 'code_shared_project': {
            const other = d.other_project_link;
            const name = other.substring(other.lastIndexOf('/') + 1);
            return `${Number(d.lines).toLocaleString()} lines of this project's code match ${link(other, name)}, a project by a different team here. One may have copied the other, or both used the same outside code. Closest files: ${codeFiles(d)}.`;
        }
        case 'older_github_repo': {
            const matched = [
                d.same_name && 'the same name',
                d.similar_description && `a description like its tagline (“${escapeHtml(d.description)}”)`,
            ].filter(Boolean).join(' and ');
            return `${teamMembers(d.members)} made the repo ${link(d.repo_link, d.repo_name)} on ${escapeHtml(fmt(d.created_at))}, ${Number(d.days_before).toLocaleString()} days before hacking started, with ${matched}. GitHub records the creation date itself. Look at what it held before the event, and whether the team disclosed it.`;
        }
        case 'older_devpost_project': {
            const who = teamMembers(d.members);
            const where = d.event ? ` (${d.event_url ? link(d.event_url, d.event) : escapeHtml(d.event)})` : '';
            const matched = [
                d.same_repo && 'the same GitHub repo',
                d.same_video && 'the same demo video',
                d.same_name && 'the same name',
                d.similar_tagline && `a similar tagline (“${escapeHtml(d.older_tagline)}”)`,
            ].filter(Boolean);
            const list = matched.length > 1 ? `${matched.slice(0, -1).join(', ')} and ${matched[matched.length - 1]}` : matched[0];
            return `${who} made ${link(d.older_url, d.older_name || 'an earlier project')}${where} before this one, with ${list}. If it's the same project, check that the team disclosed it.`;
        }
        case 'repo_unavailable':
            return 'The repo is deleted, private or not a repo link, so it couldn’t be checked.';
        case 'template_repo':
            return `Created from the template ${link(`https://github.com/${d.template}`, d.template)}, so its files arrive in the first commit.`;
        default:
            return escapeHtml(f.kind);
    }
}

// One line on the code comparison: going, finished, or failed.
function codeRunHtml(run) {
    if (!run) return '';
    const time = (iso) => escapeHtml(new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    if (run.status === 'queued') return `<div class="status-info"><i class="fa-solid fa-gears fa-spin"></i> Code comparison starting. It runs on GitHub and takes about 10 to 30 minutes; you can leave this page.</div>`;
    if (run.status === 'running') return `<div class="status-info"><i class="fa-solid fa-gears fa-spin"></i> Comparing code with team members’ older repos and the other projects: ${run.done} of ${run.total || '?'} repos read. You can leave this page.</div>`;
    if (run.status === 'failed') return `<div class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(run.error || 'The code comparison failed.')}</div>`;
    const read = run.stats && run.stats.read != null ? `${Number(run.stats.read).toLocaleString()} repos` : 'the repos';
    return `<div class="status-success"><i class="fa-solid fa-check-circle"></i> Code compared across ${read} (${time(run.finished_at)}). Older repos as they were on ${time(run.snapshot_at)}.</div>`;
}

// A GitHub link to lines of a file at a commit: blob/<sha>/<path>#L1-L9
function codeLink(repo, commit, path, ranges) {
    const [a, b] = (ranges && ranges[0]) || [];
    const url = `https://github.com/${repo}/blob/${commit}/${String(path).split('/').map(encodeURIComponent).join('/')}${a ? `#L${a}-L${b}` : ''}`;
    const where = a ? `${path}, lines ${a}–${b}` : path;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(where)}</a>`;
}

function codeFiles(d) {
    return (d.files || []).slice(0, 3).map((f) =>
        `${codeLink(d.project_repo, d.project_commit, f.file, f.ranges)} ↔ ${codeLink(d.repo, d.commit, f.other_file, f.other_ranges)}`).join('; ');
}

// "Team member @a" / "Team members @a and @b", each linked to their Devpost profile.
function teamMembers(members) {
    const people = (members || []).map((m) =>
        `<a href="${escapeHtml(`https://devpost.com/${m}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(`@${m}`)}</a>`);
    if (people.length > 1) return `Team members ${people.slice(0, -1).join(', ')} and ${people[people.length - 1]}`;
    return `Team member ${people[0] || ''}`;
}

function fmt(iso) {
    return new Date(iso).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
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
