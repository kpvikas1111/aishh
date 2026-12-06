/* Login + registration page behaviour. */
(function () {
  "use strict";

  function wireErrorBox(box) {
    if (!box) return { show: () => {}, clear: () => {} };
    return {
      show(message) {
        box.textContent = message;
        box.classList.remove("hidden");
        box.classList.add("flex");
      },
      clear() {
        box.textContent = "";
        box.classList.add("hidden");
        box.classList.remove("flex");
      },
    };
  }

  // ------------------------------------------------------------------ login
  const loginForm = document.getElementById("loginForm");
  if (loginForm) {
    const error = wireErrorBox(document.getElementById("formError"));
    const submit = document.getElementById("loginSubmit");
    const emailInput = document.getElementById("loginEmail");
    const passwordInput = document.getElementById("loginPassword");

    document.querySelectorAll(".demo-account").forEach((button) => {
      button.addEventListener("click", () => {
        emailInput.value = button.dataset.email || "";
        passwordInput.value = button.dataset.password || "";
        error.clear();
        passwordInput.focus();
      });
    });

    loginForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.clear();

      const email = emailInput.value.trim();
      const password = passwordInput.value;
      if (!email || !password) {
        error.show("Enter both your email and password.");
        return;
      }

      UI.setButtonLoading(submit, true, "Signing in…");
      try {
        const data = await API.post("/api/login", { email, password });
        UI.toast("Signed in — loading your dashboard.", "success", 1600);
        const next = loginForm.dataset.next || "";
        const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "";
        window.setTimeout(() => {
          window.location.href = safeNext || data.redirect || "/";
        }, 300);
      } catch (requestError) {
        UI.setButtonLoading(submit, false);
        error.show(requestError.message);
      }
    });
  }

  // --------------------------------------------------------------- register
  const registerForm = document.getElementById("registerForm");
  if (registerForm) {
    const error = wireErrorBox(document.getElementById("formError"));
    const submit = document.getElementById("registerSubmit");
    const nameInput = document.getElementById("registerName");
    const emailInput = document.getElementById("registerEmail");
    const passwordInput = document.getElementById("registerPassword");

    registerForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.clear();

      const name = nameInput.value.trim();
      const email = emailInput.value.trim();
      const password = passwordInput.value;

      if (!name || !email || !password) {
        error.show("Name, email and password are all required.");
        return;
      }
      if (password.length < 6) {
        error.show("Password must be at least 6 characters.");
        return;
      }

      UI.setButtonLoading(submit, true, "Creating account…");
      try {
        await API.post("/api/register", { name, email, password });
        UI.toast("Account created. Redirecting to sign in…", "success", 2200);
        window.setTimeout(() => {
          window.location.href = "/login?registered=1";
        }, 600);
      } catch (requestError) {
        UI.setButtonLoading(submit, false);
        error.show(requestError.message);
      }
    });
  }
})();
