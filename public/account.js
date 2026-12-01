// Player accounts and daily rankings, using Supabase.
// Accounts stay switched off until config.js has the project's URL and key.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let client = null;
let user = null;
let profileName = null;
const listeners = new Set();

export const accountsEnabled = () => Boolean(client);
export const signedIn = () => Boolean(user);
export const onAccountChange = (fn) => listeners.add(fn);

async function loadProfile() {
  profileName = null;
  if (!user) return;
  const { data } = await client.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
  profileName = data?.display_name ?? user.user_metadata?.display_name ?? "Player";
}

export async function initAccounts() {
  if (!SUPABASE_URL || !SUPABASE_KEY || !window.supabase) return;
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  const { data } = await client.auth.getSession();
  user = data.session?.user ?? null;
  await loadProfile();
  client.auth.onAuthStateChange(async (_event, session) => {
    const changed = (session?.user?.id ?? null) !== (user?.id ?? null);
    user = session?.user ?? null;
    if (changed) {
      await loadProfile();
      renderBar();
      listeners.forEach((fn) => fn());
    }
  });
  renderBar();
}

function renderBar() {
  const bar = document.getElementById("account-bar");
  if (!bar || !client) return;
  bar.innerHTML = user
    ? `<span class="muted">Signed in as <strong>${esc(profileName ?? "Player")}</strong></span> <button class="link" id="sign-out">Sign out</button>`
    : `<button class="link" id="sign-in">Sign in or create an account</button>`;
  bar.querySelector("#sign-in")?.addEventListener("click", () => openAccountDialog("signup"));
  bar.querySelector("#sign-out")?.addEventListener("click", () => client.auth.signOut());
}

export function openAccountDialog(mode = "signup") {
  let dialog = document.getElementById("account-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "account-dialog";
    document.body.appendChild(dialog);
  }
  const isSignup = mode === "signup";
  dialog.innerHTML = `
    <form method="dialog" class="account-form" id="account-form" novalidate>
      <h2>${isSignup ? "Create your account" : "Sign in"}</h2>
      <p class="muted">${isSignup ? "Save your scores and see how you rank against everyone else." : "Welcome back."}</p>
      ${isSignup ? `<label for="acc-name">Display name</label><input id="acc-name" maxlength="30" autocomplete="nickname" required>` : ""}
      <label for="acc-email">Email</label>
      <input id="acc-email" type="email" autocomplete="email" required>
      <label for="acc-password">Password</label>
      <input id="acc-password" type="password" minlength="8" autocomplete="${isSignup ? "new-password" : "current-password"}" required>
      ${isSignup ? `<p class="hint muted">At least 8 characters.</p>` : ""}
      <p class="notice" id="acc-error" hidden></p>
      <button class="primary" id="acc-submit" type="submit">${isSignup ? "Create account" : "Sign in"}</button>
      <p class="switch">${isSignup ? "Already have an account?" : "New here?"}
        <button class="link" type="button" id="acc-switch">${isSignup ? "Sign in" : "Create an account"}</button></p>
      <button class="link close" type="button" id="acc-close">Not now</button>
    </form>`;
  const $ = (id) => dialog.querySelector(`#${id}`);
  const showError = (msg) => { $("acc-error").textContent = msg; $("acc-error").hidden = false; };
  $("acc-switch").onclick = () => openAccountDialog(isSignup ? "signin" : "signup");
  $("acc-close").onclick = () => dialog.close();
  $("account-form").onsubmit = async (e) => {
    e.preventDefault();
    const email = $("acc-email").value.trim();
    const password = $("acc-password").value;
    const name = isSignup ? $("acc-name").value.trim() : "";
    if (isSignup && !name) return showError("Choose a display name. Other players won't see your email.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return showError("Enter a valid email address.");
    if (password.length < 8) return showError("Your password needs at least 8 characters.");

    $("acc-submit").disabled = true;
    $("acc-submit").textContent = isSignup ? "Creating account…" : "Signing in…";
    const { data, error } = isSignup
      ? await client.auth.signUp({ email, password, options: { data: { display_name: name } } })
      : await client.auth.signInWithPassword({ email, password });
    $("acc-submit").disabled = false;
    $("acc-submit").textContent = isSignup ? "Create account" : "Sign in";

    if (error) {
      const msg = /invalid login/i.test(error.message)
        ? "That email and password don't match. Check them and try again."
        : /already registered/i.test(error.message)
          ? "There's already an account with that email. Sign in instead."
          : error.message;
      return showError(msg);
    }
    if (isSignup && !data.session) {
      return showError("Check your inbox and tap the confirmation link, then sign in here.");
    }
    dialog.close();
  };
  if (!dialog.open) dialog.showModal();
}

// Saves the day's score (the first one each day counts) and returns the ranking
export async function submitScore(date, score, max, rounds) {
  const { data, error } = await client.rpc("submit_score", { d: date, s: score, mx: max, detail: rounds });
  if (error) throw new Error(error.message);
  return data;
}

// Turns the ranking into a sentence. `got` is this attempt's score, to explain when an earlier attempt counted.
export function describeRank(rank, got) {
  if (!rank) return "";
  const earlier = rank.score !== got ? ` <span class="muted">Your first go today scored ${rank.score}/${rank.max}, so that's the score that counts.</span>` : "";
  const others = rank.players - 1;
  if (others < 1) return `<p>You're the first to finish today. Check back later to see how you rank.${earlier}</p>`;
  const pct = Math.round((rank.beaten / others) * 100);
  const tie = rank.tied ? `, and tied with ${rank.tied}` : "";
  return `<div class="pct">${pct}%</div><p>You beat ${pct}% of the other ${others} ${others === 1 ? "player" : "players"} so far today${tie}.${earlier}</p>`;
}
