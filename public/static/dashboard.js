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
        } else if (data.pages_pending > 0 || data.commits_pending > 0) {
            await finishRefresh(id, data);
        } else {
            setStatus(`<p class="status-info">Up to date. You can refresh to pick up new projects or commits.</p>`);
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

    // ---------- Refresh: Devpost gallery, then GitHub links, then repo history ----------

    async function refresh(id, { firstTime = false } = {}) {
        if (busy) return;
        busy = true;
        fetchButton.disabled = true;
        fetchButton.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Working...`;
        try {
            setStatus(`<p class="status-info"><i class="fa-solid fa-gears fa-spin"></i> ${firstTime ? 'First look at this hackathon. ' : ''}Reading the Devpost gallery...</p>`);
            const response = await fetch(`/api/checks/${encodeURIComponent(id)}/refresh`, { method: 'POST', credentials: 'include' });
            const result = await response.json().catch(() => ({}));
            if (response.status === 429 && result.cooldown) {
                // Someone refreshed this hackathon recently; their results are already here.
                setStatus(`<p class="status-info">${escapeHtml(result.error)}</p>`);
            } else if (!response.ok) {
                throw new Error(result.error || `Reading Devpost failed (${response.status}).`);
            }
            const data = await loadCheck(id);
            if (current === id) render(data);
            await runPending(id, data, result.message);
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
                say(`Checking commit history: ${done} of ${total} repos...`);
            });
            data = await loadCheck(id);
            if (current === id) render(data);
        }
        if (current === id) setStatus(`<p class="status-success"><i class="fa-solid fa-check-circle"></i> Done. ${data.project_count} projects checked.</p>`);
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
                ? 'Set by you. Repos whose first commit is before this time are flagged as started early.'
                : 'Please check this. It’s when Devpost submissions opened, which can be later than when hacking really began, so some projects may be wrongly flagged as started early.';

        const links = data.project_links || [];
        const githubs = data.github_links || [];
        const firstCommits = data.first_commits || [];
        const statuses = data.commit_validity_status || [];
        const name = (link) => link.substring(link.lastIndexOf('/') + 1);

        document.getElementById('total-projects-count').textContent = links.length;
        document.getElementById('flagged-projects-count').textContent = statuses.filter(isFlagged).length;
        document.getElementById('missing-github-count').textContent = statuses.filter((s) => s === 'NA').length;

        const missing = links.map((link, i) => ({ link, status: statuses[i] })).filter((p) => p.status === 'NA');
        document.getElementById('missing-github-projects-container').innerHTML = missing.length
            ? dropdown('missing-github-dropdown', 'fa-exclamation-triangle', `${missing.length} project(s) without a GitHub link`,
                missing.map((p) => `
                    <li class="project-item missing-link">
                        <a href="${escapeHtml(p.link)}" target="_blank" rel="noopener noreferrer" class="project-name">${escapeHtml(name(p.link))}</a>
                        <div class="project-status">No GitHub link on the Devpost page</div>
                    </li>`))
            : links.length ? `<div class="status-success"><i class="fas fa-check-circle"></i> Every project read so far has a GitHub link</div>` : emptyNote();

        const flagged = links.map((link, i) => ({ link, github: githubs[i], first: firstCommits[i], status: statuses[i] })).filter((p) => isFlagged(p.status));
        document.getElementById('flagged-projects-container').innerHTML = flagged.length
            ? dropdown('flagged-projects-dropdown', 'fa-clock', `${flagged.length} flagged project(s)`,
                flagged.map((p) => {
                    const proof = (p.status === 'early' || p.status === 'both') && p.first ? ` (first commit ${escapeHtml(fmt(p.first))})` : '';
                    const repo = p.github && p.github !== 'no GitHub link found'
                        ? ` &middot; <a href="${escapeHtml(p.github)}" target="_blank" rel="noopener noreferrer">View GitHub</a>` : '';
                    return `
                    <li class="project-item flagged-project">
                        <a href="${escapeHtml(p.link)}" target="_blank" rel="noopener noreferrer" class="project-name">${escapeHtml(name(p.link))}</a>
                        <div class="project-status">${FLAG_REASONS[p.status] || 'Flagged'}${proof}${repo}</div>
                    </li>`;
                }))
            : links.length && !data.pages_pending && !data.commits_pending ? `<div class="status-success"><i class="fas fa-check-circle"></i> No flagged projects</div>` : emptyNote();

        let status = `<div class="status-info"><i class="fas fa-info-circle"></i> Devpost last read: ${data.last_scraped_at ? escapeHtml(new Date(data.last_scraped_at).toLocaleString()) : 'not yet'}</div>`;
        if (data.pages_pending > 0) status += `<div class="status-info"><i class="fas fa-hourglass-half"></i> ${data.pages_pending} project page(s) still to read</div>`;
        if (data.commits_pending > 0) status += `<div class="status-info"><i class="fas fa-hourglass-half"></i> ${data.commits_pending} repo(s) still to check</div>`;
        if (links.length && !data.pages_pending && !data.commits_pending) status += `<div class="status-success"><i class="fas fa-check-circle"></i> All ${links.length} projects checked</div>`;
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
async function postInBatches(url, onProgress) {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let last = -1;
    let waits = 0;
    for (;;) {
        const response = await fetch(url, { method: 'POST', credentials: 'include' });
        const result = await response.json().catch(() => ({ error: `request failed (${response.status})` }));
        if (result.retry && waits < 6) {
            if (onProgress) onProgress(result.next ?? 0, result.total ?? 0, true);
            waits += 1;
            await sleep(5000 * waits);
            continue;
        }
        if (!response.ok || result.error) throw new Error(result.error || `request failed (${response.status})`);
        if (onProgress) onProgress(result.next ?? 0, result.total ?? 0, false);
        // Stop when done, or when a batch made no progress (so a stuck project can't loop forever).
        if (result.done || !(result.next > last)) return result;
        last = result.next;
        waits = 0;
        await sleep(1000);
    }
}

const FLAG_REASONS = {
    early: 'First commit is from before hacking started',
    judging: 'Commits between the deadline and the end of judging',
    both: 'First commit before the start, and commits during judging',
    unavailable: 'Repo deleted or private',
};

function isFlagged(status) {
    return status !== true && status !== 'NA' && status !== undefined && status !== null;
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
