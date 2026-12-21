// Every <form data-check-form>: paste a Devpost link, pass Turnstile, start a check, then open it.
// Starting a check needs no account. The check belongs to this browser (or the signed-in account).
(function () {
    const forms = [...document.querySelectorAll('form[data-check-form]')];
    if (forms.length === 0) return;

    const widgets = new Map(); // form -> { id, token }

    function setMessage(form, text, kind) {
        const box = form.querySelector('.check-form-message');
        if (!box) return;
        box.textContent = text || '';
        box.dataset.kind = kind || '';
    }

    function devpostLink(raw) {
        try {
            const url = new URL(raw.trim().includes('://') ? raw.trim() : `https://${raw.trim()}`);
            return /^[a-z0-9-]+\.devpost\.com$/i.test(url.hostname) ? `https://${url.hostname.toLowerCase()}` : null;
        } catch {
            return null;
        }
    }

    // Wait for Turnstile to hand us a token. Usually it's there before anyone clicks; sometimes Turnstile
    // asks the person to tick a box first, so after a moment say so, and keep waiting for up to 2 minutes.
    async function tokenFor(form) {
        for (let i = 0; i < 480; i++) {
            const token = widgets.get(form)?.token;
            if (token) return token;
            if (i === 6) setMessage(form, 'Please tick “Verify you are human” below the box. Your check starts right after.', 'info');
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return null;
    }

    async function submit(form, event) {
        event.preventDefault();
        const input = form.querySelector('input[name="devpost"]');
        const button = form.querySelector('button[type="submit"]');
        const link = devpostLink(input.value);
        if (!link) {
            setMessage(form, "That doesn't look like a hackathon's Devpost link. It looks like https://yourhackathon.devpost.com", 'error');
            input.focus();
            return;
        }

        button.disabled = true;
        setMessage(form, 'Confirming you’re human...', 'info');
        const token = await tokenFor(form);
        if (!token) {
            setMessage(form, 'The human check didn’t finish. Please tick the box, or refresh the page, and press Check again.', 'error');
            button.disabled = false;
            return;
        }

        setMessage(form, 'Starting your check...', 'info');
        try {
            const response = await fetch('/api/checks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ devpost_link: link, turnstile_token: token }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || `Something went wrong (${response.status}). Please try again.`);
            window.location.href = `/dashboard?check=${encodeURIComponent(result.id)}`;
        } catch (error) {
            setMessage(form, error.message, 'error');
            button.disabled = false;
            // A Turnstile token works once, so get a fresh one for the next try.
            const widget = widgets.get(form);
            if (widget && window.turnstile) {
                widget.token = null;
                window.turnstile.reset(widget.id);
            }
        }
    }

    window.hvRenderTurnstile = async function () {
        let siteKey;
        try {
            siteKey = (await (await fetch('/api/config')).json()).turnstile_site_key;
        } catch {
            forms.forEach((form) => setMessage(form, 'Couldn’t reach HackVerify. Please refresh the page.', 'error'));
            return;
        }
        for (const form of forms) {
            const slot = form.querySelector('.turnstile-slot');
            const widget = { id: null, token: null };
            widgets.set(form, widget);
            widget.id = window.turnstile.render(slot, {
                sitekey: siteKey,
                theme: 'dark',
                appearance: 'interaction-only', // most people never see it; it shows only when it needs a tick
                size: 'flexible',
                callback: (token) => { widget.token = token; },
                'expired-callback': () => { widget.token = null; },
                'error-callback': () => { widget.token = null; },
            });
        }
    };

    forms.forEach((form) => form.addEventListener('submit', (event) => submit(form, event)));

    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=hvRenderTurnstile';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
})();
