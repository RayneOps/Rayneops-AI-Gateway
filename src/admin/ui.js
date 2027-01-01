/* global TextDecoderStream,document,fetch,location,Blob,URL,performance,FormData */
const root = document.querySelector("section"),
  nav = document.querySelector("nav"),
  notice = document.querySelector("#notice");
let csrf = "",
  page = "Overview",
  appId = "",
  modelId = "";
const json = (x) => JSON.stringify(x, null, 2);
function node(tag, text, parent = root) {
  const el = document.createElement(tag);
  el.textContent = text ?? "";
  parent.append(el);
  return el;
}
function run(fn) {
  return async (e) => {
    e.preventDefault();
    notice.textContent = "";
    try {
      await fn();
    } catch (error) {
      notice.textContent = error.message;
      notice.scrollIntoView();
    }
  };
}
function button(text, fn, parent = root) {
  const b = node("button", text, parent);
  b.onclick = run(fn);
  return b;
}
async function api(path, body, method = body ? "POST" : "GET") {
  const response = await fetch("/admin/api/v1/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json", "X-CSRF-Token": csrf } : {},
    body: JSON.stringify(body),
  });
  if (response.status === 204) return {};
  const data = await response.json();
  if (!response.ok) throw Error(data.error.message);
  return data;
}
function form(title, fields, submit) {
  const f = node("form");
  for (const [key, v] of Object.entries(fields)) {
    const label = node("label", key, f);
    const field = node(Array.isArray(v) ? "select" : typeof v === "object" ? "textarea" : "input", "", label);
    field.name = key;
    if (Array.isArray(v)) {
      for (const x of v) {
        const o = node("option", x.name ?? x, label.lastChild);
        o.value = x.id ?? x;
      }
    } else if (typeof v === "object") field.value = json(v);
    else if (/password|apiKey/i.test(key)) field.type = "password";
    else field.value = v;
  }
  node("button", title, f);
  f.onsubmit = run(() => submit(Object.fromEntries(new FormData(f))));
}
function table(rows) {
  if (!rows.length) {
    node("p", "No records");
    return;
  }
  const t = node("table", "", node("div"));
  t.parentElement.className = "scroll";
  const head = node("tr", "", t);
  const keys = Object.keys(rows[0]);
  keys.forEach((k) => node("th", k, head));
  rows.forEach((row) => {
    const tr = node("tr", "", t);
    keys.forEach((k) => node("td", typeof row[k] === "object" ? json(row[k]) : row[k], tr));
  });
}
async function change(path, body, method) {
  const result = await api(path, body, method);
  await render();
  if (result.key) node("pre", "Copy once and store securely\n" + result.key).scrollIntoView();
  else notice.textContent = "Saved";
}
async function render() {
  const [ops, { data: apps }, { data: models }] = await Promise.all([
    api("operations"),
    api("applications?limit=200"),
    api("models"),
  ]);
  root.replaceChildren();
  nav.replaceChildren();
  for (const name of [
    "Overview",
    "Providers",
    "Models",
    "Applications",
    "API Keys",
    "Usage Analytics",
    "Budgets and Limits",
    "Playground",
    "Audit Logs",
    "Settings",
  ]) {
    button(
      name,
      () => {
        page = name;
        return render();
      },
      nav,
    ).setAttribute("aria-current", String(page === name));
  }
  button(
    "Sign out",
    async () => {
      await api("auth/logout", {});
      location.reload();
    },
    nav,
  );
  node("h1", page);
  if (page === "Overview") {
    const cards = node("div");
    cards.className = "cards";
    const t = ops.totals;
    for (const [k, v] of Object.entries({
      Requests: t.requests,
      Tokens: t.tokens ?? "n/a",
      "Known USD": t.micros == null ? "n/a" : t.micros / 1e6,
      "Error rate": +t.requests ? ((100 * t.errors) / t.requests).toFixed(1) + "%" : "n/a",
      "Active apps": apps.filter((x) => x.status === "active").length,
      Configured: ops.providers.filter((x) => x.configured).length,
      "P95 ms": t.p95_ms ?? "n/a",
    }))
      node("b", v, node("article", k, cards));
    node("h2", "Provider health");
    table(ops.providers);
    node("h2", "Daily activity");
    table(ops.trends);
    node("h2", "Recent requests");
    table(ops.events.slice(0, 8));
  }
  if (page === "Providers" || page === "Settings") {
    table(ops.providers);
    node("p", "Credentials stay on the server. List provider IDs under disabled to suspend routing.");
    form("Update controls", { settings: ops.settings }, (d) =>
      change("settings", JSON.parse(d.settings), "PATCH"),
    );
    if (page === "Settings")
      form("Change password", { currentPassword: "", newPassword: "" }, async (d) => {
        await api("auth/password", d);
        location.reload();
      });
  }
  const choices = models.map((m) => ({ id: m.id, name: m.alias }));
  if (page === "Models") {
    form(
      "Register alias",
      {
        alias: "",
        displayName: "",
        provider: ops.providers.map((x) => x.id),
        providerModelId: "",
        capabilities: {},
      },
      (d) => change("models", { ...d, capabilities: JSON.parse(d.capabilities) }),
    );
    const m = models.find((m) => m.id === modelId) ?? models[0];
    if (m) {
      form("Inspect", { alias: choices }, (d) => {
        modelId = d.alias;
        return render();
      });
      node("h2", m.alias);
      form(
        "Save model",
        {
          enabled: [String(m.enabled), String(!m.enabled)],
          displayName: m.displayName,
          capabilities: m.capabilities,
        },
        (d) =>
          change(
            "models/" + m.id,
            { ...d, enabled: d.enabled === "true", capabilities: JSON.parse(d.capabilities) },
            "PATCH",
          ),
      );
    }
    table(models);
  }
  if (page === "Applications")
    form("Register", { name: "", slug: "", description: "" }, (d) => change("applications", d));
  if (["Applications", "API Keys", "Budgets and Limits"].includes(page)) {
    if (!apps.length) {
      node("p", "Register an application first.");
      return;
    }
    const app = apps.find((a) => a.id === appId) ?? apps[0],
      path = "applications/" + app.id;
    form("Inspect", { application: apps }, (d) => {
      appId = d.application;
      return render();
    });
    node("h2", app.name + " / " + app.status);
    if (page === "Applications") {
      form("Save", { name: app.name, description: app.description }, (d) => change(path, d, "PATCH"));
      const action = app.status === "active" ? "disable" : "enable";
      button(action, () => change(path + "/" + action, {}));
      node("h2", "Model permissions");
      if (models.length)
        form("Apply", { model: choices, action: ["Grant", "Revoke"] }, (d) =>
          change(path + "/models/" + d.model, {}, d.action === "Grant" ? "POST" : "DELETE"),
        );
      table((await api(path + "/models")).data);
      table(apps);
    }
    if (page === "API Keys") {
      form("Issue key", { name: "", expiresAt: "" }, (d) =>
        change(path + "/keys", { name: d.name, expiresAt: d.expiresAt || null }),
      );
      const keys = (await api(path + "/keys")).data;
      if (keys.length)
        form(
          "Apply",
          { key: keys.map((k) => ({ name: k.name + " / " + k.id, id: k.id })), action: ["rotate", "revoke"] },
          (d) => change("keys/" + d.key + "/" + d.action, {}),
        );
      table(keys);
    }
    if (page === "Budgets and Limits") {
      node("p", "Paid spend is locked at zero. Limits use rolling windows.");
      form("Save limits", { policy: await api(path + "/policy") }, (d) =>
        change(path + "/policy", JSON.parse(d.policy), "PATCH"),
      );
    }
  }
  if (page === "Audit Logs") table((await api("audit-events")).data);
  if (page === "Usage Analytics") {
    node("p", "Latest 500 requests - filter by application ID, provider, alias, status or ISO date");
    const filter = node("input");
    filter.placeholder = "Search records";
    filter.setAttribute("aria-label", "Filter records");
    const rows = () => ops.events.filter((x) => json(x).toLowerCase().includes(filter.value.toLowerCase()));
    button("Export CSV", () => {
      const keys = Object.keys(ops.events[0] ?? {});
      const csv = [
        keys.join(","),
        ...rows().map((x) =>
          keys
            .map(
              (k) =>
                '"' +
                String(x[k] ?? "")
                  .replace(/^[=+@\-\s]/, "'$&")
                  .replaceAll('"', '""') +
                '"',
            )
            .join(","),
        ),
      ].join("\r\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv]));
      a.download = "usage.csv";
      a.click();
      URL.revokeObjectURL(a.href);
    });
    const show = () => {
      root.querySelector(".scroll")?.remove();
      root.querySelector(".empty")?.remove();
      table(rows());
      if (!rows().length) root.lastChild.className = "empty";
    };
    filter.oninput = show;
    show();
  }
  if (page === "Playground") {
    node("p", "Use a dedicated development key. Requests consume that application's quota.");
    form(
      "Run",
      {
        apiKey: "",
        model: models.filter((m) => m.provider === "mock" && m.enabled).map((m) => m.alias),
        prompt: "",
        temperature: "0.7",
        max_tokens: "256",
        stream: ["false", "true"],
      },
      async (d) => {
        const start = performance.now();
        const res = await fetch("/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: "Bearer " + d.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: d.model,
            temperature: +d.temperature,
            max_tokens: +d.max_tokens,
            stream: d.stream === "true",
            messages: [{ role: "user", content: d.prompt }],
          }),
        });
        const out = node("pre");
        for await (const text of res.body.pipeThrough(new TextDecoderStream())) out.textContent += text;
        out.textContent += "\n" + Math.round(performance.now() - start) + " ms";
      },
    );
  }
}
node("h1", "Owner sign in");
form("Sign in", { email: "", password: "" }, async (d) => {
  csrf = (await api("auth/login", d)).csrfToken;
  await render();
});
