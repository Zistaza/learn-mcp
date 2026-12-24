function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BASE_STYLES = `
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 24px; display: flex; justify-content: center; align-items: center; min-height: 100vh; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; width: 100%; max-width: 420px; box-shadow: 0 20px 40px rgba(0,0,0,0.4); }
  h1 { margin: 0 0 8px; font-size: 1.35rem; color: #f8fafc; }
  p { margin: 0 0 18px; color: #94a3b8; font-size: 0.92rem; line-height: 1.45; }
  label { display: block; font-size: 0.85rem; margin: 12px 0 6px; color: #cbd5e1; }
  input, select { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 0.95rem; }
  button { width: 100%; margin-top: 16px; padding: 11px 14px; border-radius: 8px; border: 0; font-size: 0.95rem; font-weight: 600; cursor: pointer; background: #38bdf8; color: #0f172a; }
  button.secondary { background: #334155; color: #e2e8f0; margin-top: 10px; }
  button:disabled { opacity: 0.6; cursor: wait; }
  .tabs { display: flex; gap: 8px; margin-bottom: 14px; }
  .tabs button { margin-top: 0; background: #0f172a; color: #94a3b8; border: 1px solid #334155; }
  .tabs button.active { background: #38bdf8; color: #0f172a; border-color: #38bdf8; }
  .error { margin-top: 12px; padding: 10px; border-radius: 8px; background: #450a0a; border: 1px solid #b91c1c; color: #fecaca; font-size: 0.85rem; display: none; }
  .scopes { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 16px; }
  .scope { background: #0f172a; border: 1px solid #334155; padding: 4px 8px; border-radius: 6px; font-size: 0.8rem; color: #7dd3fc; }
`;

export function renderLoginPage(rawQuery: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stockroom MCP — Sign In</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Stockroom Sales</h1>
    <p>Sign in or create an account to connect your company sales database to your AI client.</p>
    <div class="tabs">
      <button type="button" id="tab-signin" class="active">Sign In</button>
      <button type="button" id="tab-signup">Create Account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" style="display:none;">
        <label for="name">Full Name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Ali Raza" />
      </div>
      <label for="email">Work Email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="ali@karachifoods.pk" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" />
      <button type="submit" id="submit-btn">Sign In</button>
      <div id="error" class="error"></div>
    </form>
  </main>
  <script>
    const oauthQuery = ${JSON.stringify(rawQuery.replace(/^\?/, ""))};
    let mode = "signin";
    const tabIn = document.getElementById("tab-signin");
    const tabUp = document.getElementById("tab-signup");
    const nameWrap = document.getElementById("name-wrap");
    const nameInput = document.getElementById("name");
    const submitBtn = document.getElementById("submit-btn");
    const errBox = document.getElementById("error");

    function setMode(next) {
      mode = next;
      tabIn.classList.toggle("active", next === "signin");
      tabUp.classList.toggle("active", next === "signup");
      nameWrap.style.display = next === "signup" ? "block" : "none";
      nameInput.required = next === "signup";
      submitBtn.textContent = next === "signup" ? "Create Account & Continue" : "Sign In";
      errBox.style.display = "none";
    }

    tabIn.addEventListener("click", () => setMode("signin"));
    tabUp.addEventListener("click", () => setMode("signup"));

    const redirectTarget = new URLSearchParams(window.location.search).get("redirect");
    document.getElementById("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      errBox.style.display = "none";
      submitBtn.disabled = true;
      try {
        const email = document.getElementById("email").value.trim();
        const password = document.getElementById("password").value;
        const name = nameInput.value.trim();
        const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
        const payload = mode === "signup" ? { name, email, password } : { email, password };
        if (oauthQuery && oauthQuery.includes("client_id=")) payload.oauth_query = oauthQuery;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error_description || "Authentication failed");
        }
        if (data.url) {
          window.location.href = data.url;
          return;
        }
        if (oauthQuery && oauthQuery.includes("client_id=")) {
          window.location.href = "/api/auth/oauth2/authorize?" + oauthQuery;
          return;
        }
        if (redirectTarget && redirectTarget.startsWith("/") && !redirectTarget.startsWith("//")) {
          window.location.href = redirectTarget;
          return;
        }
        submitBtn.textContent = "Signed in";
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : String(err);
        errBox.style.display = "block";
      } finally {
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function renderAcceptInvitationPage(searchParams: URLSearchParams): Response {
  const invitationId = searchParams.get("id") ?? "";
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stockroom MCP — Accept Invitation</title>
  <style>${BASE_STYLES}
    .success { margin-top: 12px; padding: 10px; border-radius: 8px; background: #052e16; border: 1px solid #16a34a; color: #bbf7d0; font-size: 0.85rem; display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Accept Company Invitation</h1>
    <p>Sign in with your invited, verified email address, then accept the invitation to join the company.</p>
    <form id="invite-form">
      <label for="invitation-id">Invitation ID</label>
      <input id="invitation-id" name="invitationId" type="text" required value="${escapeHtml(invitationId)}" placeholder="Paste invitation ID" />
      <button type="submit" id="accept-btn">Accept Invitation</button>
      <button type="button" id="signin-btn" class="secondary">Sign In First</button>
      <div id="error" class="error"></div>
      <div id="success" class="success"></div>
    </form>
  </main>
  <script>
    const input = document.getElementById("invitation-id");
    const acceptBtn = document.getElementById("accept-btn");
    const signinBtn = document.getElementById("signin-btn");
    const errBox = document.getElementById("error");
    const okBox = document.getElementById("success");

    // Restore invitation ID from sessionStorage if returning from sign-in
    if (!input.value && sessionStorage.getItem('pendingInvitationId')) {
      input.value = sessionStorage.getItem('pendingInvitationId');
      sessionStorage.removeItem('pendingInvitationId');
    }

    signinBtn.addEventListener("click", () => {
      // Store invitation ID in sessionStorage to avoid OAuth query param conflicts
      const invId = input.value.trim();
      if (invId) {
        sessionStorage.setItem('pendingInvitationId', invId);
      }
      window.location.href = "/login?redirect=" + encodeURIComponent("/accept-invitation");
    });

    document.getElementById("invite-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      errBox.style.display = "none";
      okBox.style.display = "none";
      acceptBtn.disabled = true;
      try {
        const res = await fetch("/api/invitations/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ invitationId: input.value.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error || "Could not accept invitation");
        }
        okBox.textContent = "Joined organization " + data.organizationId + " as " + data.role + ". Reconnect your AI client to select this company.";
        okBox.style.display = "block";
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : String(err);
        errBox.style.display = "block";
      } finally {
        acceptBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function renderConsentPage(searchParams: URLSearchParams): Response {
  const clientId = searchParams.get("client_id") ?? "MCP Client";
  const scopes = (searchParams.get("scope") ?? "openid profile email")
    .split(/\s+/)
    .filter(Boolean);
  const rawQuery = searchParams.toString();

  const scopeBadges = scopes
    .map((s) => `<span class="scope">${escapeHtml(s)}</span>`)
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stockroom MCP — Authorize Client</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Authorize Stockroom Access</h1>
    <p>Client <strong>${escapeHtml(clientId)}</strong> wants permission to access your Stockroom company sales data.</p>
    <div id="org-wrap" style="display:none;">
      <label for="org-select">Company</label>
      <select id="org-select"></select>
    </div>
    <label>Requested permissions</label>
    <div class="scopes">${scopeBadges}</div>
    <button type="button" id="allow-btn">Allow Access</button>
    <button type="button" id="deny-btn" class="secondary">Deny</button>
    <div id="error" class="error"></div>
  </main>
  <script>
    const oauthQuery = ${JSON.stringify(rawQuery)};
    const orgWrap = document.getElementById("org-wrap");
    const orgSelect = document.getElementById("org-select");
    const allowBtn = document.getElementById("allow-btn");
    const denyBtn = document.getElementById("deny-btn");
    const errBox = document.getElementById("error");

    (async () => {
      try {
        const res = await fetch("/api/auth/organization/list");
        if (!res.ok) return;
        const orgs = await res.json();
        if (Array.isArray(orgs) && orgs.length > 0) {
          orgWrap.style.display = "block";
          for (const org of orgs) {
            const opt = document.createElement("option");
            opt.value = org.id;
            opt.textContent = org.name;
            orgSelect.appendChild(opt);
          }
        }
      } catch {}
    })();

    async function submitConsent(accept) {
      errBox.style.display = "none";
      allowBtn.disabled = true;
      denyBtn.disabled = true;
      try {
        if (accept && orgSelect.value) {
          await fetch("/api/auth/organization/set-active", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId: orgSelect.value }),
          });
        }
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accept, oauth_query: oauthQuery }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) {
          throw new Error(data.message || data.error_description || "Consent failed");
        }
        window.location.href = data.url;
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : String(err);
        errBox.style.display = "block";
        allowBtn.disabled = false;
        denyBtn.disabled = false;
      }
    }

    allowBtn.addEventListener("click", () => submitConsent(true));
    denyBtn.addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
