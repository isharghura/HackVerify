// Every "Sign In" link: skip LinkedIn if already signed in.
document.querySelectorAll('a[href="/auth/linkedin"]').forEach((link) => {
    link.addEventListener("click", async (event) => {
        event.preventDefault();
        try {
            const response = await fetch("/check-auth", { credentials: "include" });
            window.location.href = response.ok ? "/dashboard" : "/auth/linkedin";
        } catch (error) {
            console.error("Error:", error);
            window.location.href = "/auth/linkedin";
        }
    });
});
