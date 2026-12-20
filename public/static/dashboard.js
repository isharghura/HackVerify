document.addEventListener('DOMContentLoaded', function () {
    const form = document.getElementById("verificationForm");
    if (form) {
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const devpostInput = document.getElementById("devpost");
            const websiteInput = document.getElementById("website");

            if (!devpostInput || !devpostInput.value) {
                alert("Please enter your hackathon's Devpost link!");
                return;
            }
            if (!websiteInput || !websiteInput.value) {
                alert("Please enter your hackathon's website link!");
                return;
            }

            const cleanedDevpostLink = cleanDevpostLink(devpostInput.value);

            try {
                const response = await fetch("/submissions", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        devpost: cleanedDevpostLink,
                        website: document.getElementById("website").value
                    }),
                    credentials: "include"
                });

                if (!response.ok) {
                    const errorResponse = response.clone();
                    let errorData;
                    try {
                        errorData = await errorResponse.json();
                    } catch {
                        errorData = { error: await errorResponse.text() };
                    }
                    throw new Error(errorData.error || errorData.message || "submission failed");
                }

                const data = await response.json();
                alert("Thanks, reviewing your submission!");
                form.reset();
            } catch (error) {
                console.error("submission error:", error);
                alert(error.message || "Submission failed. Please try again.");
            }
        });
    } else {
        console.warn("Verfication form not found");
    }

    const logoutButton = document.querySelector('.logout-button');
    if (logoutButton) {
        logoutButton.addEventListener('click', handleLogout);
    } else {
        console.warn("Logout button not found");
    }
});

async function handleLogout() {
    try {
        const response = await fetch("/logout", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            credentials: "include"
        });

        if (!response.ok) {
            const errorResponse = response.clone();
            let errorData;
            try {
                errorData = await errorResponse.json();
            } catch {
                errorData = { error: await errorResponse.text() };
            }
            throw new Error(errorData.error || "logout failed");
        }

        const data = await response.json();
        console.log("logout successful", data);
        alert("Logged out successfully!");
        window.location.href = "/";
    } catch (error) {
        console.error("logout error:", error);
        alert("Logout failed. Please try again.");
    }
}

// get user's hackathons if they've been verified
// when user clicks hackathon displays its data
document.addEventListener('DOMContentLoaded', function () {
    const linkedinId = document.body.dataset.linkedinId;

    const submitHackathonView = document.getElementById('submit-hackathon-view');
    const hackathonDetailContainer = document.getElementById('hackathon-detail-view-container');

    const hackathonsListDiv = document.querySelector('.hackathons-list');
    const submitHackathonTab = document.getElementById('submit-hackathon-tab');

    const detailHackathonName = document.getElementById('hackathon-detail-name');
    const detailDevpostLink = document.getElementById('hackathon-detail-devpost-link');
    const detailInfoDiv = document.getElementById('hackathon-detail-info');
    const fetchDataButton = document.getElementById('fetch-data-button');
    const fetchStatusDiv = document.getElementById('fetch-process-status');

    let currentActiveHackathonLink = null;

    // changing tabs
    function setActiveView(viewToShow) {
        submitHackathonView.style.display = 'none';
        hackathonDetailContainer.style.display = 'none';
        viewToShow.style.display = 'block';
    }

    // activating tab
    function setActiveSidebarTab(activeTabElement) {
        document.querySelectorAll('.sidebar .sidebar-tab.active').forEach(tab => {
            tab.classList.remove('active');
        });
        if (activeTabElement) {
            activeTabElement.classList.add('active');
        }
    }

    submitHackathonTab.addEventListener('click', () => {
        setActiveSidebarTab(submitHackathonTab);
        setActiveView(submitHackathonView);
        currentActiveHackathonLink = null;
    });

    // load the user's hackathons
    function loadUserHackathons() {
        if (!linkedinId) {
            hackathonsListDiv.innerHTML = `<div class="no-hackathons"><i class="fa-solid fa-circle-exclamation"></i> LinkedIn ID not found.</div>`;
            return;
        }
        hackathonsListDiv.innerHTML = `<div class="loading-hackathons"><i class="fa-solid fa-spinner fa-spin"></i> Loading your hackathons...</div>`;

        fetch(`/user-hackathons/${linkedinId}`)
            .then(response => {
                if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                return response.json();
            })
            .then(hackathons => {
                hackathonsListDiv.innerHTML = '';
                if (hackathons.length === 0) {
                    hackathonsListDiv.innerHTML = `<div class="no-hackathons"><i class="fa-solid fa-folder-open"></i> No verified hackathons yet.</div>`;
                    return;
                }
                hackathons.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
                hackathons.forEach(hackathon => createHackathonSidebarTab(hackathon));
            })
            .catch(error => {
                console.error('Error fetching hackathons:', error);
                hackathonsListDiv.innerHTML = `<div class="no-hackathons error-message"><i class="fa-solid fa-triangle-exclamation"></i> Error loading hackathons.</div>`;
            });
    }

    // sidebar creation
    function createHackathonSidebarTab(hackathon) {
        const hackathonTab = document.createElement('div');
        hackathonTab.className = 'sidebar-tab hackathon-item';
        hackathonTab.innerHTML = `<i class="fa-solid fa-trophy"></i> <span class="hackathon-name">${hackathon.name}</span>`;
        hackathonTab.dataset.devpostLink = hackathon.devpost_link;
        hackathonTab.dataset.hackathonName = hackathon.name;

        hackathonTab.addEventListener('click', function () {
            setActiveSidebarTab(this);
            setActiveView(hackathonDetailContainer);
            currentActiveHackathonLink = this.dataset.devpostLink;
            displayHackathonDetails(this.dataset.hackathonName, this.dataset.devpostLink);
        });
        hackathonsListDiv.appendChild(hackathonTab);
    }

    // display hackathon's details that was clicked
    async function displayHackathonDetails(name, devpostLink) {
        const cleanedDevpostLink = cleanDevpostLink(devpostLink);
        detailDevpostLink.href = cleanedDevpostLink;

        detailHackathonName.textContent = name;
        detailDevpostLink.href = devpostLink;
        const displayDevpostName = devpostLink.replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
        detailDevpostLink.textContent = displayDevpostName ? displayDevpostName : "View on Devpost";

        // show loading state
        document.getElementById('missing-github-projects-container').innerHTML = `
        <div class="loading-details"><i class="fa-solid fa-spinner fa-spin"></i> Loading project details...</div>
    `;
        document.getElementById('flagged-projects-container').innerHTML = `
        <div class="loading-details"><i class="fa-solid fa-spinner fa-spin"></i> Loading project details...</div>
    `;
        document.getElementById('data-status-container').innerHTML = `
        <div class="loading-details"><i class="fa-solid fa-spinner fa-spin"></i> Loading data status...</div>
    `;

        const fetchStatusDiv = document.getElementById('fetch-process-status');
        const fetchDataButton = document.getElementById('fetch-data-button');

        try {
            // see if backend already has hackathon's data
            const initialDetailsResponse = await fetch(`/hackathon-details?link=${encodeURIComponent(cleanedDevpostLink)}`);
            if (!initialDetailsResponse.ok) {
                const errorData = await initialDetailsResponse.json().catch(() => ({ error: "failed to parse error response" }));
                throw new Error(`failed to fetch initial details (${initialDetailsResponse.status}): ${errorData.error || initialDetailsResponse.statusText}`);
            }
            const initialData = await initialDetailsResponse.json();

            if (initialData.error) {
                throw new Error(`${initialData.error}`);
            }

            let {
                project_links: projectLinks,
                github_links: githubLinks,
                commit_validity_status: commitStatus,
            } = initialData;

            projectLinks = projectLinks || [];
            githubLinks = githubLinks || [];
            commitStatus = commitStatus || [];

            // check if we need to validate commits
            if (projectLinks.length > 0 && (commitStatus.length === 0 || projectLinks.length > commitStatus.length)) {
                let verificationReason = commitStatus.length === 0
                    ? "Commits not yet verified."
                    : `New projects detected, re-validating.`;

                fetchStatusDiv.innerHTML = `<p class="status-info"><i class="fa-solid fa-gears fa-spin"></i> ${verificationReason} Validating now...</p>`;

                try {
                    const validationResult = await postInBatches('/validate_commits', { devpost_link_to_check: cleanedDevpostLink }, (done, total) => {
                        fetchStatusDiv.innerHTML = `<p class="status-info"><i class="fa-solid fa-gears fa-spin"></i> ${verificationReason} Checked ${done} of ${total} projects...</p>`;
                    });

                    // update with validated data
                    commitStatus = validationResult.commit_validity_status || [];
                    initialData.commit_validity_status = commitStatus;
                    fetchStatusDiv.innerHTML = `<p class="status-success"><i class="fa-solid fa-check-circle"></i> Commit verification complete!</p>`;
                } catch (validationError) {
                    console.error("error during commit verification:", validationError);
                    fetchStatusDiv.innerHTML = `<p class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> Auto commit verification failed: ${validationError.message}, try again!</p>`;
                }
            } else if (projectLinks.length === 0) {
                fetchStatusDiv.innerHTML = `<p class="status-info">No projects found for this hackathon, fetch the hackathon's data first!</p>`;
            } else {
                fetchStatusDiv.innerHTML = `<p class="status-info">Project details and commits loaded</p>`;
            }

            // update the UI with the final data
            updateHackathonDetails({
                data_exists: initialData.data_exists,
                last_scraped_at: initialData.last_scraped_at,
                datesandtimes: initialData.datesandtimes,
                judging_end: initialData.judging_end,
                hacking_start: initialData.hacking_start,
                hacking_start_confirmed: initialData.hacking_start_confirmed,
                judging_from_devpost: initialData.judging_from_devpost,
                project_links: projectLinks,
                github_links: githubLinks,
                commit_validity_status: commitStatus
            });

        } catch (error) {
            console.error("Error loading hackathon details:", error);
            document.getElementById('missing-github-projects-container').innerHTML = `
            <div class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> Error loading projects: ${error.message}</div>
        `;
            document.getElementById('flagged-projects-container').innerHTML = `
            <div class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> Error loading projects: ${error.message}</div>
        `;
            document.getElementById('data-status-container').innerHTML = `
            <div class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> Error loading data status: ${error.message}</div>
        `;
        } finally {
            if (fetchDataButton) fetchDataButton.disabled = false;
        }
    }

    
    // update the info that is currently known about the hackathon
    function updateHackathonDetails(data) {
        // update basic info
        document.getElementById('last-fetched-time').textContent =
            data.last_scraped_at ? new Date(data.last_scraped_at).toLocaleString() : 'Never';

        if (data.datesandtimes && data.datesandtimes.length === 2) {
            const fmt = (d) => new Date(d).toLocaleString([], {
                year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
            });
            let period = `${fmt(data.datesandtimes[0])} - ${fmt(data.datesandtimes[1])}`;
            if (data.judging_end) {
                period += `, judging until ${fmt(data.judging_end)}` +
                    (data.judging_from_devpost ? '' : ' (assumed: 48 hours after the deadline)');
            }
            document.getElementById('hackathon-period').textContent = period;
        }

        // hacking start: prefilled guess until the organizer confirms it
        const startInput = document.getElementById('hacking-start-input');
        const startNote = document.getElementById('hacking-start-note');
        startInput.value = data.hacking_start ? toLocalInputValue(data.hacking_start) : '';
        startNote.classList.toggle('needs-confirm', !data.hacking_start_confirmed);
        startNote.textContent = data.hacking_start_confirmed
            ? 'Confirmed. Repos with commits before this time are flagged as started early.'
            : 'Please confirm. This is when Devpost submissions opened, which can be later than when hacking really began, so some projects may be wrongly flagged as started early.';

        // update stats
        const projectLinks = data.project_links || [];
        const githubLinks = data.github_links || [];
        const commitStatus = data.commit_validity_status || [];

        document.getElementById('total-projects-count').textContent = projectLinks.length;

        const flaggedCount = commitStatus.filter(isFlagged).length;
        document.getElementById('flagged-projects-count').textContent = flaggedCount;

        const missingGithubCount = commitStatus.filter(status => status === "NA").length;
        document.getElementById('missing-github-count').textContent = missingGithubCount;

        // create dropdown for missing GitHub projects
        const missingGithubProjects = [];
        for (let i = 0; i < projectLinks.length; i++) {
            if (commitStatus[i] === "NA") {
                missingGithubProjects.push({
                    projectLink: projectLinks[i],
                    githubLink: githubLinks[i] || "no GitHub link found"
                });
            }
        }

        let missingGithubHtml;
        if (missingGithubProjects.length > 0) {
            const listItems = missingGithubProjects.map(item => `
            <li class="project-item missing-link">
                <a href="${item.projectLink}" target="_blank" class="project-name">
                    ${item.projectLink.substring(item.projectLink.lastIndexOf('/') + 1)}
                </a>
                <div class="project-status">${item.githubLink}</div>
            </li>
        `).join('');

            missingGithubHtml = `
            <details class="projects-dropdown missing-github-dropdown" open>
                <summary>
                    <i class="fas fa-exclamation-triangle"></i>
                    ${missingGithubProjects.length} project(s) missing GitHub links
                    <span class="dropdown-arrow"></span>
                </summary>
                <ul class="project-list">${listItems}</ul>
            </details>
        `;
        } else {
            missingGithubHtml = `
            <div class="status-success">
                <i class="fas fa-check-circle"></i> All projects have GitHub links available
            </div>
        `;
        }
        document.getElementById('missing-github-projects-container').innerHTML = missingGithubHtml;

        // create dropdown for flagged projects (commits outside timeframe)
        const flaggedProjects = [];
        for (let i = 0; i < projectLinks.length; i++) {
            if (isFlagged(commitStatus[i])) {
                flaggedProjects.push({
                    projectLink: projectLinks[i],
                    githubLink: githubLinks[i] || "no GitHub link found",
                    reason: FLAG_REASONS[commitStatus[i]] || FLAG_REASONS[false]
                });
            }
        }

        let flaggedProjectsHtml;
        if (flaggedProjects.length > 0) {
            const listItems = flaggedProjects.map(item => `
            <li class="project-item flagged-project">
                <a href="${item.projectLink}" target="_blank" class="project-name">
                    ${item.projectLink.substring(item.projectLink.lastIndexOf('/') + 1)}
                </a>
                <div class="project-status">
                    ${item.reason}
                    ${item.githubLink === "no GitHub link found" ? "" : ` &middot; <a href="${item.githubLink}" target="_blank">View GitHub</a>`}
                </div>
            </li>
        `).join('');

            flaggedProjectsHtml = `
            <details class="projects-dropdown flagged-projects-dropdown" open>
                <summary>
                    <i class="fas fa-clock"></i>
                    ${flaggedProjects.length} flagged project(s)
                    <span class="dropdown-arrow"></span>
                </summary>
                <ul class="project-list">${listItems}</ul>
            </details>
        `;
        } else {
            flaggedProjectsHtml = `
            <div class="status-success">
                <i class="fas fa-check-circle"></i> No flagged projects
            </div>
        `;
        }
        document.getElementById('flagged-projects-container').innerHTML = flaggedProjectsHtml;

        // update data status
        let statusHtml = `
        <div class="status-info">
            <i class="fas fa-info-circle"></i> Data last fetched: 
            ${data.last_scraped_at ? new Date(data.last_scraped_at).toLocaleString() : 'Never'}
        </div>
    `;

        if (data.project_links && data.project_links.length > 0) {
            statusHtml += `
            <div class="status-success">
                <i class="fas fa-check-circle"></i> ${data.project_links.length} projects processed
            </div>
        `;
        }

        document.getElementById('data-status-container').innerHTML = statusHtml;
    }    

    // organizer sets when hacking started, then the commit check re-runs
    document.getElementById('hacking-start-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = document.getElementById('hacking-start-input');
        const note = document.getElementById('hacking-start-note');
        const saveButton = event.target.querySelector('button');
        if (!currentActiveHackathonLink || !input.value) return;
        saveButton.disabled = true;
        try {
            const response = await fetch('/hackathon-start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    devpost_link: cleanDevpostLink(currentActiveHackathonLink),
                    hacking_start: new Date(input.value).toISOString()
                })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'Could not save the start time.');
            note.textContent = 'Saved. Re-checking commits...';
            await displayHackathonDetails(detailHackathonName.textContent, currentActiveHackathonLink);
        } catch (error) {
            note.classList.add('needs-confirm');
            note.textContent = error.message;
        } finally {
            saveButton.disabled = false;
        }
    });

    // call our apis to get data
    if (fetchDataButton) {
        fetchDataButton.addEventListener('click', async function () {
            const button = this;

            // error checking
            if (!currentActiveHackathonLink) {
                document.getElementById('fetch-process-status').innerHTML = `<p class="status-error">error: No active hackathon selected to fetch data for</p>`;
                return;
            }

            const cleanedDevpostLink = cleanDevpostLink(currentActiveHackathonLink);

            // extracting data / loading message
            button.disabled = true;
            button.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Processing...`;
            const localFetchStatusDiv = document.getElementById('fetch-process-status');
            localFetchStatusDiv.innerHTML = `<p class="status-info">Step 1/2: Scraping Devpost for project links...</p>`;

            // scrape the hackathon's devpost link
            try {
                const scrapeResponse = await fetch('/scrape_devpost_link', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ devpost_link: cleanedDevpostLink })
                });
                const scrapeResult = await scrapeResponse.json();
                if (!scrapeResponse.ok) throw new Error(scrapeResult.error || `scraping devpost failed (${scrapeResponse.status})`);

                const projectsMsg = scrapeResult.message || (scrapeResult.project_links ? `Found ${scrapeResult.project_links.length} projects.` : "Projects fetched");
                localFetchStatusDiv.innerHTML = `<p class="status-info">Step 1/2: ${projectsMsg}<br>Step 2/2: Fetching GitHub links...</p>`;

                const githubResult = await postInBatches('/get_all_github_links', { devpost_link: cleanedDevpostLink }, (done, total, waiting) => {
                    const note = waiting ? ' Devpost asked us to slow down, waiting a moment...' : '...';
                    localFetchStatusDiv.innerHTML = `<p class="status-info">Step 1/2: ${projectsMsg}<br>Step 2/2: Fetching GitHub links (${done} of ${total})${note}</p>`;
                });

                const githubLinks = githubResult.github_links || [];
                const githubsMsg = `Found ${githubLinks.filter(link => link !== "no GitHub link found").length} GitHub links.`;
                localFetchStatusDiv.innerHTML = `<p class="status-success"><i class="fa-solid fa-check-circle"></i> Data fetch complete! ${githubsMsg} Refreshing details and verifying commits if needed...</p>`;

            } catch (error) {
                console.error('error during hackathon data fetch process:', error);
                localFetchStatusDiv.innerHTML = `<p class="status-error"><i class="fa-solid fa-triangle-exclamation"></i> Fetch Error: ${error.message}</p>`;
            } finally {
                button.disabled = false;
                button.innerHTML = '<i class="fa-solid fa-cloud-download"></i> Fetch Hackathon Data';
                if (currentActiveHackathonLink) {
                    displayHackathonDetails(detailHackathonName.textContent || "Selected Hackathon", currentActiveHackathonLink);
                }
            }
        });
    }

    // setup
    setActiveView(submitHackathonView);
    setActiveSidebarTab(submitHackathonTab);
    loadUserHackathons();
});

// The server handles long lists a batch at a time (Cloudflare caps outside requests per call).
// Keep calling with `start` until it says done, reporting progress along the way.
// If the server says the source is rate limiting (503 + retry), wait longer each time and resume.
async function postInBatches(url, body, onProgress) {
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    let start = 0;
    let waits = 0;
    for (;;) {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ ...body, start })
        });
        const result = await response.json().catch(() => ({ error: `request failed (${response.status})` }));
        if (result.retry && waits < 6) {
            if (onProgress) onProgress(result.next ?? start, result.total ?? 0, true);
            waits += 1;
            start = result.next ?? start;
            await sleep(5000 * waits);
            continue;
        }
        if (!response.ok || result.error) throw new Error(result.error || `request failed (${response.status})`);
        if (onProgress) onProgress(result.next ?? 0, result.total ?? 0, false);
        if (result.done || !(result.next > start)) return result;
        start = result.next;
        waits = 0;
        await sleep(1000);
    }
}

// Commit check results: true = clean, "NA" = no GitHub link, anything else is a flag with a reason.
// (false is the old true/false format, from before reasons existed.)
const FLAG_REASONS = {
    early: "Commits from before the hackathon started",
    judging: "Commits between the deadline and the end of judging",
    both: "Commits before the start and during judging",
    unavailable: "Repo deleted or private",
    false: "Commits outside the hackathon"
};

function isFlagged(status) {
    return status !== true && status !== "NA" && status !== undefined && status !== null;
}

// ISO time -> "YYYY-MM-DDTHH:MM" in the browser's time zone, for <input type="datetime-local">
function toLocalInputValue(iso) {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// clean devpost url
function cleanDevpostLink(url) {
    if (!url) return url;
    try {
        const parsed = new URL(url);
        return `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`.replace(/\/$/, '');
    } catch (e) {
        console.error("Invalid URL:", url);
        return url;
    }
}